import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { isNewVersion } from '../src/pwa.ts'

const ORIGEM = 'https://app.test'
const pagina = (js: string) =>
  `<script type="module" crossorigin src="/assets/${js}"></script><link rel="stylesheet" crossorigin href="/assets/index-b2.css">`
const V1 = pagina('index-a1.js')
const V2 = pagina('index-z9.js')
const FONTE = '/assets/inter-c3.woff2'
/** O que o servidor de mentira entrega. Caminho ausente = sem conexão; Promise = rede que não responde. */
type Rede = Record<string, string | Promise<never>>
const servidor = (html = V1): Rede => ({
  '/': html,
  '/assets/index-a1.js': 'js 1',
  '/assets/index-z9.js': 'js 2',
  '/assets/index-b2.css': `@font-face{src:url(${FONTE}) format("woff2")}`,
  [FONTE]: 'fonte',
})

/** Carrega public/sw.js com `self`, `caches` e `fetch` de mentira. O prazo de 3 s da navegação vira 3 ms. */
function carregar(rede: Rede) {
  const caminho = (k: string | { url: string }) => (typeof k === 'string' ? k : new URL(k.url).pathname)
  const guardados = new Map<string, Response>()
  const cache = {
    match: async (k: string | { url: string }) => guardados.get(caminho(k))?.clone(),
    put: async (k: string | { url: string }, r: Response) => void guardados.set(caminho(k), r),
    delete: async (k: { url: string }) => guardados.delete(caminho(k)),
    keys: async () => [...guardados.keys()].map((p) => ({ url: ORIGEM + p })),
    addAll: async (lista: string[]) => lista.forEach((p) => guardados.set(p, new Response('velho'))),
  }
  const sw = {
    rede,
    pedidos: [] as string[],
    nomes: ['casca-v0', 'casca-v1', 'leituras'],
    janelas: [] as { postMessage: (m: unknown) => void; focus: () => void }[],
    abertas: [] as string[],
    ouvintes: {} as Record<string, (e: object) => void>,
    decidir: (() => '') as (method: string, url: string, mode: string, origin: string) => string,
    guardado: async (p: string) => guardados.get(p)?.clone().text(),
    /** Dispara um pedido como o navegador faria. `resposta` fica undefined quando o worker não toca nele. */
    async pedir(url: string, { method = 'GET', mode = 'no-cors' } = {}) {
      let resposta: Promise<Response> | undefined
      const esperas: Promise<unknown>[] = []
      sw.ouvintes.fetch!({
        request: { url: new URL(url, ORIGEM).href, method, mode },
        respondWith: (r: Promise<Response>) => void (resposta = r),
        waitUntil: (p: Promise<unknown>) => void esperas.push(p),
      })
      const texto = await (await resposta)?.text()
      return { texto, tocado: resposta !== undefined, terminar: () => Promise.all(esperas) }
    },
    /** Dispara install, activate ou notificationclick e espera o que o worker pediu para esperar. */
    async disparar(tipo: string, extra: object = {}) {
      const esperas: Promise<unknown>[] = []
      sw.ouvintes[tipo]!({ ...extra, waitUntil: (p: Promise<unknown>) => void esperas.push(p) })
      await Promise.all(esperas)
    },
  }
  const contexto = vm.createContext({
    URL,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms / 1000),
    caches: {
      open: async () => cache,
      keys: async () => sw.nomes,
      delete: async (nome: string) => void (sw.nomes = sw.nomes.filter((n) => n !== nome)),
    },
    fetch: async (pedido: string | { url: string }) => {
      const p = caminho(pedido)
      sw.pedidos.push(p)
      const corpo = sw.rede[p]
      if (corpo === undefined) throw new TypeError('sem conexão')
      return new Response(await corpo, { headers: { 'Content-Type': p.includes('.') ? 'application/octet-stream' : 'text/html; charset=utf-8' } })
    },
    self: {
      location: { origin: ORIGEM },
      addEventListener: (tipo: string, fn: (e: object) => void) => void (sw.ouvintes[tipo] = fn),
      skipWaiting: async () => {},
      clients: {
        claim: async () => {},
        matchAll: async () => sw.janelas,
        openWindow: async (url: string) => void sw.abertas.push(url),
      },
    },
  })
  vm.runInContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), contexto)
  sw.decidir = contexto.decidir
  return sw
}

