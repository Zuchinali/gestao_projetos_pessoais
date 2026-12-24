import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { restore } from '../scripts/restaurar.ts'
import { createApi } from '../server/api.ts'
import { createApp } from '../server/app.ts'
import { dailyBackup, startBackups } from '../server/backup.ts'
import { openDb, SCHEMA_VERSION } from '../server/db.ts'

const raiz = mkdtempSync(join(tmpdir(), 'projetos-backup-'))
after(() => rmSync(raiz, { recursive: true, force: true }))
const pasta = () => mkdtempSync(join(raiz, 't-'))

const Q = new URLSearchParams()

/** Um espaço com uma tarefa, criados pela API. */
function semear(db: DatabaseSync, espaco: string, tarefa: string) {
  const api = createApi(db)
  const space = api('POST', 'spaces', Q, { name: espaco, color: '#2F6FDE' }) as { id: number }
  const { statuses } = api('GET', `spaces/${space.id}`, Q, {}) as { statuses: { id: number }[] }
  api('POST', 'tasks', Q, { space_id: space.id, status_id: statuses[0]!.id, title: tarefa })
}

/** "espaço: tarefa, tarefa" de cada espaço do banco em `file`, lido como o servidor lê. */
function conteudo(file: string): string[] {
  const db = openDb(file)
  try {
    const api = createApi(db)
    return (api('GET', 'spaces', Q, {}) as { id: number; name: string }[]).map((s) => {
      const { tasks } = api('GET', `spaces/${s.id}`, Q, {}) as { tasks: { title: string }[] }
      return `${s.name}: ${tasks.map((t) => t.title).join(', ')}`
    })
  } finally {
    db.close()
  }
}

const dia = (n: number) => new Date(2026, 0, n, 12)

test('dailyBackup cria a cópia do dia, com os dados, e não repete no mesmo dia', () => {
  const dir = pasta()
  const db = openDb(join(dir, 'projetos.db'))
  try {
    semear(db, 'Casa', 'Trocar a lâmpada')
    const backups = join(dir, 'backups')
    const file = dailyBackup(db, backups, 14, new Date(2026, 0, 5, 23, 30))
    assert.equal(file, join(backups, 'projetos-2026-01-05.db')) // data local, não UTC
    semear(db, 'Trabalho', 'Só depois da cópia')
    assert.equal(dailyBackup(db, backups, 14, new Date(2026, 0, 5, 23, 59)), null)
    assert.deepEqual(readdirSync(backups), ['projetos-2026-01-05.db'])
    assert.deepEqual(conteudo(file!), ['Casa: Trocar a lâmpada'])
  } finally {
    db.close()
  }
})

test('dailyBackup mantém as 14 cópias mais novas e não toca em outros arquivos', () => {
  const dir = pasta()
  const db = openDb(join(dir, 'projetos.db'))
  try {
    semear(db, 'Casa', 'Trocar a lâmpada')
    const backups = join(dir, 'backups')
    for (let n = 1; n <= 14; n++) assert.ok(dailyBackup(db, backups, 14, dia(n)))
    writeFileSync(join(backups, 'projetos-2025-12-31 (cópia minha).db'), 'guardado à mão')
    assert.ok(readdirSync(backups).includes('projetos-2026-01-01.db'))
    assert.ok(dailyBackup(db, backups, 14, dia(15)))
    const files = readdirSync(backups)
    assert.equal(files.length, 15)
    assert.ok(!files.includes('projetos-2026-01-01.db'), 'a 15ª cópia apaga a mais antiga')
    assert.ok(files.includes('projetos-2026-01-02.db'))
    assert.ok(files.includes('projetos-2026-01-15.db'))
    assert.ok(files.includes('projetos-2025-12-31 (cópia minha).db'))
  } finally {
    db.close()
  }
})

test('startBackups grava em <pasta do banco>/backups, ignora :memory: e não deixa erro escapar', (t) => {
  delete process.env.BACKUP_DIR
  const dir = pasta()
  const banco = join(dir, 'projetos.db')
  const backups = join(dir, 'backups')
  const db = openDb(banco)
  t.mock.method(console, 'log', () => {})
  const erro = t.mock.method(console, 'error', () => {})
  startBackups(db, ':memory:')
  assert.ok(!existsSync(backups))
  startBackups(db, banco)
  assert.equal(readdirSync(backups).length, 1)
  assert.match(readdirSync(backups)[0]!, /^projetos-\d{4}-\d{2}-\d{2}\.db$/)
  db.close()
  rmSync(backups, { recursive: true })
  startBackups(db, banco) // banco fechado: a cópia falha, o servidor segue
  assert.equal(erro.mock.callCount(), 1)
})

