import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { mergeList, mergeText } from '../server/api.ts'
import { createAuth, visitor } from '../server/auth.ts'
import { openDb } from '../server/db.ts'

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

test('sem sessão válida nada responde', async () => {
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

test('limite de senha vale por visitante, pelo cabeçalho da hospedagem', async () => {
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
  for (let i = 0; i < 10; i++) assert.equal(await attempt('1.1.1.1', 'errada'), 401)
  assert.equal(await attempt('1.1.1.1', PASSWORD), 429)
  assert.equal(await attempt('2.2.2.2', PASSWORD), 200)
  app.close()
  app.closeAllConnections()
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
