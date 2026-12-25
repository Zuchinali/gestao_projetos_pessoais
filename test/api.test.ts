import assert from 'node:assert/strict'
import { once } from 'node:events'
import { get, type IncomingHttpHeaders } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { seed } from '../scripts/semear.ts'
import { createApp, listenError, missingVolume } from '../server/app.ts'
import { deviceToday, mergeList, mergeText } from '../server/api.ts'
import { createAuth, passwordProblem, visitor } from '../server/auth.ts'
import { openDb } from '../server/db.ts'
import { addDays } from '../shared/repeat.ts'

const PASSWORD = 'senha-de-teste'
const db = openDb(':memory:')
const server = createApp({ db, password: PASSWORD, dist: 'dist' })
let base = ''
let cookie = ''

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const isJson = res.headers.get('content-type')?.includes('json')
  return { status: res.status, headers: res.headers, data: isJson ? ((await res.json()) as any) : await res.arrayBuffer() }
}
const ok = async (method: string, path: string, body?: unknown) => {
  const r = await call(method, path, body)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return r.data as any
}
async function newSpace() {
  const space = await ok('POST', 'spaces', { name: 'Casa', color: '#2F6FDE', icon: '🏠' })
  const data = await ok('GET', `spaces/${space.id}`)
  const task = (title: string, status = 0, extra = {}) =>
    ok('POST', 'tasks', { space_id: space.id, status_id: data.statuses[status].id, title, ...extra })
  const titles = async (status: number) =>
    (await ok('GET', `spaces/${space.id}`)).tasks
      .filter((t: any) => t.status_id === data.statuses[status].id)
      .map((t: any) => t.title)
  return { space, statuses: data.statuses as any[], task, titles }
}

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const res = await call('POST', 'login', { password: PASSWORD })
  assert.equal(res.status, 200)
  cookie = res.headers.get('set-cookie')!.split(';')[0]!
})
after(() => {
  server.close()
  server.closeAllConnections()
})

test('sem sessão válida nada responde', async (t) => {
  t.mock.method(console, 'error', () => {}) // a senha errada lá embaixo deixa uma linha no registro
  for (const bad of ['', 'sessao=9999999999999.abc', 'sessao=9999999999999', `${cookie}x.y`]) {
    assert.equal((await call('GET', 'spaces', undefined, { cookie: bad })).status, 401)
    assert.equal((await call('GET', 'backup', undefined, { cookie: bad })).status, 401)
  }
  assert.equal((await call('POST', 'login', { password: 'errada' })).status, 401)
})

test('sessão expira, senha nova derruba sessões e tentativas são limitadas', () => {
  let now = 1_000
  const auth = createAuth('senha-antiga', () => now)
  const session = auth.login('senha-antiga', 'a')
  assert.ok(typeof session === 'object')
  assert.ok(auth.valid(session.token))
  assert.ok(!createAuth('senha-nova', () => now).valid(session.token))
  now += session.maxAge * 1000 + 1
  assert.ok(!auth.valid(session.token))
  for (let i = 0; i < 10; i++) assert.equal(auth.login('x', 'b'), 'wrong')
  assert.equal(auth.login('senha-antiga', 'b'), 'blocked')
  assert.equal(auth.login('senha-antiga', 'b'), 'muted', 'só a primeira recusa do bloqueio é para registrar')
  assert.ok(typeof auth.login('senha-antiga', 'c') === 'object')
  now += 15 * 60 * 1000
  assert.ok(typeof auth.login('senha-antiga', 'b') === 'object')
})