/** Um worker já instalado com a versão 1. */
async function instalado() {
  const sw = carregar(servidor())
  await sw.disparar('install')
  sw.pedidos.length = 0
  return sw
}

test('decidir: /api/, o que não é GET e outra origem nunca são tocados', () => {
  const { decidir } = carregar({})
  const casos: [string, string, string, string][] = [
    ['GET', '/api/spaces', 'cors', 'rede'],
    ['GET', '/api/files/7', 'navigate', 'rede'],
    ['POST', '/api/tasks', 'cors', 'rede'],
    ['POST', '/', 'navigate', 'rede'],
    ['DELETE', '/assets/index-a1.js', 'cors', 'rede'],
    ['GET', 'https://fonts.exemplo.com/assets/x.woff2', 'cors', 'rede'],
    ['GET', 'https://outro.test/', 'navigate', 'rede'],
    ['GET', '/', 'navigate', 'pagina'],
    ['GET', '/qualquer/caminho', 'navigate', 'pagina'],
    ['GET', '/', 'cors', 'rede'], // a consulta de versão nova (src/pwa.ts) lê o HTML direto do servidor
    ['GET', '/sw.js', 'same-origin', 'rede'],
    ['GET', '/assets/index-a1.js', 'cors', 'asset'],
    ['GET', '/theme.js', 'no-cors', 'casca'],
    ['GET', '/manifest.webmanifest', 'cors', 'casca'],
    ['GET', '/icons/icon-192.png', 'no-cors', 'casca'],
  ]
  for (const [method, url, mode, esperado] of casos) {
    assert.equal(decidir(method, new URL(url, ORIGEM).href, mode, ORIGEM), esperado, `${method} ${url} (${mode})`)
  }
})

test('pedido de /api/, POST e outra origem passam sem resposta, sem rede e sem cópia', async () => {
  const sw = await instalado()
  for (const [url, opcoes] of [
    ['/api/spaces', {}],
    ['/api/tasks', { method: 'POST' }],
    ['/', { method: 'POST', mode: 'navigate' }],
    ['https://outro.test/assets/x.js', {}],
  ] as const) {
    const { tocado } = await sw.pedir(url, opcoes)
    assert.equal(tocado, false, url)
  }
  assert.deepEqual(sw.pedidos, [])
  assert.equal(await sw.guardado('/api/spaces'), undefined)
})

test('a instalação guarda o HTML, o que ele cita e as fontes do CSS: abre sem conexão na primeira vez', async () => {
  const sw = await instalado()
  sw.rede = {}
  assert.equal((await sw.pedir('/', { mode: 'navigate' })).texto, V1)
  for (const asset of ['/assets/index-a1.js', '/assets/index-b2.css', FONTE]) {
    assert.equal((await sw.pedir(asset)).texto, servidor()[asset], asset)
  }
  assert.equal((await sw.pedir('/theme.js')).texto, 'velho')
  // Só a navegação e o theme.js (que atualiza por trás) tentaram a rede.
  assert.deepEqual(sw.pedidos, ['/', '/theme.js'])
})

test('instalação falha quando um arquivo da casca não vem, em vez de guardar a casca pela metade', async () => {
  const rede = servidor()
  delete rede[FONTE]
  await assert.rejects(carregar(rede).disparar('install'))
})

test('navegação é rede primeiro: a versão nova chega, fica guardada e leva embora os assets que não cita mais', async () => {
  const sw = await instalado()
  sw.rede = servidor(V2)
  const { texto, terminar } = await sw.pedir('/', { mode: 'navigate' })
  assert.equal(texto, V2)
  await terminar()
  assert.equal(await sw.guardado('/'), V2)
  assert.equal(await sw.guardado('/assets/index-z9.js'), 'js 2')
  assert.equal(await sw.guardado('/assets/index-a1.js'), undefined)
  assert.equal(await sw.guardado(FONTE), 'fonte')
  assert.equal(await sw.guardado('/theme.js'), 'velho')
})

