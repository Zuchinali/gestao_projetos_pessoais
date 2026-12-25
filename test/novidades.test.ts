// Backups pela tela, senha pela tela, calendário, aviso da manhã e caixa de entrada.
import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { createAuth } from '../server/auth.ts'
import { backupTo, dailyBackup, listBackups, restoreBackup } from '../server/backup.ts'
import { MIGRATIONS, openDb, settings } from '../server/db.ts'
import { createPush, encrypt } from '../server/push.ts'

const raiz = mkdtempSync(join(tmpdir(), 'projetos-novo-'))
const lugar = { dir: join(raiz, 'backups'), name: 'projetos' }
const db = openDb(join(raiz, 'projetos.db'))
const SENHA = 'senha-de-teste'
const servidor = createApp({ db, password: SENHA, dist: 'dist', backups: lugar })
let base = ''
let cookie = ''

async function call(method: string, path: string, body?: unknown, jar = cookie) {
  const bytes = body instanceof Uint8Array
  const res = await fetch(`${base}/api/${path}`, {
    method, headers: { cookie: jar, ...(body !== undefined && { 'content-type': bytes ? 'application/octet-stream' : 'application/json' }) },
    body: bytes ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body),
  })
  const raw = Buffer.from(await res.arrayBuffer())
  return { status: res.status, raw, jar: res.headers.get('set-cookie')?.split(';')[0] ?? '', data: res.headers.get('content-type')?.includes('json') ? JSON.parse(raw.toString()) : null }
}
const ok = async (method: string, path: string, body?: unknown) => {
  const r = await call(method, path, body)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return r.data
}
const entrar = async (password: string) => (await call('POST', 'login', { password }, '')).jar
async function espaco(name: string) {
  const { id } = await ok('POST', 'spaces', { name, color: '#2f6fde' })
  const { statuses } = await ok('GET', `spaces/${id}`)
  return { id, tarefa: (title: string, extra = {}, coluna = 0) => ok('POST', 'tasks', { space_id: id, status_id: statuses[coluna].id, title, ...extra }) }
}