test('POST que não é JSON é recusado (CSRF por formulário)', async () => {
  const res = await fetch(`${base}/api/spaces`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(res.status, 415)
})

test('espaço nasce com três colunas e a última é de concluído', async () => {
  const { statuses } = await newSpace()
  assert.deepEqual(statuses.map((s) => [s.name, s.done]), [['A fazer', false], ['Em andamento', false], ['Concluído', true]])
})

test('mover tarefa: antes de outra, no fim, coluna vazia e sobre si mesma', async () => {
  const { statuses, task, titles } = await newSpace()
  const [a, , c] = [await task('a'), await task('b'), await task('c')]
  await ok('POST', `tasks/${c.id}/move`, { status_id: statuses[0].id, before_id: a.id })
  assert.deepEqual(await titles(0), ['c', 'a', 'b'])
  await ok('POST', `tasks/${c.id}/move`, { status_id: statuses[0].id, before_id: null })
  assert.deepEqual(await titles(0), ['a', 'b', 'c'])
  await ok('POST', `tasks/${a.id}/move`, { status_id: statuses[1].id, before_id: null })
  await ok('POST', `tasks/${a.id}/move`, { status_id: statuses[1].id, before_id: a.id })
  assert.deepEqual([await titles(0), await titles(1)], [['b', 'c'], ['a']])
})

test('tarefa não vai para coluna de outro espaço', async () => {
  const one = await newSpace()
  const two = await newSpace()
  const t = await one.task('x')
  assert.equal((await call('POST', `tasks/${t.id}/move`, { status_id: two.statuses[0].id })).status, 400)
  assert.equal((await call('PATCH', `tasks/${t.id}`, { status_id: two.statuses[0].id })).status, 400)
  assert.deepEqual(await one.titles(0), ['x'])
})

test('mudar o status pelo painel põe a tarefa no fim da coluna', async () => {
  const { statuses, task, titles } = await newSpace()
  await task('b1', 1)
  const a = await task('a')
  await task('a2')
  await ok('PATCH', `tasks/${a.id}`, { status_id: statuses[1].id })
  assert.deepEqual([await titles(0), await titles(1)], [['a2'], ['b1', 'a']])
})

test('validação de datas, prioridade, etiquetas e campos vazios', async () => {
  const { task } = await newSpace()
  const t = await task('t', 0, { start_date: '2026-02-01', due_date: '2026-02-10', tags: ['x', 'x', 'y'] })
  assert.deepEqual(t.tags, ['x', 'y'])
  for (const patch of [
    { due_date: '2026-01-31' }, { due_date: '2026-02-30' }, { due_date: 'amanhã' }, { priority: 5 },
    { title: '   ' }, { subtasks: [{ id: '1', title: 'a' }] }, { tags: 'x' }, { tags: [''] },
  ]) assert.equal((await call('PATCH', `tasks/${t.id}`, patch)).status, 400, JSON.stringify(patch))
  const cleared = await ok('PATCH', `tasks/${t.id}`, { start_date: null, subtasks: [{ id: '1', title: 'a', done: true }] })
  assert.equal(cleared.start_date, null)
  assert.equal(cleared.due_date, '2026-02-10')
  assert.deepEqual(cleared.subtasks, [{ id: '1', title: 'a', done: true }])
})

test('excluir coluna exige destino e preserva as tarefas', async () => {
  const { statuses, task, titles } = await newSpace()
  await task('fica', 1)
  await task('vai1')
  await task('vai2')
  assert.equal((await call('DELETE', `statuses/${statuses[0].id}`)).status, 400)
  assert.equal((await call('DELETE', `statuses/${statuses[0].id}?move_to=${statuses[0].id}`)).status, 400)
  await ok('DELETE', `statuses/${statuses[0].id}?move_to=${statuses[1].id}`)
  assert.deepEqual(await titles(1), ['fica', 'vai1', 'vai2'])
  await ok('DELETE', `statuses/${statuses[2].id}`)
  assert.equal((await call('DELETE', `statuses/${statuses[1].id}`)).status, 400)
})

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const ANTIGA = '2020-01-01T00:00:00.000Z'
const tarefa = (id: number) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any
const concluidaEm = (id: number) => tarefa(id).done_at

test('data de conclusão: nasce com a coluna concluída, não muda ao reordenar e a tela não grava', async () => {
  const { statuses, task } = await newSpace()
  const [fazer, , feito] = statuses.map((s) => s.id)
  const aberta = await task('aberta', 0, { done_at: ANTIGA })
  assert.equal(aberta.done_at, null)
  const pronta = await task('pronta', 2)
  assert.match(pronta.done_at, ISO)
  const outra = await task('outra', 2)

  // Com uma data antiga dá para ver que nada a troca enquanto a tarefa continua concluída.
  db.prepare('UPDATE tasks SET done_at = ? WHERE id = ?').run(ANTIGA, pronta.id)
  await ok('POST', `tasks/${pronta.id}/move`, { status_id: feito, before_id: null })
  await ok('POST', `tasks/${outra.id}/move`, { status_id: feito, before_id: pronta.id })
  assert.equal((await ok('PATCH', `tasks/${pronta.id}`, { title: 'pronta!', done_at: null, status_id: feito })).done_at, ANTIGA)

  assert.equal((await ok('POST', `tasks/${pronta.id}/move`, { status_id: fazer, before_id: null })).done_at, null)
  assert.match((await ok('PATCH', `tasks/${pronta.id}`, { status_id: feito })).done_at, ISO)
  assert.notEqual(concluidaEm(pronta.id), ANTIGA)
  assert.equal((await ok('PATCH', `tasks/${pronta.id}`, { status_id: fazer })).done_at, null)
  assert.match((await ok('POST', `tasks/${aberta.id}/move`, { status_id: feito, before_id: outra.id })).done_at, ISO)
})

test('data de conclusão: marcar, desmarcar e excluir coluna acertam as tarefas dela', async () => {
  const { statuses, task } = await newSpace()
  const [fazer, andamento, feito] = statuses.map((s) => s.id)
  const [a, b, c] = [await task('a', 0), await task('b', 1), await task('c', 2)]
  db.prepare('UPDATE tasks SET done_at = ? WHERE id = ?').run(ANTIGA, c.id)

  await ok('PATCH', `statuses/${andamento}`, { done: true })
  assert.match(concluidaEm(b.id), ISO)
  assert.deepEqual([concluidaEm(a.id), concluidaEm(c.id)], [null, ANTIGA])
  await ok('PATCH', `statuses/${andamento}`, { done: false })
  assert.equal(concluidaEm(b.id), null)

  await ok('DELETE', `statuses/${fazer}?move_to=${feito}`)
  assert.match(concluidaEm(a.id), ISO)
  assert.equal(concluidaEm(c.id), ANTIGA, 'quem já estava concluída não muda de data')
  await ok('DELETE', `statuses/${feito}?move_to=${andamento}`)
  assert.deepEqual([a, b, c].map((t) => concluidaEm(t.id)), [null, null, null])
})

test('mover para outro espaço: primeira coluna não concluída, coluna escolhida, fim da fila', async () => {
  const one = await newSpace()
  const two = await newSpace()
  await two.task('já estava')
  const t = await one.task('viajante', 1, { tags: ['x'], subtasks: [{ id: '1', title: 's', done: true }] })

  const moved = await ok('POST', `tasks/${t.id}/move-space`, { space_id: two.space.id })
  assert.deepEqual(
    { ...moved, space_id: 0, status_id: 0, position: 0 },
    { ...t, space_id: 0, status_id: 0, position: 0 },
    'o resto da tarefa vai igual',
  )
  assert.deepEqual([moved.space_id, moved.status_id, moved.done_at], [two.space.id, two.statuses[0].id, null])
  assert.deepEqual([await one.titles(1), await two.titles(0)], [[], ['já estava', 'viajante']])

  // Mesmo espaço e mesma coluna (ou mesmo espaço sem coluna): nada muda.
  assert.deepEqual(await ok('POST', `tasks/${t.id}/move-space`, { space_id: two.space.id, status_id: two.statuses[0].id }), moved)
  assert.deepEqual(await ok('POST', `tasks/${t.id}/move-space`, { space_id: two.space.id }), moved)

  const done = await ok('POST', `tasks/${t.id}/move-space`, { space_id: one.space.id, status_id: one.statuses[2].id })
  assert.deepEqual([done.space_id, done.status_id], [one.space.id, one.statuses[2].id])
  assert.match(done.done_at, ISO)

  // Destino só com colunas concluídas: vai para a primeira.
  for (const s of two.statuses) await ok('PATCH', `statuses/${s.id}`, { done: true })
  const all = await ok('POST', `tasks/${t.id}/move-space`, { space_id: two.space.id })
  assert.equal(all.status_id, two.statuses[0].id)
})

test('mover para outro espaço: coluna errada, espaço inexistente e corpo inválido não mexem na tarefa', async () => {
  const one = await newSpace()
  const two = await newSpace()
  const t = await one.task('fica')
  const tenta = (body: unknown, path = `tasks/${t.id}/move-space`) => call('POST', path, body)
  const errada = await tenta({ space_id: two.space.id, status_id: one.statuses[1].id })
  assert.deepEqual([errada.status, errada.data.error], [400, 'A coluna é de outro espaço.'])
  const sumiu = await tenta({ space_id: 999_999 })
  assert.deepEqual([sumiu.status, sumiu.data.error], [404, 'O espaço de destino não existe mais.'])
  assert.equal((await tenta({})).status, 400)
  assert.equal((await tenta({ space_id: 'dois' })).status, 400)
  assert.equal((await tenta({ space_id: two.space.id, status_id: 999_999 })).status, 404)
  assert.equal((await tenta({ space_id: two.space.id }, 'tasks/999999/move-space')).status, 404)
  assert.equal((await tenta({ space_id: two.space.id }, `docs/${t.id}/move-space`)).status, 404)
  const { space_id, status_id, position } = tarefa(t.id)
  assert.deepEqual([space_id, status_id, position], [one.space.id, one.statuses[0].id, 0])
  assert.deepEqual(await two.titles(0), [])
})

test('mover para outro espaço repetido com a mesma chave não duplica nem move de novo', async () => {
  const one = await newSpace()
  const two = await newSpace()
  const t = await one.task('uma vez')
  const send = () => call('POST', `tasks/${t.id}/move-space`, { space_id: two.space.id }, { 'idempotency-key': 'k-move-space' })
  const first = await send()
  assert.equal(first.status, 200)
  // Entre a primeira e a repetição a tarefa foi para outra coluna: a repetição não a traz de volta.
  await ok('POST', `tasks/${t.id}/move`, { status_id: two.statuses[1].id, before_id: null })
  assert.deepEqual((await send()).data, first.data)
  assert.deepEqual([await one.titles(0), await two.titles(0), await two.titles(1)], [[], [], ['uma vez']])
})

test('doc: conflito de versão não sobrescreve', async () => {
  const { space } = await newSpace()
  const doc = await ok('POST', 'docs', { space_id: space.id, title: 'Notas' })
  const v2 = await ok('PATCH', `docs/${doc.id}`, { content: 'celular', rev: doc.rev })
  const conflict = await call('PATCH', `docs/${doc.id}`, { content: 'pc', rev: doc.rev })
  assert.equal(conflict.status, 409)
  assert.equal((conflict.data as any).data.content, 'celular')
  assert.equal((await ok('GET', `docs/${doc.id}`)).content, 'celular')
  await ok('PATCH', `docs/${doc.id}`, { content: 'pc', rev: v2.rev })
  const list = (await ok('GET', `spaces/${space.id}`)).docs
  assert.equal(list[0].content, undefined)
})

test('gravação repetida com a mesma chave não grava de novo', async () => {
  const { space, statuses, titles } = await newSpace()
  const send = (method: string, path: string, body: unknown, key: string) => call(method, path, body, { 'idempotency-key': key })
  const body = { space_id: space.id, status_id: statuses[0].id, title: 'uma só' }
  const first = await send('POST', 'tasks', body, 'k-post')
  assert.deepEqual((await send('POST', 'tasks', body, 'k-post')).data, first.data)
  assert.deepEqual(await titles(0), ['uma só'])
  for (let i = 0; i < 2; i++) assert.equal((await send('DELETE', `tasks/${(first.data as any).id}`, undefined, 'k-del')).status, 200)
  const doc = await ok('POST', 'docs', { space_id: space.id, title: 'd' })
  for (let i = 0; i < 2; i++) assert.equal(((await send('PATCH', `docs/${doc.id}`, { content: 'x', rev: 1 }, 'k-doc')).data as any).rev, 2)
  // Recusada não fica guardada: corrigida, a mesma chave vale.
  assert.equal((await send('POST', 'tasks', { ...body, title: '' }, 'k-ruim')).status, 400)
  assert.equal((await send('POST', 'tasks', body, 'k-ruim')).status, 200)
})

test('dois aparelhos na mesma tarefa: nada se perde', async () => {
  const { task } = await newSpace()
  const sub = (id: string, done = false, title = id) => ({ id, title, done })
  const t = await task('t', 0, { subtasks: [sub('a'), sub('b')], tags: ['x', 'y'], description: 'oi' })
  await ok('PATCH', `tasks/${t.id}`, { subtasks: [sub('a', false, 'A!'), sub('b'), sub('c')], tags: ['y', 'z'], description: 'oi, celular' })
  const base = { subtasks: t.subtasks, tags: t.tags, description: t.description }
  const r = await ok('PATCH', `tasks/${t.id}`, { base, subtasks: [sub('a', true), sub('d')], tags: ['x', 'y', 'w'], description: 'oi, pc' })
  assert.deepEqual(r.subtasks, [sub('a', true, 'A!'), sub('c'), sub('d')])
  assert.deepEqual(r.tags, ['y', 'z', 'w'])
  assert.ok(r.description.startsWith('oi, pc') && r.description.includes('celular'))
  assert.deepEqual(mergeList([sub('a')], [sub('a'), sub('b')], [sub('a'), sub('b')]), [sub('a'), sub('b')])
})

test('descrição juntada não se duplica nas gravações seguintes da mesma edição', () => {
  const one = mergeText('base', 'meu 1', 'deles')
  assert.equal(one, 'meu 1\n\n---\n\ndeles')
  assert.equal(mergeText('meu 1', 'meu 1 e 2', one), 'meu 1 e 2\n\n---\n\ndeles')
  assert.equal(mergeText('', 'meu', 'deles'), 'meu\n\n---\n\ndeles')
  assert.equal(mergeText('a', 'b', 'a'), 'b')
  assert.equal(mergeText('a', 'b', 'b'), 'b')
})

test('texto com caractere nulo é recusado em vez de cortado', async () => {
  assert.equal((await call('POST', 'spaces', { name: 'a\0b', color: '#2f6fde' })).status, 400)
})

test('sem sessão o corpo não é lido, e o login só aceita corpo pequeno', async () => {
  const send = (path: string, body: string) =>
    fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
  assert.equal((await send('spaces', '{quebrado')).status, 401)
  assert.equal((await send('login', JSON.stringify({ password: 'x'.repeat(20_000) }))).status, 413)
})

test('limite de senha vale por visitante, pelo cabeçalho da hospedagem; cada senha errada deixa uma linha sem a senha, e o bloqueio, uma só', async (t) => {
  const registro = t.mock.method(console, 'error', () => {})
  assert.equal(visitor('::ffff:1.2.3.4'), '1.2.3.4')
  assert.equal(visitor('2001:db8:1:2:aaaa::1'), visitor('2001:0db8:1:2:bbbb:1:2:3'))
  assert.notEqual(visitor('2001:db8::1'), visitor('2001:db8:0:1::1'))
  const app = createApp({ db, password: PASSWORD, dist: 'dist', ipHeader: 'fly-client-ip' })
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/login`
  const attempt = async (ip: string, password: string) =>
    (await fetch(url, {
      method: 'POST', body: JSON.stringify({ password }),
      headers: { 'content-type': 'application/json', 'fly-client-ip': ip, 'x-forwarded-for': `${Math.random()}, 9.9.9.9` },
    })).status
  for (let i = 0; i < 10; i++) assert.equal(await attempt('1.1.1.1', 'tentativa-errada'), 401)
  // Quem insiste depois do bloqueio segue recusado, mas não faz o registro crescer.
  for (let i = 0; i < 5; i++) assert.equal(await attempt('1.1.1.1', PASSWORD), 429)
  assert.equal(await attempt('2.2.2.2', PASSWORD), 200)
  const linhas = registro.mock.calls.map((c) => String(c.arguments[0]))
  assert.equal(linhas.length, 11, 'uma linha por senha errada, uma pelo bloqueio, nenhuma pela que entrou')
  assert.match(linhas[0]!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z senha recusada de 1\.1\.1\.1$/)
  assert.match(linhas[10]!, /Z senha recusada de 1\.1\.1\.1 \(bloqueado: tentativas demais\)$/)
  assert.ok(!linhas.join('\n').includes('tentativa-errada') && !linhas.join('\n').includes(PASSWORD))
  app.close()
  app.closeAllConnections()
})

test('endereço malformado ("GET //") é recusado com 400, sem linha no registro', async (t) => {
  const registro = t.mock.method(console, 'error', () => {})
  const res = await fetch(`${base}//`)
  assert.equal(res.status, 400)
  assert.deepEqual(await res.json(), { error: 'Endereço inválido.' })
  assert.equal(registro.mock.callCount(), 0)
})

test('envio cortado no meio (login sem sessão que fecha a conexão antes do fim do corpo) não deixa linha no registro', async (t) => {
  const registro = t.mock.method(console, 'error', () => {})
  const chegou = once(server, 'connection')
  const socket = connect(Number(new URL(base).port), '127.0.0.1').on('error', () => {})
  socket.end('POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"pass')
  const [noServidor] = await chegou
  if (!noServidor.destroyed) await new Promise((r) => noServidor.once('close', r))
  await new Promise(setImmediate)
  assert.deepEqual(registro.mock.calls.map((c) => String(c.arguments[0])), [])
})

test('bookmark só aceita http(s)', async () => {
  const { space } = await newSpace()
  const make = (url: string) => call('POST', 'bookmarks', { space_id: space.id, url, title: 't' })
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'exemplo', 'file:///c:/x']) assert.equal((await make(url)).status, 400)
  assert.equal((await make('https://exemplo.com/a')).status, 200)
})

