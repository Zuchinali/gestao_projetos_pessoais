// Service worker escrito à mão, SÓ para a casca do app (HTML, /assets/ e os estáticos abaixo), para ele abrir sem
// conexão. Os dados não passam por aqui: /api/ e tudo o que não é GET seguem direto para a rede, sem resposta nem
// cópia daqui (as leituras guardadas e a fila de gravações são de src/api.ts).
// Este worker só mexe em caches de nome "casca-*": os outros caches da origem são de quem os criou.
const CACHE = 'casca-v1'
const CASCA = [
  '/theme.js',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon-180.png',
]
// Quanto a navegação espera a rede antes de abrir com o HTML guardado.
const PRAZO = 3000
// O servidor manda "Vary: Accept-Encoding"; a cópia vale para qualquer pedido do mesmo endereço.
const QUALQUER = { ignoreVary: true }

/**
 * O que fazer com um pedido: 'rede' = não tocar (o navegador segue como se este worker não existisse);
 * 'pagina' = rede primeiro, HTML guardado se ela não responder; 'asset' = guardado primeiro (nome com hash, nunca
 * muda); 'casca' = devolve o guardado e atualiza por trás.
 */
function decidir(method, url, mode, origin) {
  const { origin: dele, pathname } = new URL(url)
  if (method !== 'GET' || dele !== origin || pathname.startsWith('/api/')) return 'rede'
  if (pathname.startsWith('/assets/')) return 'asset'
  if (pathname.startsWith('/icons/') || CASCA.includes(pathname)) return 'casca'
  return mode === 'navigate' ? 'pagina' : 'rede'
}

/** Os caminhos de /assets/ citados num texto (o HTML cita o script e o CSS; o CSS cita as fontes). */
const citadosEm = (texto) => texto.match(/\/assets\/[\w.-]+/g) ?? []

/**
 * Guarda um HTML novo como a página da casca. Antes baixa o que ele cita em /assets/ e ainda não está guardado, e
 * só então troca o HTML e apaga os assets que ele não cita mais: se a conexão cair no meio, a versão guardada
 * continua inteira. HTML igual ao guardado não dá trabalho nenhum.
 * ponytail: só lê HTML e CSS. Se o build passar a dividir o JavaScript em pedaços carregados depois, esses só ficam
 * guardados após o primeiro uso com conexão (regra 'asset'); aí leia também o .js aqui.
 */
async function guardarPagina(resposta) {
  const html = await resposta.clone().text()
  const cache = await caches.open(CACHE)
  const antes = await cache.match('/')
  if (antes && (await antes.text()) === html) return
  const citados = new Set(citadosEm(html))
  // Um Set percorre também o que entra durante a volta: as fontes que cada CSS cita.
  for (const caminho of citados) {
    let guardado = await cache.match(caminho, QUALQUER)
    if (!guardado) {
      guardado = await fetch(caminho)
      if (!guardado.ok) throw new Error(`${caminho}: ${guardado.status}`)
      await cache.put(caminho, guardado.clone())
    }
    if (caminho.endsWith('.css')) for (const fonte of citadosEm(await guardado.text())) citados.add(fonte)
  }
  await cache.put('/', resposta)
  for (const pedido of await cache.keys()) {
    const { pathname } = new URL(pedido.url)
    if (pathname.startsWith('/assets/') && !citados.has(pathname)) await cache.delete(pedido, QUALQUER)
  }
}

const ehHtml = (resposta) => resposta.ok && (resposta.headers.get('Content-Type') ?? '').startsWith('text/html')

/** Rede primeiro, para versão velha nunca ficar presa; a resposta boa atualiza a cópia mesmo chegando depois do prazo. */
async function pagina(event) {
  const rede = fetch(event.request)
  event.waitUntil(
    rede
      // A cópia é tirada aqui, na hora: logo depois o navegador começa a ler a resposta e ela não se copia mais.
      .then((resposta) => ehHtml(resposta) && guardarPagina(resposta.clone()))
      .catch(() => {}), // sem conexão, ou um asset não veio: fica a cópia de antes
  )
  const guardada = await (await caches.open(CACHE)).match('/')
  if (!guardada) return rede
  const resposta = await Promise.race([rede, new Promise((ok) => setTimeout(ok, PRAZO))]).catch(() => null)
  return resposta?.ok ? resposta : guardada
}

async function asset(event) {
  const cache = await caches.open(CACHE)
  const guardado = await cache.match(event.request, QUALQUER)
  if (guardado) return guardado
  const resposta = await fetch(event.request)
  if (resposta.ok) event.waitUntil(cache.put(event.request, resposta.clone()))
  return resposta
}

async function casca(event) {
  const cache = await caches.open(CACHE)
  const guardado = await cache.match(event.request, QUALQUER)
  const rede = fetch(event.request).then(async (resposta) => {
    if (resposta.ok) await cache.put(event.request, resposta.clone())
    return resposta
  })
  if (!guardado) return rede
  event.waitUntil(rede.catch(() => {}))
  return guardado
}

const RESPOSTAS = { pagina, asset, casca }

self.addEventListener('fetch', (event) => {
  const { method, url, mode } = event.request
  const responder = RESPOSTAS[decidir(method, url, mode, self.location.origin)]
  if (responder) event.respondWith(responder(event))
})

// Guarda a casca inteira já na instalação, para a primeira abertura sem conexão funcionar: os estáticos, o HTML, o
// que ele cita em /assets/ e as fontes que o CSS cita. Se algo não vier, a instalação falha e o navegador tenta de
// novo na próxima visita. skipWaiting + clients.claim: a casca nova vale logo (o HTML é sempre da rede primeiro,
// então versões não se misturam além de um carregamento).
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await (await caches.open(CACHE)).addAll(CASCA)
      const html = await fetch('/', { cache: 'no-store' })
      if (!ehHtml(html)) throw new Error(`/: ${html.status}`)
      await guardarPagina(html)
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const nome of await caches.keys()) if (nome.startsWith('casca-') && nome !== CACHE) await caches.delete(nome)
      await self.clients.claim()
    })(),
  )
})

// Clique na notificação do lembrete (src/pwa.ts, notify): fecha, traz o app para a frente e pede que ele abra o
// endereço; sem janela aberta, abre uma.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url ?? '/#/hoje'
  event.waitUntil(
    (async () => {
      const [janela] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (!janela) return self.clients.openWindow(url)
      janela.postMessage({ abrir: url })
      return janela.focus()
    })(),
  )
})

// O aviso da manhã, com o app fechado (server/push.ts). A mesma tag do lembrete de src/pwa.ts: um substitui o outro.
self.addEventListener('push', (event) => {
  const { body = 'Veja o que há para hoje.', count = 0 } = event.data?.json() ?? {}
  event.waitUntil(
    Promise.all([
      self.registration.showNotification('Projetos', { body, tag: 'hoje', icon: '/icons/icon-192.png', data: { url: '/#/hoje' } }),
      count && self.navigator.setAppBadge?.(count)?.catch(() => {}),
    ]),
  )
})