test('ida e volta: restaurar traz os dados do backup e guarda o estado anterior', () => {
  const dir = pasta()
  const vivo = join(dir, 'vivo.db')
  const db = openDb(vivo)
  semear(db, 'A', 'Tarefa A')
  const backup = dailyBackup(db, join(dir, 'backups'))!
  semear(db, 'B', 'Tarefa B')
  // O app caiu sem fechar o banco: o que foi gravado ainda está no WAL, e a cópia do estado anterior precisa dele.
  const banco = join(dir, 'projetos.db')
  copyFileSync(vivo, banco)
  copyFileSync(`${vivo}-wal`, `${banco}-wal`)
  db.close()

  const copia = restore(backup, banco)
  assert.match(copia!, /projetos\.antes-de-restaurar-\d{4}-\d{2}-\d{2}-\d{4}\.db$/)
  assert.ok(!existsSync(`${banco}-wal`) && !existsSync(`${banco}-shm`))
  assert.deepEqual(conteudo(banco), ['A: Tarefa A'])
  assert.deepEqual(conteudo(copia!), ['A: Tarefa A', 'B: Tarefa B'])
  assert.deepEqual(conteudo(backup), ['A: Tarefa A'], 'o backup continua onde estava')
})

test('restaurar de origem com dados no WAL, sem banco anterior e com o banco atual danificado', () => {
  const dir = pasta()
  // Origem copiada com o app aberto: os dados ainda estão no WAL ao lado dela.
  const vivo = join(dir, 'vivo.db')
  const db = openDb(vivo)
  semear(db, 'A', 'Tarefa A')
  const origem = join(dir, 'origem.db')
  copyFileSync(vivo, origem)
  copyFileSync(`${vivo}-wal`, `${origem}-wal`)
  db.close()

  const banco = join(dir, 'novo', 'projetos.db')
  assert.equal(restore(origem, banco), null)
  assert.deepEqual(conteudo(banco), ['A: Tarefa A'])

  const lixo = 'isto já foi um banco '.repeat(50)
  const quebrado = join(dir, 'quebrado.db')
  writeFileSync(quebrado, lixo)
  const copia = restore(origem, quebrado)
  assert.equal(readFileSync(copia!, 'utf8'), lixo, 'o que havia fica guardado como estava')
  assert.deepEqual(conteudo(quebrado), ['A: Tarefa A'])
})

test('restaurar recusa o que não serve de backup e não mexe no banco atual', () => {
  const dir = pasta()
  const banco = join(dir, 'projetos.db')
  const db = openDb(banco)
  semear(db, 'Atual', 'Fica como está')
  db.close()

  const texto = join(dir, 'texto.db')
  writeFileSync(texto, 'isto não é um banco de dados '.repeat(50))
  assert.throws(() => restore(texto, banco), /não é um banco SQLite íntegro/)

  const vazio = join(dir, 'vazio.db')
  writeFileSync(vazio, '')
  assert.throws(() => restore(vazio, banco), /não é um backup do Projetos/)

  const futuro = join(dir, 'futuro.db')
  const cru = new DatabaseSync(banco)
  cru.prepare('VACUUM INTO ?').run(futuro)
  cru.close()
  const novo = new DatabaseSync(futuro)
  novo.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
  novo.close()
  assert.throws(() => restore(futuro, banco), /versão mais nova/)

  assert.throws(() => restore(join(dir, 'nao-existe.db'), banco), /Não encontrei/)
  assert.throws(() => restore(banco, banco), /mesmo arquivo/)

  assert.deepEqual(conteudo(banco), ['Atual: Fica como está'])
  assert.deepEqual(readdirSync(dir).filter((f) => /antes-de-restaurar|restaurando/.test(f)), [])
})

test('GET /api/backup devolve um banco SQLite sem nome de arquivo (a tela dá o nome)', async () => {
  const db = openDb(':memory:')
  const server = createApp({ db, password: 'senha-de-teste', dist: 'dist' })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'senha-de-teste' }),
    })
    const res = await fetch(`${base}/backup`, { headers: { cookie: login.headers.get('set-cookie')!.split(';')[0]! } })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-disposition'), 'attachment')
    assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3')
  } finally {
    server.close()
    server.closeAllConnections()
    db.close()
  }
})