test('excluir espaço leva tudo junto', async () => {
  const { space, task } = await newSpace()
  const t = await task('x')
  await ok('DELETE', `spaces/${space.id}`)
  assert.equal((await call('GET', `spaces/${space.id}`)).status, 404)
  assert.equal((await call('PATCH', `tasks/${t.id}`, { title: 'y' })).status, 404)
})

test('lixeira, histórico e busca pelo HTTP: desfazer com a chave repetida, busca com acento no endereço', async () => {
  const { space, task } = await newSpace()
  const t = await task('Orçamento da reforma')
  const { trash_id } = await ok('DELETE', `tasks/${t.id}`)
  assert.deepEqual((await ok('GET', 'trash')).filter((i: any) => i.id === trash_id).map((i: any) => [i.kind, i.title, i.space]), [['task', 'Orçamento da reforma', 'Casa']])
  const desfazer = () => call('POST', `trash/${trash_id}/restore`, {}, { 'idempotency-key': 'k-desfazer' })
  const voltou = await desfazer()
  assert.deepEqual([voltou.status, voltou.data], [200, { kind: 'task', space_id: space.id, id: t.id }])
  assert.deepEqual((await desfazer()).data, voltou.data)
  const denovo = await call('POST', `trash/${trash_id}/restore`, {})
  assert.deepEqual([denovo.status, denovo.data.error], [404, 'Este item não está mais na lixeira.'])

  const hits = await ok('GET', `search?q=${encodeURIComponent('orçamento REFORMA')}`)
  assert.deepEqual(hits.filter((h: any) => h.id === t.id).map((h: any) => [h.kind, h.space, h.title]), [['task', 'Casa', 'Orçamento da reforma']])

  const doc = await ok('POST', 'docs', { space_id: space.id, title: 'Notas' })
  await ok('PATCH', `docs/${doc.id}`, { content: 'texto', rev: 1 })
  const [versao] = await ok('GET', `docs/${doc.id}/versions`)
  assert.deepEqual([versao.title, versao.size, versao.content], ['Notas', 0, undefined])
  assert.equal((await ok('GET', `docs/${doc.id}/versions/${versao.id}`)).content, '')
  const restaurado = await ok('POST', `docs/${doc.id}/versions/${versao.id}/restore`, {})
  assert.deepEqual([restaurado.content, restaurado.rev], ['', 3])
})