test('navegação com a rede caída ou lenta abre com o HTML guardado', async () => {
  const sw = await instalado()
  sw.rede = {}
  assert.equal((await sw.pedir('/', { mode: 'navigate' })).texto, V1)
  sw.rede = { '/': new Promise<never>(() => {}) }
  assert.equal((await sw.pedir('/', { mode: 'navigate' })).texto, V1)
})

test('HTML novo cujo asset não baixa não troca a versão guardada', async () => {
  const sw = await instalado()
  sw.rede = { '/': V2 }
  const { texto, terminar } = await sw.pedir('/', { mode: 'navigate' })
  assert.equal(texto, V2)
  await terminar()
  assert.equal(await sw.guardado('/'), V1)
  assert.equal(await sw.guardado('/assets/index-a1.js'), 'js 1')
})

test('resposta que não é HTML (erro do servidor) não vira a página guardada', async () => {
  const sw = await instalado()
  sw.rede = { '/healthz.json': '{"ok":true}' }
  await (await sw.pedir('/healthz.json', { mode: 'navigate' })).terminar()
  assert.equal(await sw.guardado('/'), V1)
})

test('/assets/ é guardado primeiro; o que vem da rede fica guardado', async () => {
  const sw = await instalado()
  sw.rede = { '/assets/index-a1.js': 'mudou no servidor', '/assets/novo-d4.js': 'pedaço' }
  assert.equal((await sw.pedir('/assets/index-a1.js')).texto, 'js 1')
  assert.deepEqual(sw.pedidos, [])
  const { texto, terminar } = await sw.pedir('/assets/novo-d4.js')
  assert.equal(texto, 'pedaço')
  await terminar()
  sw.rede = {}
  assert.equal((await sw.pedir('/assets/novo-d4.js')).texto, 'pedaço')
})

test('estático da casca: devolve o guardado e atualiza por trás', async () => {
  const sw = await instalado()
  sw.rede = { '/theme.js': 'novo' }
  const { texto, terminar } = await sw.pedir('/theme.js')
  assert.equal(texto, 'velho')
  await terminar()
  assert.equal((await sw.pedir('/theme.js')).texto, 'novo')
})

test('ativação apaga só os caches antigos da casca', async () => {
  const sw = carregar({})
  await sw.disparar('activate')
  assert.deepEqual(sw.nomes, ['casca-v1', 'leituras'])
})

test('clique na notificação: fecha, foca a janela aberta e manda o endereço; sem janela, abre uma', async () => {
  const sw = carregar({})
  const feito: unknown[] = []
  const notification = (data?: object) => ({ notification: { data, close: () => feito.push('fechou') } })
  await sw.disparar('notificationclick', notification())
  assert.deepEqual([feito, sw.abertas], [['fechou'], ['/#/hoje']])
  sw.janelas = [{ postMessage: (m) => feito.push({ ...(m as object) }), focus: () => feito.push('focou') }]
  await sw.disparar('notificationclick', notification({ url: '/#/e/3' }))
  assert.deepEqual(feito, ['fechou', 'fechou', { abrir: '/#/e/3' }, 'focou'])
  assert.deepEqual(sw.abertas, ['/#/hoje'])
})

test('isNewVersion: só o script principal de outro nome conta como versão nova', () => {
  const atual = '/assets/index-a1.js'
  assert.equal(isNewVersion(V1, atual), false)
  assert.equal(isNewVersion(V2, atual), true)
  assert.equal(isNewVersion('<script src="/theme.js"></script>' + V2, atual), true)
  // Fora de ordem, como outro build poderia escrever.
  assert.equal(isNewVersion('<script src="/assets/index-z9.js" type="module"></script>', atual), true)
  // Portal de wifi, página de erro, resposta vazia: nada de aviso falso.
  assert.equal(isNewVersion('<html><body>Entre na rede</body></html>', atual), false)
  assert.equal(isNewVersion('<script src="/captive.js"></script>', atual), false)
  assert.equal(isNewVersion('', atual), false)
  // Página que não sabe o próprio script (não deveria acontecer) não avisa a cada minuto.
  assert.equal(isNewVersion(V2, ''), false)
})
