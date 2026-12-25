import { direct } from './api.ts'
import { recall, remember } from './ui.tsx'

// O aviso da manhã, que chega com o app fechado: a parte deste aparelho (a do servidor é server/push.ts).
// A hora escolhida fica no aparelho: "Sair" desliga a entrega, e ao entrar de novo ela é religada sozinha.
const HOUR = 'aviso-hora'
export const pushHour = (): number | null => (recall(HOUR) ? Number(recall(HOUR)) : null)

const registration = async () => ('serviceWorker' in navigator && 'PushManager' in globalThis ? navigator.serviceWorker.getRegistration() : undefined)
/** Este navegador recebe avisos com o app fechado? Só com o app publicado (https) e o service worker instalado. */
export const canPush = async () => Boolean((await registration())?.active)

const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

/** Um pedido por vez, na ordem dos cliques: vale a última hora escolhida. */
let last: Promise<unknown> = Promise.resolve()
const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
  const run = last.then(work)
  last = run.catch(() => {})
  return run
}

/** Liga o aviso às `hour` horas (ou só muda a hora). A permissão do navegador já tem de estar dada. */
export const pushOn = (hour: number) => inOrder(() => subscribe(hour))
async function subscribe(hour: number) {
  const { pushManager } = (await registration())!
  const { key } = await direct<{ key: string }>('GET', 'push')
  let sub = await pushManager.getSubscription()
  // Inscrição feita com outro servidor (banco novo): não serve para este.
  if (sub && base64url(sub.options.applicationServerKey!) !== key) {
    await sub.unsubscribe()
    sub = null
  }
  sub ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  await direct('POST', 'push', { ...sub.toJSON(), hour, tz: Intl.DateTimeFormat().resolvedOptions().timeZone })
  remember(HOUR, String(hour))
}
const current = async () => (await registration())?.pushManager.getSubscription()

/** Para de receber neste aparelho, sem esquecer a hora: é o que "Sair" faz. O servidor descobre sozinho no próximo envio. */
export const pushPause = async () => void (await (await current())?.unsubscribe())
/** Desligar vale mesmo sem conexão: cancelado no navegador, o servidor descobre no próximo envio. */
export const pushOff = () => inOrder(async () => {
  const sub = await current()
  await sub?.unsubscribe()
  remember(HOUR, '')
  if (sub) await direct('POST', 'push/off', { endpoint: sub.endpoint }).catch(() => {})
})
export const pushTest = async () => direct('POST', 'push/test', { endpoint: (await current())?.endpoint })

/** Ao abrir o app e ao entrar de novo: confirma no servidor o aviso que está ligado aqui (o navegador e "Sair dos outros aparelhos" podem tê-lo derrubado). */
export const pushResume = () => inOrder(async () => {
  const hour = pushHour()
  if (hour !== null && globalThis.Notification?.permission === 'granted' && (await canPush())) await subscribe(hour)
}).catch(() => {})

/** O número no ícone do app instalado. No Android o ícone só ganha um ponto, e quem o põe é a notificação. */
export function setBadge(count: number) {
  const nav = navigator as { setAppBadge?: (n: number) => Promise<void> }
  void nav.setAppBadge?.(count).catch(() => {})
}