test('rotas estranhas dão 404/405, não 500', async () => {
  for (const [m, p] of [['GET', 'nada'], ['GET', 'constructor'], ['GET', 'tasks/abc'], ['GET', 'tasks/1/2/3'], ['POST', 'docs/1/move'], ['DELETE', 'spaces']] as const) {
    const { status } = await call(m, p, m === 'POST' ? {} : undefined)
    assert.ok(status === 404 || status === 405, `${m} ${p} -> ${status}`)
  }
  for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/package.json', '/%']) {
    const body = await (await fetch(base + p)).text()
    assert.ok(!body.includes('"plat-projetos"'), p)
  }
})

test('backup é um banco SQLite íntegro', async () => {
  const res = await call('GET', 'backup')
  assert.equal(res.status, 200)
  assert.equal(Buffer.from(res.data as ArrayBuffer).subarray(0, 15).toString(), 'SQLite format 3')
})

test('planejar no tempo pelo HTTP: o cabeçalho X-Today chega à agenda e à recorrência; dependências recusadas dão 400', async () => {
  const { space, statuses, task } = await newSpace()
  const hoje = deviceToday('')
  const dia = (n: number) => addDays(hoje, n)
  const t = await task('Regar as plantas', 0, { due_date: hoje, repeat: 'day' })
  // O banco é o mesmo para o arquivo inteiro: da agenda, só o que é deste espaço.
  const faixas = async (xToday?: string) => {
    const r = await call('GET', 'agenda', undefined, xToday === undefined ? {} : { 'x-today': xToday })
    assert.equal(r.status, 200)
    return Object.entries(r.data).flatMap(([faixa, itens]) => (itens as any[]).filter((i) => i.space_id === space.id).map((i) => `${faixa}: ${i.title}`))
  }
  assert.deepEqual(await faixas(), ['today: Regar as plantas'])
  assert.deepEqual(await faixas(dia(1)), ['overdue: Regar as plantas'], 'no aparelho já é amanhã')
  assert.deepEqual(await faixas(dia(-1)), ['week: Regar as plantas'], 'no aparelho ainda é ontem')
  for (const ignorado of [dia(2), dia(-30), 'amanha', '2026-02-30', '']) assert.deepEqual(await faixas(ignorado), ['today: Regar as plantas'], ignorado)

  // Concluir com o hoje do aparelho, e a mesma gravação reenviada: uma próxima só, e a mesma resposta.
  const concluir = () =>
    call('POST', `tasks/${t.id}/move`, { status_id: statuses[2].id }, { 'idempotency-key': 'concluir-regar', 'x-today': dia(1) })
  const primeira = await concluir()
  assert.equal(primeira.status, 200)
  assert.deepEqual(primeira.data.next.map((n: any) => [n.title, n.due_date, n.repeat, n.status_id]), [['Regar as plantas', dia(2), 'day', statuses[0].id]])
  assert.deepEqual((await concluir()).data, primeira.data)
  const { tasks } = await ok('GET', `spaces/${space.id}`)
  assert.deepEqual(tasks.map((x: any) => [x.repeat, x.due_date, x.blocked_by]), [['', hoje, []], ['day', dia(2), []]])
  assert.deepEqual(await faixas(), ['week: Regar as plantas', 'done: Regar as plantas'])

  const a = await task('a')
  const b = await task('b')
  const outro = await newSpace()
  const deFora = await outro.task('de fora')
  const recusa = async (id: number, body: unknown) => {
    const r = await call('PATCH', `tasks/${id}`, body)
    assert.equal(r.status, 400)
    return r.data.error
  }
  assert.deepEqual((await ok('PATCH', `tasks/${a.id}`, { blocked_by: [b.id] })).blocked_by, [b.id])
  assert.equal(await recusa(b.id, { blocked_by: [a.id] }), 'Isso criaria um círculo de dependências.')
  assert.equal(await recusa(b.id, { blocked_by: [b.id] }), 'Uma tarefa não pode bloquear a si mesma.')
  assert.equal(await recusa(b.id, { blocked_by: [deFora.id] }), 'A tarefa que bloqueia precisa ser do mesmo espaço.')
  assert.equal(await recusa(b.id, { repeat: 'week' }), 'Para repetir, a tarefa precisa de prazo.')
})