before(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`
  cookie = await entrar(SENHA)
})
after(() => {
  servidor.close()
  servidor.closeAllConnections()
  db.close()
  rmSync(raiz, { recursive: true, force: true })
})

test('backups: lista, baixa, volta a uma cópia sem perder o estado de agora, e aceita uma cópia enviada', async () => {
  const casa = await espaco('Casa')
  await casa.tarefa('antiga')
  const doc = await ok('POST', 'docs', { space_id: casa.id, title: 'Diário', content: 'velho' })
  await ok('POST', 'inbox', { text: 'ideia velha' })
  dailyBackup(db, lugar.dir, 14, new Date(2026, 0, 5), lugar.name)
  writeFileSync(join(lugar.dir, 'outro.db'), 'não é da lista')
  assert.deepEqual((await ok('GET', 'backups')).files.map((f: any) => [f.file, f.kind, f.at]), [['projetos-2026-01-05.db', 'daily', '2026-01-05']])
  assert.equal((await ok('GET', 'backups')).saved, null)

  assert.equal((await call('GET', 'backups/projetos-2026-01-05.db')).raw.subarray(0, 15).toString(), 'SQLite format 3')
  assert.equal((await ok('GET', 'backups')).saved, '2026-01-05')
  for (const fora of ['outro.db', '..%2Fprojetos.db', 'projetos-2026-01-06.db']) assert.equal((await call('GET', `backups/${fora}`)).status, 404, fora)
  const baixado = await call('GET', 'backup')
  assert.ok((await ok('GET', 'backups')).saved > '2026-01-05')

  const novo = await casa.tarefa('nova')
  const mexido = await ok('PATCH', `docs/${doc.id}`, { content: 'novo', rev: doc.rev })
  await ok('POST', 'calendar', { on: true })
  const { path } = await ok('GET', 'calendar')
  const { before: antes } = await ok('POST', 'backups/projetos-2026-01-05.db/restore', {})
  const titulos = async () => (await ok('GET', `spaces/${casa.id}`)).tasks.map((t: any) => t.title)
  assert.deepEqual(await titulos(), ['antiga'])
  const volta = await ok('GET', `docs/${doc.id}`)
  assert.equal(volta.content, 'velho')
  assert.ok(volta.rev > mexido.rev, 'aparelho com o doc de antes aberto recebe conflito')
  assert.equal((await ok('GET', 'calendar')).path, path, 'os ajustes não voltam no tempo')
  assert.ok((await casa.tarefa('depois')).id > novo.id, 'id não é reaproveitado')

  await ok('POST', `backups/${antes}/restore`, {})
  assert.deepEqual(await titulos(), ['antiga', 'nova'])

  assert.equal((await call('POST', 'backups', Buffer.from('lixo'))).status, 400)
  const { file } = await ok('POST', 'backups', baixado.raw)
  await ok('POST', `backups/${file}/restore`, {})
  assert.deepEqual(await titulos(), ['antiga'])
  assert.deepEqual(readdirSync(lugar.dir).filter((f) => f.endsWith('.tmp')), [])
})

test('backup de uma versão antiga do app é migrado antes de voltar, e o arquivo original não muda', async () => {
  const antigo = openDb(join(raiz, 'antigo.db'), MIGRATIONS.slice(0, 6))
  antigo.exec("INSERT INTO spaces (name, color) VALUES ('Do passado', '#2f6fde')")
  backupTo(antigo, join(lugar.dir, 'projetos-2025-01-01.db'))
  antigo.close()
  await ok('POST', 'backups/projetos-2025-01-01.db/restore', {})
  assert.deepEqual((await ok('GET', 'spaces')).map((s: any) => [s.name, s.archived]), [['Do passado', false]])
  assert.deepEqual(readdirSync(lugar.dir).filter((f) => f.includes('antes-v')), [])
})

test('voltar várias vezes não apaga o trabalho de hoje; as de antes saem depois de 14 dias; volta que falha não deixa cópia', async () => {
  const dir = join(raiz, 'varias')
  const banco = openDb(join(raiz, 'varias.db'))
  const place = { dir, name: 'varias' }
  const nomes = (arquivo: string) => {
    const c = new DatabaseSync(join(dir, arquivo), { readOnly: true })
    const r = c.prepare('SELECT name FROM spaces').all().map((s) => s.name)
    c.close()
    return r
  }
  const antes = () => listBackups(place).filter((b) => b.kind === 'before')
  dailyBackup(banco, dir, 14, new Date(2026, 0, 5), 'varias')
  banco.exec("INSERT INTO spaces (name, color) VALUES ('hoje', '#000000')")
  for (let i = 0; i < 6; i++) restoreBackup(banco, place, 'varias-2026-01-05.db', new Date(Date.UTC(2026, 0, 6, 10, i)))
  assert.equal(antes().length, 6)
  assert.deepEqual(nomes(antes().at(-1)!.file), ['hoje'])
  restoreBackup(banco, place, 'varias-2026-01-05.db', new Date(Date.UTC(2026, 1, 6)))
  assert.equal(antes().length, 3)

  const ruim = new DatabaseSync(join(dir, 'varias-2026-01-05.db'))
  ruim.exec("PRAGMA foreign_keys = OFF; INSERT INTO docs (space_id, title) VALUES (999, 'sem dono')")
  ruim.close()
  assert.throws(() => restoreBackup(banco, place, 'varias-2026-01-05.db'))
  assert.equal(antes().length, 3)
  banco.close()
})

test('senha pela tela: pede a atual, derruba as outras sessões, sobrevive a reinício e a APP_PASSWORD nova vence', async (t) => {
  t.mock.method(console, 'error', () => {})
  const outro = await entrar(SENHA)
  assert.equal((await call('POST', 'password', { current: 'errada', next: 'uma-senha-nova' })).status, 403)
  assert.equal((await call('POST', 'password', { current: SENHA, next: 'curta' })).status, 400)
  const troca = await call('POST', 'password', { current: SENHA, next: 'uma-senha-nova' })
  assert.equal(troca.status, 200)
  assert.equal((await call('GET', 'spaces', undefined, outro)).status, 401)
  assert.equal((await call('GET', 'spaces')).status, 401)
  cookie = troca.jar
  assert.equal((await call('GET', 'spaces')).status, 200)
  assert.equal(await entrar(SENHA), '')

  const store = settings(db)
  const depois = createAuth(SENHA, Date.now, store)
  assert.ok(depois.valid(cookie.split('=')[1]))
  assert.equal(depois.login(SENHA, '1'), 'wrong')
  assert.equal(typeof depois.login('uma-senha-nova', '1'), 'object')
  assert.equal(depois.login(SENHA, '1'), 'wrong')

  const mais = await entrar('uma-senha-nova')
  const fica = await call('POST', 'logout-others', {})
  assert.equal((await call('GET', 'spaces', undefined, mais)).status, 401)
  cookie = fica.jar
  assert.equal((await call('GET', 'spaces')).status, 200)
  assert.notEqual(await entrar('uma-senha-nova'), '')

  // Esqueceu: trocar a APP_PASSWORD na hospedagem vale na hora, e a de antes não volta nem se a variável voltar.
  assert.equal(typeof createAuth('outra-do-painel', Date.now, store).login('outra-do-painel', '1'), 'object')
  assert.equal(createAuth(SENHA, Date.now, store).login('uma-senha-nova', '1'), 'wrong')
})

test('calendário: só com o endereço certo, com as tarefas abertas que têm prazo, em linhas de até 75 bytes', async () => {
  const s = await espaco('Obra; fase 1')
  const longa = `Comprar tinta, pincel e ${'ação '.repeat(20)}`.trim()
  await s.tarefa(longa, { due_date: '2026-12-31' })
  await s.tarefa('sem prazo')
  await s.tarefa('feita', { due_date: '2026-12-31' }, 2)
  const { path } = await ok('POST', 'calendar', { on: true })
  const abre = (p: string) => fetch(base + p)
  const res = await abre(path)
  assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8')
  const texto = await res.text()
  assert.ok(texto.split('\r\n').every((l) => Buffer.byteLength(l) <= 75))
  const inteiro = texto.replaceAll('\r\n ', '')
  assert.ok(inteiro.includes(`SUMMARY:${longa.replace(',', '\\,')}\r\n`))
  assert.ok(inteiro.includes('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101'))
  assert.ok(inteiro.includes('DESCRIPTION:Obra\\; fase 1\\n'))
  assert.equal(inteiro.match(/BEGIN:VEVENT/g)?.length, 1)

  assert.equal((await abre('/calendario/errado.ics')).status, 404)
  const troca = await ok('POST', 'calendar', { on: true })
  assert.equal((await abre(path)).status, 404)
  await ok('POST', 'calendar', { on: false })
  assert.equal((await abre(troca.path)).status, 404)
  assert.equal((await ok('GET', 'calendar')).path, null)
})

test('aviso: a cifra confere com o exemplo da RFC 8291', () => {
  const b = (s: string) => Buffer.from(s, 'base64url')
  const corpo = encrypt(
    'When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
    { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), key: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') },
  )
  assert.equal(corpo.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
})

test('aviso: sai uma vez por dia, na hora do aparelho, com a conta certa; e aparelho que sumiu sai da lista', async () => {
  const banco = openDb(':memory:')
  banco.exec(`INSERT INTO spaces (name, color, archived) VALUES ('A', '#000000', 0), ('B', '#000000', 1);
    INSERT INTO statuses (space_id, name, color, done) VALUES (1, 'f', '#000000', 0), (1, 'ok', '#000000', 1), (2, 'f', '#000000', 0);
    INSERT INTO tasks (space_id, status_id, title, due_date) VALUES
      (1, 1, 'a', '2026-12-20'), (1, 1, 'b', '2026-12-25'), (1, 1, 'c', '2026-12-26'), (1, 2, 'd', '2026-12-20'), (2, 3, 'e', '2026-12-20')`)
  const aparelho = createECDH('prime256v1')
  aparelho.generateKeys()
  const auth = randomBytes(16)
  const pedidos: { url: string; init: any }[] = []
  let status = 201
  const push = createPush(banco, (async (url: string, init: any) => {
    pedidos.push({ url, init })
    return new Response(null, { status })
  }) as typeof fetch)
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc'
  const sub = { endpoint, keys: { p256dh: aparelho.getPublicKey('base64url'), auth: auth.toString('base64url') }, hour: 8, tz: 'America/Sao_Paulo' }
  const hora = (dia: string, h: string) => new Date(`${dia}T${h}:00-03:00`)
  for (const ruim of [{ ...sub, endpoint: 'https://127.0.0.1/x' }, { ...sub, endpoint: 'https://fcm.googleapis.com.mal.com/x' }, { ...sub, endpoint: 'http://fcm.googleapis.com/x' }, { ...sub, tz: 'Marte' }, { ...sub, hour: 25 }, { ...sub, keys: {} }]) {
    assert.throws(() => push.subscribe(ruim, 'https://app.teste'), { status: 400 })
  }
  push.subscribe(sub, 'https://app.teste', hora('2026-12-24', '09:00'))
  await push.run(hora('2026-12-24', '09:30'))
  await push.run(hora('2026-12-25', '07:59'))
  assert.equal(pedidos.length, 0, 'ligado depois da hora, e antes da hora do dia seguinte')
  status = 500
  const erro = console.error
  console.error = () => {}
  await push.run(hora('2026-12-25', '08:00'))
  console.error = erro
  status = 201
  await push.run(hora('2026-12-25', '08:05'))
  await push.run(hora('2026-12-25', '08:10'))
  assert.equal(pedidos.length, 2, 'falhou e tentou de novo; depois de sair, não repete')

  const { init } = pedidos[1]!
  const corpo = Buffer.from(init.body)
  const dele = corpo.subarray(21, 86)
  const h = (s: Uint8Array, salt: Uint8Array, info: Uint8Array | string, n: number) => Buffer.from(hkdfSync('sha256', s, salt, info, n))
  const segredo = h(aparelho.computeSecret(dele), auth, Buffer.concat([Buffer.from('WebPush: info\0'), aparelho.getPublicKey(), dele]), 32)
  const sal = corpo.subarray(0, 16)
  const abre = createDecipheriv('aes-128-gcm', h(segredo, sal, 'Content-Encoding: aes128gcm\0', 16), h(segredo, sal, 'Content-Encoding: nonce\0', 12))
  abre.setAuthTag(corpo.subarray(-16))
  const texto = Buffer.concat([abre.update(corpo.subarray(86, -16)), abre.final()]).toString()
  assert.equal(texto, `${JSON.stringify({ body: '1 atrasada e 1 para hoje', count: 2 })}\x02`)

  const [, t, k] = /^vapid t=(.+), k=(.+)$/.exec(init.headers.Authorization)!
  const chave = Buffer.from(k!, 'base64url')
  const publica = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: chave.subarray(1, 33).toString('base64url'), y: chave.subarray(33).toString('base64url') } })
  const [cab, dados, ass] = t!.split('.')
  assert.ok(verify('sha256', Buffer.from(`${cab}.${dados}`), { key: publica, dsaEncoding: 'ieee-p1363' }, Buffer.from(ass!, 'base64url')))
  assert.equal(JSON.parse(Buffer.from(dados!, 'base64url').toString()).aud, 'https://fcm.googleapis.com')
  assert.equal(k, push.publicKey())

  status = 410
  await push.run(hora('2026-12-26', '08:00'))
  assert.equal((banco.prepare('SELECT count(*) AS n FROM push').get() as any).n, 0)
  banco.close()
})

test('caixa de entrada: guarda, edita, exclui com volta e vira tarefa, doc ou bookmark', async () => {
  const s = await espaco('Destino')
  const antes = (await ok('GET', 'inbox')).length
  const item = await ok('POST', 'inbox', { text: '  Ligar para o pintor\npedir orçamento ' })
  assert.equal(item.text, 'Ligar para o pintor\npedir orçamento')
  await ok('DELETE', `inbox/${item.id}`)
  assert.equal((await ok('GET', 'inbox')).length, antes)
  assert.equal((await call('POST', `inbox/${item.id}`, { text: 'x' })).status, 404)
  await ok('POST', `inbox/${item.id}/restore`, {})
  await ok('POST', `inbox/${item.id}`, { text: 'Ligar para a pintora\npedir orçamento' })
  const feita = await ok('POST', `inbox/${item.id}`, { text: 'Ligar para a pintora\npedir orçamento', kind: 'task', space_id: s.id })
  assert.equal((await ok('GET', 'inbox')).length, antes)
  const { tasks } = await ok('GET', `spaces/${s.id}`)
  assert.deepEqual(tasks.map((t: any) => [t.id, t.title, t.description]), [[feita.id, 'Ligar para a pintora', 'pedir orçamento']])

  await ok('POST', 'inbox', { text: 'Receita boa\nhttps://exemplo.com/bolo.\nfazer domingo', kind: 'bookmark', space_id: s.id })
  await ok('POST', 'inbox', { text: 'https://exemplo.com/so-o-link', kind: 'bookmark', space_id: s.id })
  await ok('POST', 'inbox', { text: `${'a'.repeat(400)}`, kind: 'doc', space_id: s.id })
  const { bookmarks, docs } = await ok('GET', `spaces/${s.id}`)
  assert.deepEqual(bookmarks.map((b: any) => [b.title, b.url]), [['exemplo.com', 'https://exemplo.com/so-o-link'], ['Receita boa', 'https://exemplo.com/bolo']])
  assert.equal(docs[0].title.length, 300)
  assert.equal((await ok('GET', `docs/${docs[0].id}`)).content.length, 400)
  for (const ruim of [{ text: ' ' }, { text: 'sem link', kind: 'bookmark', space_id: s.id }, { text: 'x', kind: 'space', space_id: s.id }]) {
    assert.equal((await call('POST', 'inbox', ruim)).status, 400)
  }
})
