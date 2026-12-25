import { useSyncExternalStore } from 'react'

// O app instalado: registro do service worker (public/sw.js, que guarda só a casca), aviso de versão nova e
// notificação. Onde não há service worker (http por IP de casa, modo privado), tudo o mais continua funcionando.

/** Abre um endereço do próprio app; com '/#/hoje' é só troca de rota, sem recarregar. */
const goTo = (url: string) => {
  window.focus()
  location.assign(url)
}

/** Chame uma vez, só em produção (import.meta.env.PROD): em desenvolvimento a casca guardada esconderia as mudanças. */
export function registerSW() {
  if (!('serviceWorker' in navigator)) return
  // Clique numa notificação com o app aberto: o worker manda o endereço.
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (typeof e.data?.abrir === 'string') goTo(e.data.abrir)
  })
  // Depois de a página carregar: a instalação guarda os mesmos arquivos, e aí eles já estão no cache do navegador.
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Navegador recusou (certificado, armazenamento bloqueado): o app segue, só não abre sem conexão.
    })
  })
}

// O convite de instalação do Chrome, Edge e Samsung: só chega se dá para instalar e ainda não está instalado, e cada um
// só pode ser usado uma vez. O TypeScript não conhece o evento.
type InstallEvent = Event & { prompt: () => Promise<unknown> }
let invite: InstallEvent | null = null
const waiting = new Set<() => void>()
const setInvite = (e: InstallEvent | null) => {
  invite = e
  waiting.forEach((fn) => fn())
}
// No carregar do módulo, e não num efeito: o evento pode chegar antes do primeiro desenho.
globalThis.addEventListener?.('beforeinstallprompt', (e) => {
  e.preventDefault() // a oferta é o nosso botão, não a faixa do navegador
  setInvite(e as InstallEvent)
})
globalThis.addEventListener?.('appinstalled', () => setInvite(null))

/**
 * Como instalar o app daqui: 'prompt' = o navegador abre a pergunta dele (installApp); 'ios' = iPhone e iPad, onde só a
 * pessoa instala, pelo Compartilhar; null = já está instalado ou este navegador não instala. `navigator.standalone` é
 * da Apple, e é false fora do app instalado; sem toque é o Mac, onde o caminho é outro; e
 * sem https (rede de casa) o app instalado não abriria sem conexão.
 */
export const useInstall = (): 'prompt' | 'ios' | null =>
  useSyncExternalStore(
    (fn) => {
      waiting.add(fn)
      return () => waiting.delete(fn)
    },
    () => (invite ? 'prompt' : isSecureContext && (navigator as { standalone?: boolean }).standalone === false && navigator.maxTouchPoints > 0 ? 'ios' : null),
  )

/** Abre a pergunta do navegador. Recusada, o botão some até o navegador mandar outro convite. */
export function installApp() {
  void invite?.prompt()
  setInvite(null)
}

/**
 * O HTML que o servidor entrega agora já é de outra versão? Compara o script principal que ele cita com o que esta
 * página carregou (`current`, o src do script). Texto sem script principal (erro do servidor, portal de wifi) não conta.
 * ponytail: versão que só muda o CSS não é percebida (o nome do script fica igual); ela chega na próxima abertura.
 */
export function isNewVersion(html: string, current: string): boolean {
  const tag = html.match(/<script\b[^>]*>/g)?.find((t) => /\btype="module"/.test(t))
  const src = tag?.match(/\bsrc="([^"]+)"/)?.[1]
  return !!src && !!current && src !== current
}

const EVERY = 60_000

/**
 * Avisa uma vez só, chamando `onNew`, quando o servidor passa a entregar uma versão nova do app. Olha o HTML de "/"
 * no máximo a cada 60 s, só com a aba visível e com conexão, e também ao voltar o foco. Chame uma vez no app.
 */
export function watchVersion(onNew: () => void): void {
  const current = document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? ''
  let last = Date.now() // a página acabou de chegar: a primeira olhada é daqui a 60 s
  let found = false
  const check = async () => {
    // 1 s de folga: o relógio do setInterval pode disparar um instante antes de completar os 60 s.
    if (found || document.visibilityState !== 'visible' || !navigator.onLine || Date.now() - last < EVERY - 1000) return
    last = Date.now()
    try {
      const res = await fetch('/', { cache: 'no-store' })
      if (found || !res.ok || !isNewVersion(await res.text(), current)) return
      found = true
      clearInterval(timer)
      onNew()
    } catch {
      // Sem conexão de verdade: olha de novo na próxima vez.
    }
  }
  const timer = setInterval(check, EVERY)
  addEventListener('focus', check)
  document.addEventListener('visibilitychange', check)
}

/**
 * Mostra uma notificação do sistema com o título "Projetos"; o clique abre `url` no app (ex.: '#/hoje'). Usa o service
 * worker quando há um ativo (no Chrome do Android é o único jeito) e, sem ele, `new Notification`. A tag fixa faz a
 * de hoje substituir a de ontem. Devolve false quando não deu: sem permissão, sem suporte ou recusada pelo navegador.
 */
export async function notify(text: string, url: string): Promise<boolean> {
  if (!('Notification' in globalThis) || Notification.permission !== 'granted') return false
  // Endereço inteiro: no service worker, um '#/hoje' solto seria lido a partir de /sw.js.
  const options = { body: text, tag: 'hoje', data: { url: new URL(url, location.href).href } }
  try {
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined
    if (registration?.active) await registration.showNotification('Projetos', options)
    else new Notification('Projetos', options).onclick = () => goTo(url)
    return true
  } catch {
    return false
  }
}