// Um servidor só para o teste, com banco próprio: aqui o banco é quebrado de propósito.
async function appProprio(t: { after: (fn: () => void) => void }, banco = openDb(':memory:')) {
  const app = createApp({ db: banco, password: PASSWORD, dist: 'dist' })
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r))
  t.after(() => {
    app.close()
    app.closeAllConnections()
  })
  const raiz = `http://127.0.0.1:${(app.address() as AddressInfo).port}`
  const login = await fetch(`${raiz}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }),
  })
  return { banco, raiz, sessao: login.headers.get('set-cookie')!.split(';')[0]! }
}

const HORA = String.raw`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z`

test('/healthz consulta o banco: 200 com ele de pé, 503 curto com ele fora, sem sessão e sem detalhe', async (t) => {
  const registro = t.mock.method(console, 'error', () => {})
  const { banco, raiz } = await appProprio(t)
  const saude = async () => {
    const res = await fetch(`${raiz}/healthz`)
    return [res.status, await res.text()]
  }
  assert.deepEqual(await saude(), [200, '{"ok":true}'])
  banco.close()
  assert.deepEqual(await saude(), [503, '{"ok":false}'])
  assert.equal(registro.mock.callCount(), 1)
  assert.match(String(registro.mock.calls[0]!.arguments[0]), new RegExp(`${HORA} erro 503 GET /healthz: .*database is not open`))
})

test('erro 5xx registra hora, método e caminho numa linha, sem query, corpo, cookie nem pilha', async (t) => {
  const registro = t.mock.method(console, 'error', () => {})
  const { banco, raiz, sessao } = await appProprio(t)
  const post = (path: string, body: unknown) =>
    fetch(`${raiz}/api/${path}`, { method: 'POST', headers: { cookie: sessao, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const espaco = (await (await post('spaces', { name: 'Casa', color: '#2F6FDE' })).json()) as { id: number }
  banco.exec('DROP TABLE bookmarks')
  const res = await post('bookmarks?q=busca-secreta', { space_id: espaco.id, title: 'corpo-secreto', url: 'https://exemplo.example' })
  assert.equal(res.status, 500)
  assert.deepEqual(await res.json(), { error: 'Erro interno no servidor.' })
  assert.equal(registro.mock.callCount(), 1)
  assert.equal(registro.mock.calls[0]!.arguments.length, 1, 'uma linha de texto, não o objeto do erro')
  const linha = String(registro.mock.calls[0]!.arguments[0])
  assert.match(linha, new RegExp(`${HORA} erro 500 POST /api/bookmarks: .*no such table`))
  for (const segredo of ['busca-secreta', 'corpo-secreto', sessao, PASSWORD, '\n']) assert.ok(!linha.includes(segredo), segredo)

  // Erro esperado (4xx) não é registrado.
  assert.equal((await fetch(`${raiz}/api/nada`, { headers: { cookie: sessao } })).status, 404)
  assert.equal(registro.mock.callCount(), 1)
})

test('JSON grande vai com gzip para quem aceita; corpo pequeno, backup e anexo não são comprimidos', async (t) => {
  const { banco, raiz, sessao } = await appProprio(t)
  seed(banco, { tarefas: 1000 })
  // http.get em vez de fetch: os bytes como saíram do servidor, sem o cliente descomprimir por conta própria.
  const pedir = (path: string, aceita: string) =>
    new Promise<{ status: number; headers: IncomingHttpHeaders; corpo: Buffer }>((resolve, reject) => {
      get(`${raiz}${path}`, { headers: { cookie: sessao, 'accept-encoding': aceita } }, (res) => {
        const partes: Buffer[] = []
        res.on('data', (p: Buffer) => partes.push(p))
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, corpo: Buffer.concat(partes) }))
      }).on('error', reject)
    })

  const puro = await pedir('/api/spaces/1', 'identity')
  const gz = await pedir('/api/spaces/1', 'gzip, deflate, br')
  assert.deepEqual([puro.status, puro.headers['content-encoding'], puro.headers.vary], [200, undefined, 'Accept-Encoding'])
  assert.deepEqual([gz.status, gz.headers['content-encoding'], gz.headers.vary], [200, 'gzip', 'Accept-Encoding'])
  assert.equal(Number(puro.headers['content-length']), puro.corpo.length)
  assert.equal(Number(gz.headers['content-length']), gz.corpo.length)
  assert.equal(JSON.parse(puro.corpo.toString()).tasks.length, 600, 'o espaço grande da semente')
  assert.ok(gunzipSync(gz.corpo).equals(puro.corpo), 'descomprimido, é o mesmo corpo')
  t.diagnostic(`espaço com 600 tarefas: ${puro.corpo.length} bytes sem gzip, ${gz.corpo.length} com`)
  assert.ok(gz.corpo.length * 5 < puro.corpo.length, `${gz.corpo.length} de ${puro.corpo.length}`)

  const pequeno = await pedir('/api/spaces', 'gzip')
  assert.ok(pequeno.corpo.length < 1024 && pequeno.headers['content-encoding'] === undefined)
  assert.doesNotThrow(() => JSON.parse(pequeno.corpo.toString()))

  const backup = await pedir('/api/backup', 'gzip')
  assert.deepEqual([backup.status, backup.headers['content-encoding']], [200, undefined])
  assert.equal(backup.corpo.subarray(0, 15).toString(), 'SQLite format 3')

  const { id, n } = banco.prepare('SELECT min(id) AS id, count(*) AS n FROM files WHERE deleted_at IS NULL').get() as { id: number; n: number }
  assert.ok(n > 0, 'a semente traz anexos')
  const anexo = await pedir(`/api/files/${id}`, 'gzip')
  assert.deepEqual([anexo.status, anexo.headers['content-encoding']], [200, undefined])
  assert.equal(Number(anexo.headers['content-length']), anexo.corpo.length)
})

test('porta que não abre: mensagem em português com a porta e como trocar', () => {
  const ocupada = listenError(Object.assign(new Error('listen EADDRINUSE: address already in use :::3000'), { code: 'EADDRINUSE' }), 3000)
  assert.match(ocupada, /^A porta 3000 já está em uso por outro programa/)
  assert.match(ocupada, /variável PORT/)
  assert.ok(!ocupada.includes('EADDRINUSE') && !ocupada.includes('\n'))
  assert.equal(listenError(Object.assign(new RangeError('options.port should be >= 0'), { code: 'ERR_SOCKET_BAD_PORT' }), NaN), 'A variável PORT precisa ser um número de 0 a 65535.')
  assert.equal(listenError(Object.assign(new Error('listen EACCES: permission denied 0.0.0.0:80'), { code: 'EACCES' }), 80), 'Não foi possível abrir a porta 80: listen EACCES: permission denied 0.0.0.0:80')
})

test('senha configurada: em produção o mínimo é 12 e recusa; fora dela 8 a 11 só avisam; a mensagem nunca cita a senha', () => {
  assert.equal(passwordProblem('doze-letras!', true), null)
  assert.equal(passwordProblem('doze-letras!', false), null)
  for (const senha of ['', 'curta', 'onze-letras']) {
    const p = passwordProblem(senha, true)!
    assert.equal(p.fatal, true, senha)
    assert.match(p.message, /pelo menos 12 caracteres/)
    assert.match(p.message, /APP_PASSWORD/)
  }
  const aviso = passwordProblem('onze-letras', false)!
  assert.equal(aviso.fatal, false)
  assert.match(aviso.message, /menos de 12 caracteres/)
  assert.ok(!aviso.message.includes('\n') && !aviso.message.includes('onze-letras'))
  // Vazia ou muito curta não sobe nem em casa: senha vazia deixaria qualquer um entrar.
  for (const senha of ['', 'sete-le']) assert.deepEqual([passwordProblem(senha, false)!.fatal, /pelo menos 8/.test(passwordProblem(senha, false)!.message)], [true, true])
  assert.equal(passwordProblem('oito-let', false)!.fatal, false)
})

test('volume: em produção, pasta do banco que não existe faz o servidor recusar em vez de criar', () => {
  const pastas: string[] = []
  const existe = (sim: boolean) => (dir: string) => (pastas.push(dir), sim)
  const recusa = missingVolume('/data/projetos.db', true, existe(false))!
  assert.match(recusa, /^A pasta \/data não existe\. Monte um volume nela para os dados não se perderem ao recriar o contêiner/)
  assert.deepEqual(pastas, ['/data'], 'olha a pasta, não o arquivo')
  assert.equal(missingVolume('/data/projetos.db', true, existe(true)), null)
  assert.equal(missingVolume('/data/projetos.db', false, existe(false)), null, 'fora de produção a pasta continua sendo criada')
})
