import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, mock, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openDb } from '../server/db.ts'

// As leituras guardadas no aparelho (src/api.ts: lastRead, keepRead, patchRead, forgetReads, readOrLast) contra o
// servidor de verdade, com um navegador de mentira em volta: rede que cai quando o teste manda, Cache API e
// localStorage em memória (o "aparelho", que continua lá quando a aba fecha) e relógio parado.
type Api = typeof import('../src/api.ts')

const SENHA = 'senha-de-teste'
const servidor = createApp({ db: openDb(':memory:'), password: SENHA, dist: 'dist' })
const rede = globalThis.fetch
let base = ''
let cookie = ''

let semRede = false
let semSessao = false
/** Enquanto houver uma, a resposta das leituras fica parada no caminho até ela resolver. */
let segurar: Promise<void> | null = null
const pedidos: string[] = []
globalThis.fetch = async (input, init = {}) => {
  const method = init.method ?? 'GET'
  pedidos.push(`${method} ${String(input).slice('/api/'.length)}`)
  if (semRede) throw new TypeError('fetch failed')
  if (semSessao && !String(input).endsWith('/login')) return Response.json({ error: 'Entre com a sua senha.' }, { status: 401 })
  const headers = new Headers(init.headers)
  headers.set('cookie', cookie)
  const res = await rede(base + String(input), { ...init, headers })
  if (method === 'GET' && segurar) await segurar
  return res
}

/** O que a Cache API guarda: nome do cache → endereço → texto. Vale para todas as abas, como no aparelho. */
const aparelho = new Map<string, Map<string, string>>()
const cacheApi = {
  keys: async () => [...aparelho.keys()],
  delete: async (nome: string) => aparelho.delete(nome),
  open: async (nome: string) => {
    if (!aparelho.has(nome)) aparelho.set(nome, new Map())
    const itens = aparelho.get(nome)!
    return {
      match: async (url: string) => (itens.has(url) ? new Response(itens.get(url)) : undefined),
      put: async (url: string, res: Response) => void itens.set(url, await res.text()),
    }
  },
}
/** O que está guardado no aparelho, de todos os caches juntos. */
const noAparelho = () => Object.fromEntries([...aparelho.values()].flatMap((itens) => [...itens]))

class Armazenamento {
  [chave: string]: unknown
  getItem(k: string) {
    return Object.hasOwn(this, k) ? (this[k] as string) : null
  }
  setItem(k: string, v: string) {
    this[k] = String(v)
  }
  removeItem(k: string) {
    delete this[k]
  }
}
// Relógio parado, como em fila.test.ts: a espera entre tentativas nunca vence sozinha; quem espera a conexão escuta
// 'online', e é por ali que o teste a devolve.
mock.timers.enable({ apis: ['setTimeout'] })
const ouvintes: (() => void)[] = []
const fingir = (nome: string, value: unknown) => Object.defineProperty(globalThis, nome, { value, configurable: true, writable: true })
fingir('localStorage', new Armazenamento())
fingir('addEventListener', (tipo: string, f: () => void) => void (tipo === 'online' && ouvintes.push(f)))
fingir('navigator', {})

let abas = 0
/** Uma aba recém-aberta: outra cópia do módulo, com a memória vazia, sobre o mesmo aparelho. `script` = a versão do app. */
async function abrirAba({ script = '/assets/index-1.js', comCacheApi = true } = {}): Promise<Api> {
  ouvintes.length = pedidos.length = 0
  semRede = semSessao = false
  segurar = null
  fingir('document', { activeElement: null, querySelector: () => ({ getAttribute: () => script }) })
  if (comCacheApi) fingir('caches', cacheApi)
  else Reflect.deleteProperty(globalThis, 'caches')
  return import(`../src/api.ts?cache=${++abas}`)
}

async function ate(cond: () => boolean) {
  for (const fim = performance.now() + 5000; !cond(); ) {
    assert.ok(performance.now() < fim, 'o que o teste esperava não aconteceu')
    await new Promise((r) => setImmediate(r))
  }
}
/** Deixa as gravações no aparelho (que são assíncronas) terminarem. */
const assentar = () => new Promise((r) => setImmediate(r))
async function voltarConexao() {
  semRede = false
  await ate(() => ouvintes.length > 0)
  for (const avisar of ouvintes.splice(0)) avisar()
}

