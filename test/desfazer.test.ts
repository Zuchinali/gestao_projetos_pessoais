import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openDb } from '../server/db.ts'

// O "Desfazer" de uma exclusão (src/api.ts) contra o servidor de verdade, com a rede caindo quando o teste manda, e o
// texto do aviso de uma gravação recusada.
const SENHA = 'senha-de-teste'
const servidor = createApp({ db: openDb(':memory:'), password: SENHA, dist: 'dist' })
const rede = globalThis.fetch
let base = ''
let cookie = ''
let semRede = false
const pedidos: string[] = []
globalThis.fetch = async (input, init = {}) => {
  pedidos.push(`${init.method ?? 'GET'} ${String(input).slice('/api/'.length)}`)
  if (semRede) throw new TypeError('fetch failed')
  const headers = new Headers(init.headers)
  headers.set('cookie', cookie)
  return rede(base + String(input), { ...init, headers })
}
/** Quem espera a conexão voltar escuta 'online': é por aqui que o teste manda a fila tentar de novo. */
const ouvintes: (() => void)[] = []
const fingir = (nome: string, value: unknown) => Object.defineProperty(globalThis, nome, { value, configurable: true, writable: true })
fingir('localStorage', { setItem() {}, removeItem() {} })
fingir('addEventListener', (tipo: string, f: () => void) => void (tipo === 'online' && ouvintes.push(f)))
const api = await import('../src/api.ts')

async function direto(method: string, path: string, body?: unknown) {
  const res = await rede(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return (await res.json()) as any
}

before(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`
  const res = await rede(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: SENHA }),
  })
  cookie = res.headers.get('set-cookie')!.split(';')[0]!
})
after(() => {
  servidor.close()
  servidor.closeAllConnections()
})

test('Desfazer apertado sem conexão: a restauração espera a exclusão e sai depois dela', { timeout: 20_000 }, async () => {
  const espaco = await direto('POST', 'spaces', { name: 'Desfazer', color: '#2f6fde', icon: '' })
  const { statuses } = await direto('GET', `spaces/${espaco.id}`)
  const tarefa = await direto('POST', 'tasks', { space_id: espaco.id, status_id: statuses[0].id, title: 'Volta já' })
  const titulos = async () => (await direto('GET', `spaces/${espaco.id}`)).tasks.map((t: any) => t.title)

  semRede = true
  const excluida = api.write<{ trash_id: number }>('DELETE', `tasks/${tarefa.id}`)
  const desfeita = api.undoDelete(excluida)
  // A fila parou à espera da conexão: nada foi excluído, e o pedido de restaurar ainda nem existe.
  for (const fim = performance.now() + 5000; !ouvintes.length; ) {
    assert.ok(performance.now() < fim, 'a fila não parou à espera da conexão')
    await new Promise((r) => setImmediate(r))
  }
  assert.deepEqual(pedidos, [`DELETE tasks/${tarefa.id}`])
  assert.deepEqual(await titulos(), ['Volta já'])

  semRede = false
  ouvintes.splice(0).forEach((avisar) => avisar())
  const { trash_id } = await excluida
  assert.deepEqual(await desfeita, { kind: 'task', space_id: espaco.id, id: tarefa.id })
  assert.deepEqual(pedidos, [`DELETE tasks/${tarefa.id}`, `DELETE tasks/${tarefa.id}`, `POST trash/${trash_id}/restore`])
  assert.deepEqual(await titulos(), ['Volta já'])
  assert.deepEqual(await direto('GET', 'trash'), [])
})

test('exclusão recusada não tem o que desfazer: nenhum pedido sai', async () => {
  pedidos.length = 0
  assert.equal(await api.undoDelete(Promise.resolve(undefined)), undefined)
  assert.deepEqual(pedidos, [])
})

test('a recusa que chega da fila leva a gravação: o aviso pode dizer o item e devolver o texto', async () => {
  const recusa = await api.write('PATCH', 'tasks/999999', () => ({ description: 'texto que não pode sumir' })).catch((err) => err)
  assert.ok(recusa instanceof api.ApiError)
  assert.equal(recusa.status, 404)
  assert.deepEqual(recusa.saved, { method: 'PATCH', path: 'tasks/999999', body: { description: 'texto que não pode sumir' } })
  assert.equal(recusa.late, false, 'respondida na hora: a pessoa ainda está no que fez')
})

test('o aviso de gravação recusada diz qual item era e o motivo', () => {
  const motivo = 'Este item não existe mais.'
  assert.equal(
    api.refusedText({ method: 'PATCH', path: 'tasks/12', body: { title: ' Comprar tinta ' } }, motivo),
    'A alteração na tarefa "Comprar tinta" não foi salva. Este item não existe mais.',
  )
  // Sem o título na gravação, vale o caminho traduzido.
  assert.equal(
    api.refusedText({ method: 'PATCH', path: 'tasks/12', body: { description: 'texto' } }, motivo),
    'A alteração em uma tarefa não foi salva. Este item não existe mais.',
  )
  assert.equal(api.refusedText({ method: 'DELETE', path: 'docs/3' }, motivo), `A alteração em um doc não foi salva. ${motivo}`)
  assert.equal(api.refusedText({ method: 'PATCH', path: 'spaces/1', body: { name: 'Casa' } }, ''), 'A alteração no espaço "Casa" não foi salva.')
  assert.equal(api.refusedText({ method: 'POST', path: 'statuses/4/move', body: { before_id: null } }, ''), 'A alteração em uma coluna não foi salva.')
  assert.equal(api.refusedText({ method: 'POST', path: 'trash/9/restore', body: {} }, motivo), `A alteração na lixeira não foi salva. ${motivo}`)
  // Título comprido não toma o aviso inteiro.
  const longo = api.refusedText({ method: 'PATCH', path: 'bookmarks/2', body: { title: 'x'.repeat(200) } }, '')
  assert.equal(longo, `A alteração no bookmark "${'x'.repeat(60)}…" não foi salva.`)
})
