import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { inflateSync } from 'node:zlib'
import { seed } from '../scripts/semear.ts'
import { createApi } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import type { Agenda, Doc, FileInfo, Space, SpaceData } from '../shared/types.ts'

test('semear cria um banco válido com a distribuição pedida', () => {
  const db = openDb(':memory:')
  const contagens = seed(db, { tarefas: 60 })
  assert.deepEqual(contagens, { espacos: 5, colunas: 22, tarefas: 60, docs: 50, bookmarks: 40 })

  const api = createApi(db)
  const get = (path: string) => api('GET', path, new URLSearchParams(), {})
  const espacos = (get('spaces') as Space[]).map((s) => get(`spaces/${s.id}`) as SpaceData)
  assert.deepEqual(espacos.map((e) => e.tasks.length), [36, 6, 6, 6, 6])

  const grande = espacos[0]!
  assert.equal(grande.tasks.filter((t) => t.status_id === grande.statuses[0]!.id).length, 30, 'metade do total numa coluna só')

  const tarefas = espacos.flatMap((e) => e.tasks)
  const etiquetas = new Set(tarefas.flatMap((t) => t.tags))
  assert.ok(etiquetas.size > 1 && etiquetas.size <= 12, `etiquetas: ${etiquetas.size}`)
  const comPrazo = tarefas.filter((t) => t.due_date).length
  assert.ok(comPrazo > 30 && comPrazo < 55, `com prazo: ${comPrazo}`)
  assert.ok(tarefas.some((t) => t.due_date && !t.start_date), 'alguma só com prazo')
  assert.ok(tarefas.some((t) => t.subtasks.length) && tarefas.some((t) => t.description), 'subtarefas e descrição em parte delas')

  const tamanhos = espacos.flatMap((e) => e.docs).map((d) => (get(`docs/${d.id}`) as Doc).content.length)
  assert.ok(Math.max(...tamanhos) >= 50_000 && Math.max(...tamanhos) < 51_000, `maior doc: ${Math.max(...tamanhos)}`)
})

test('semear dá o mesmo resultado a cada execução', () => {
  const tarefas = () => {
    const db = openDb(':memory:')
    seed(db, { tarefas: 20 })
    return db.prepare('SELECT title, priority, tags, subtasks FROM tasks ORDER BY id').all()
  }
  assert.deepEqual(tarefas(), tarefas())
})

test('a linha de comando cria o arquivo e nunca escreve sobre um banco', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'semear-'))
  const semear = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/semear.ts'), ...args], { encoding: 'utf8' })
  try {
    const arquivo = join(pasta, 'novo.db')
    const criou = semear(arquivo, '--tarefas', '20')
    assert.equal(criou.status, 0, criou.stderr)
    assert.match(criou.stdout, /5 espaços, 22 colunas, 20 tarefas, 50 docs, 40 bookmarks/)

    const antes = readFileSync(arquivo)
    const repetiu = semear(arquivo)
    assert.equal(repetiu.status, 1)
    assert.match(repetiu.stderr, /Este arquivo já existe/)
    assert.deepEqual(readFileSync(arquivo), antes)

    mkdirSync(join(pasta, 'data'))
    const emData = semear(join(pasta, 'data', 'outro.db'))
    assert.equal(emData.status, 1)
    assert.match(emData.stderr, /pasta chamada data/)

    assert.equal(semear().status, 1)
    assert.equal(semear(join(pasta, 'x.db'), '--tarefas', 'muitas').status, 1)
  } finally {
    rmSync(pasta, { recursive: true, force: true })
  }
})

test('semear deixa o que a fase de planejar no tempo precisa: repetição, dependências, prazos por estes dias e concluídas', () => {
  const db = openDb(':memory:')
  seed(db, { tarefas: 60 })
  const api = createApi(db)
  const get = (path: string) => api('GET', path, new URLSearchParams(), {})
  const [grande] = (get('spaces') as Space[]).map((s) => get(`spaces/${s.id}`) as SpaceData)
  const tarefas = grande!.tasks
  const porId = new Map(tarefas.map((t) => [t.id, t]))

  assert.deepEqual(tarefas.filter((t) => t.repeat).map((t) => t.repeat).sort(), ['day', 'month', 'week', 'year'])
  assert.ok(tarefas.filter((t) => t.repeat).every((t) => t.due_date && !t.done_at), 'as que repetem têm prazo e estão abertas')

  const ligacoes = tarefas.flatMap((t) => t.blocked_by.map((b) => [t, porId.get(b)!] as const))
  assert.equal(ligacoes.length, 5)
  assert.ok(ligacoes.some(([t, b]) => t.start_date! > b.due_date!), 'uma em ordem')
  assert.ok(ligacoes.some(([t, b]) => t.start_date && b.due_date && t.start_date < b.due_date), 'uma com conflito de datas')
  assert.ok(ligacoes.some(([, b]) => b.done_at), 'uma com a bloqueadora já concluída')
  assert.ok(tarefas.some((t) => t.blocked_by.length === 2), 'uma com duas bloqueadoras')

  const agenda = get('agenda') as Agenda
  assert.ok(agenda.overdue.length > 0 && agenda.today.length >= 3 && agenda.week.length >= 5, JSON.stringify(Object.entries(agenda).map(([k, v]) => [k, v.length])))
  const concluidas = (db.prepare('SELECT count(*) AS n FROM tasks WHERE done_at IS NOT NULL').get() as { n: number }).n
  assert.ok(agenda.done.length > 0 && agenda.done.length < concluidas, `concluídas na semana: ${agenda.done.length} de ${concluidas}`)

  // Banco pequeno: o que não cabe fica de fora, sem erro.
  for (const n of [0, 1, 5, 12, 29]) seed(openDb(':memory:'), { tarefas: n })
})

test('semear deixa anexos de exemplo no espaço grande: uma imagem que abre na tela e dois textos que só baixam', () => {
  const db = openDb(':memory:')
  seed(db, { tarefas: 60 })
  const api = createApi(db)
  const get = (path: string, query = '') => api('GET', path, new URLSearchParams(query), {})
  const [grande, ...outros] = (get('spaces') as Space[]).map((s) => get(`spaces/${s.id}`) as SpaceData)
  const comAnexo = grande!.tasks.filter((t) => t.files)
  assert.deepEqual(comAnexo.map((t) => t.files), [2, 1])
  assert.ok(outros.every((e) => e.tasks.every((t) => t.files === 0)))

  const anexos = comAnexo.flatMap((t) => get('files', `kind=task&id=${t.id}`) as FileInfo[])
  assert.deepEqual(anexos.map((f) => [f.name, f.type]), [
    ['esboço da tela.png', 'image/png'],
    ['anotações da reunião.txt', 'application/octet-stream'],
    ['lista.txt', 'application/octet-stream'],
  ])
  // O PNG é de verdade: 320 x 180, e os pontos comprimidos têm o tamanho que o cabeçalho promete.
  const { data } = get(`files/${anexos[0]!.id}`) as { data: Uint8Array }
  const png = Buffer.from(data)
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png.subarray(12, 16).toString(), png.subarray(-8, -4).toString()], [320, 180, 'IHDR', 'IEND'])
  const idat = png.indexOf('IDAT')
  assert.equal(inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4))).length, 321 * 180)
})