async function direto(method: string, path: string, body?: unknown) {
  const res = await rede(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return (await res.json()) as any
}
async function novoDoc(content: string) {
  const espaco = await direto('POST', 'spaces', { name: 'Guardado', color: '#2f6fde', icon: '' })
  return direto('POST', 'docs', { space_id: espaco.id, title: 'Doc', content })
}

const teste = (nome: string, fn: () => Promise<void>) => test(nome, { timeout: 20_000 }, fn)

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
beforeEach(() => {
  aparelho.clear()
  for (const k of Object.keys(localStorage)) localStorage.removeItem(k)
})
after(() => {
  mock.timers.reset()
  servidor.close()
  servidor.closeAllConnections()
})

teste('a última resposta guardada vale em outra aba pela Cache API; sem ela, só na memória da aba', async () => {
  const a = await abrirAba()
  assert.equal(await a.lastRead('spaces'), undefined, 'aparelho que nunca leu não tem o que mostrar')
  a.keepRead('spaces', '[1]')
  a.keepRead('spaces', '[1,2]')
  assert.equal(await a.lastRead('spaces'), '[1,2]')
  assert.equal(await (await abrirAba()).lastRead('spaces'), '[1,2]', 'a aba nova abre com o que a outra guardou por último')

  const semApi = await abrirAba({ comCacheApi: false })
  assert.equal(await semApi.lastRead('spaces'), undefined)
  semApi.keepRead('spaces', '[3]')
  assert.equal(await semApi.lastRead('spaces'), '[3]')
  assert.equal(await (await abrirAba({ comCacheApi: false })).lastRead('spaces'), undefined)
})

teste('versão nova do app não abre com o que a antiga guardou, e apaga', async () => {
  const antiga = await abrirAba({ script: '/assets/index-antiga.js' })
  antiga.keepRead('spaces', '[{"formato":"antigo"}]')
  await assentar()
  assert.deepEqual(noAparelho(), { '/api/spaces': '[{"formato":"antigo"}]' })

  const nova = await abrirAba({ script: '/assets/index-nova.js' })
  assert.equal(await nova.lastRead('spaces'), undefined)
  assert.deepEqual(noAparelho(), {})
})

teste('readOrLast lê e guarda; sem conexão devolve a guardada; sem nenhuma, espera a conexão', async () => {
  const doc = await novoDoc('texto do servidor')
  const a = await abrirAba()
  assert.equal((await a.readOrLast<any>(`docs/${doc.id}`)).content, 'texto do servidor')
  await assentar()

  // Outra aba, sem conexão: abre pelo que ficou guardado, e getNet().offline diz que não há conexão.
  const b = await abrirAba()
  semRede = true
  assert.equal((await b.readOrLast<any>(`docs/${doc.id}`)).content, 'texto do servidor')
  assert.equal(b.getNet().offline, true)

  // Doc nunca aberto neste aparelho: nada a mostrar. A promessa espera, e é por `offline` que a tela sabe o motivo.
  const outro = await novoDoc('nunca aberto aqui')
  const c = await abrirAba()
  semRede = true
  const veio: { content: string }[] = []
  void c.readOrLast<{ content: string }>(`docs/${outro.id}`).then((d) => veio.push(d))
  await ate(() => c.getNet().offline)
  assert.equal(veio.length, 0)
  await voltarConexao()
  await ate(() => veio.length > 0)
  assert.equal(veio[0]!.content, 'nunca aberto aqui')
  assert.equal(c.getNet().offline, false)
})

teste('doc editado sem conexão e fechado: reabre com o texto novo, e a gravação retomada o leva ao servidor', async () => {
  const doc = await novoDoc('antes')
  const a = await abrirAba()
  const aberto = await a.readOrLast<any>(`docs/${doc.id}`)
  semRede = true
  // O que a store faz ao salvar: o guardado acompanha a tela já, e a gravação entra na fila.
  a.patchRead(`docs/${doc.id}`, { content: 'antes e depois' })
  void a.write('PATCH', `docs/${doc.id}`, () => ({ content: 'antes e depois', rev: aberto.rev })).catch(() => {})
  await ate(() => ouvintes.length > 0)

  // Fecha e reabre sem conexão: a tela não volta ao texto de antes da edição.
  const b = await abrirAba()
  semRede = true
  b.resumeWrites(() => assert.fail('nada devia ser recusado'))
  const reaberto = await b.readOrLast<any>(`docs/${doc.id}`)
  assert.deepEqual([reaberto.content, reaberto.rev], ['antes e depois', aberto.rev])

  await voltarConexao()
  await b.writesIdle()
  assert.equal((await direto('GET', `docs/${doc.id}`)).content, 'antes e depois')
})

teste('resposta que nasceu velha (houve gravação enquanto a leitura viajava) não passa por cima do guardado', async () => {
  const doc = await novoDoc('antes')
  const a = await abrirAba()
  const aberto = await a.readOrLast<any>(`docs/${doc.id}`)
  let soltar = () => {}
  segurar = new Promise((r) => (soltar = r))
  const releitura = a.readOrLast<any>(`docs/${doc.id}`) // o servidor responde "antes", e a resposta fica no caminho
  await ate(() => pedidos.filter((p) => p === `GET docs/${doc.id}`).length === 2)
  a.patchRead(`docs/${doc.id}`, { content: 'depois' })
  await a.write('PATCH', `docs/${doc.id}`, () => ({ content: 'depois', rev: aberto.rev }))
  soltar()
  assert.equal((await releitura).content, 'antes')
  assert.equal(JSON.parse((await a.lastRead(`docs/${doc.id}`))!).content, 'depois')
})

teste('sessão vencida (401) apaga o guardado; com a tela de senha na frente nada é guardado, lido nem pedido', async () => {
  const a = await abrirAba()
  a.keepRead('spaces', '[1]')
  await assentar()
  assert.deepEqual(noAparelho(), { '/api/spaces': '[1]' })

  semSessao = true
  let lido: unknown
  void a.read('spaces').then((d) => (lido = d))
  await ate(() => a.getNet().locked)
  await assentar()
  assert.deepEqual(noAparelho(), {})
  assert.equal(await a.lastRead('spaces'), undefined)
  a.keepRead('spaces', '[2]')
  await assentar()
  assert.deepEqual(noAparelho(), {})
  const antes = pedidos.length
  void a.read('agenda').catch(() => {})
  await assentar()
  assert.equal(pedidos.length, antes, 'leitura nova espera a senha sem ir ao servidor')

  semSessao = false
  assert.equal(await a.login(SENHA), null)
  await ate(() => lido !== undefined)
  assert.ok(Array.isArray(lido))
})
