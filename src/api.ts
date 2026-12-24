import { useSyncExternalStore } from 'react'
import type { Restored } from '../shared/types.ts'
import { today } from './dates.ts'

export class ApiError extends Error {
  status: number
  data: unknown
  /** A gravação da fila que foi recusada: o aviso pode dizer de que item era e devolver o texto que ela levava. */
  saved?: Saved
  /** A recusa chegou bem depois de a gravação ser feita (sem conexão, sessão vencida): a pessoa já está em outra coisa. */
  late?: boolean
  constructor(status: number, message: string, data: unknown) {
    super(message)
    this.status = status
    this.data = data
  }
}

/**
 * Situação da conexão, para a interface mostrar "Salvando…", "Sem conexão" e a tela de senha.
 * `full`: o aparelho não conseguiu guardar uma gravação que ainda está na fila; ela se perde se a aba fechar agora.
 */
export type NetState = { pending: number; offline: boolean; locked: boolean; full: boolean }
let net: NetState = { pending: 0, offline: false, locked: false, full: false }
const listeners = new Set<() => void>()
function setNet(patch: Partial<NetState>) {
  net = { ...net, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const getNet = () => net
export const useNet = () => useSyncExternalStore(subscribe, getNet)
export const pendingWrites = () => net.pending

/** Resolve quando a condição valer. */
function until(cond: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (cond()) return resolve()
    const off = subscribe(() => {
      if (cond()) {
        off()
        resolve()
      }
    })
  })
}
export const writesIdle = () => until(() => net.pending === 0)

async function once(method: string, path: string, body?: unknown, key?: string): Promise<unknown> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  const res = await fetch(`/api/${path}`, {
    method,
    // X-Today: o "hoje" deste aparelho, lido a cada envio (a gravação retomada da fila leva o dia em que sai, não o
    // em que foi feita). O servidor conta com ele para a agenda e para a próxima data de uma tarefa que repete.
    headers: { 'X-Today': today(), ...(payload !== undefined && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
    body: payload,
    // Deixa a gravação terminar mesmo se a aba fechar (o navegador limita a 64 KB).
    keepalive: payload !== undefined && payload.length < 20_000,
    // Rede que aceita o pedido e nunca responde: desiste, e send() tenta de novo. Texto grande ganha mais prazo.
    // ponytail: o prazo cobre o pedido inteiro, e a leitura não ganha prazo pelo tamanho; se baixar um espaço ou
    // um doc grande em rede lenta passar de 30 s, trocar por prazo até o primeiro byte.
    signal: AbortSignal.timeout(30_000 + Math.round((payload?.length ?? 0) / 5)),
  })
  const data = await res.json().catch((err) => {
    if (res.ok) throw err // resposta cortada no caminho: conta como queda de rede, e send() tenta de novo
    return null
  })
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'O servidor não respondeu como esperado.', data?.data)
  return data
}

// Respostas de servidor reiniciando ou sobrecarregado, e do proxy que fica na frente dele (520 a 524).
const TRANSIENT = [408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524]

/**
 * Insiste enquanto o problema for passageiro: sem rede, prazo estourado ou servidor reiniciando (tenta de novo) e
 * sessão vencida (espera a senha). Assim nada do que foi digitado se perde. Só erros de verdade chegam a quem chamou.
 */
async function send<T>(method: string, path: string, body?: unknown, key?: string): Promise<T> {
  for (let wait = 1000; ; wait = Math.min(wait * 2, 15_000)) {
    try {
      const data = await once(method, path, body, key)
      if (net.offline) setNet({ offline: false })
      return data as T
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setNet({ locked: true, offline: false })
        await until(() => !net.locked)
        wait = 500
        continue
      }
      if (err instanceof ApiError && !TRANSIENT.includes(err.status)) {
        if (net.offline) setNet({ offline: false })
        throw err
      }
      setNet({ offline: true })
      await Promise.race([
        new Promise((r) => setTimeout(r, wait)),
        new Promise((r) => addEventListener('online', r, { once: true })),
      ])
    }
  }
}

export const read = <T>(path: string) => send<T>('GET', path)

type Method = 'POST' | 'PATCH' | 'DELETE'
type Body = Record<string, unknown>
export type Saved = { method: Method; path: string; body?: Body }
/** `saved` é o que está guardado no aparelho. `body` só existe em gravação feita nesta aba; a retomada não tem. */
type Queued = { key: string; saved: Saved; body?: () => Body; started?: boolean; run?: Promise<unknown> }

// Cada gravação fica guardada no aparelho até o servidor responder: se a aba for descartada ou o navegador fechar
// sem conexão, ela é enviada na próxima vez que o app abrir. A chave do item é também a que o servidor reconhece.
const PREFIX = 'gravacao:'
let count = 0
const newKey = () => `${Date.now()}-${String(count++).padStart(6, '0')}-${Math.random().toString(36).slice(2)}`
function keep({ key, saved }: Queued) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(saved))
  } catch {
    // Sem espaço (doc enorme) ou armazenamento bloqueado: vale só enquanto a aba estiver aberta.
    if (!net.full) setNet({ full: true })
  }
}
const drop = (key: string) => {
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    // idem
  }
}

const isDocPatch = ({ method, path }: Saved) => method === 'PATCH' && path.startsWith('docs/')

// O começo do caminho da gravação → de que item ela era: sem o título ("em uma tarefa") e com ele ("na tarefa").
const WHERE: Record<string, [string, string]> = {
  spaces: ['em um espaço', 'no espaço'],
  statuses: ['em uma coluna', 'na coluna'],
  tasks: ['em uma tarefa', 'na tarefa'],
  docs: ['em um doc', 'no doc'],
  bookmarks: ['em um bookmark', 'no bookmark'],
  trash: ['na lixeira', 'na lixeira'],
}
/** O aviso de uma gravação recusada fora de hora: diz de que item era (com o título, se ela o levava) e o motivo. */
export function refusedText({ path, body }: Saved, reason: string): string {
  const [any, named] = WHERE[path.split('/')[0]!] ?? ['em um item', 'no item']
  const given = [body?.title, body?.name].find((t) => typeof t === 'string' && t.trim()) as string | undefined
  const title = given?.trim()
  const where = !title || any === named ? any : `${named} "${title.length > 60 ? `${title.slice(0, 60)}…` : title}"`
  return `A alteração ${where} não foi salva. ${reason}`.trim()
}

/** A gravação em envio e as que esperam, na ordem. */
const queue: Queued[] = []
let tail: Promise<unknown> = Promise.resolve()

function enqueue<T>(item: Queued): Promise<T> {
  const { method, path } = item.saved
  const since = Date.now()
  queue.push(item)
  setNet({ pending: net.pending + 1 })
  const run = tail
    .then(() => {
      item.started = true
      if (item.body) {
        item.saved = { method, path, body: item.body() }
        keep(item)
      }
      return send<T>(method, path, item.saved.body, item.key)
    })
    .then((result) => {
      // As gravações do mesmo doc que esperam na fila partem agora desta versão. Guardadas com a anterior, virariam
      // conflito (e uma cópia "minha versão") se a aba fechasse antes de chegar a vez delas.
      const rev = (result as { rev?: unknown } | null)?.rev
      if (isDocPatch(item.saved) && rev !== undefined) {
        for (const next of queue) {
          if (next === item || next.saved.path !== path || !isDocPatch(next.saved)) continue
          next.saved = { ...next.saved, body: { ...next.saved.body, rev } }
          keep(next)
        }
      }
      return result
    })
    .catch((err) => {
      if (err instanceof ApiError) Object.assign(err, { saved: item.saved, late: Date.now() - since > 5000 })
      throw err
    })
    .finally(() => {
      queue.shift() // uma por vez: a que termina é sempre a primeira
      drop(item.key)
      const pending = net.pending - 1
      setNet({ pending, full: net.full && pending > 0 })
    })
  tail = run.catch(() => {})
  item.run = run
  return run
}

let askedToPersist = false

/**
 * Fila única de gravações: uma por vez e na ordem em que você fez. `body` é avaliado de novo na hora do envio.
 * Salvar um doc que já tem uma gravação esperando a vez entra nela (e devolve a mesma promessa): digitar sem conexão
 * guarda o texto uma vez só, não uma cópia a cada pausa.
 */
export function write<T>(method: Method, path: string, body?: () => Body): Promise<T> {
  const last = queue.at(-1)
  if (body && last?.body && !last.started && method === 'PATCH' && isDocPatch(last.saved) && last.saved.path === path) {
    // Título e texto são gravações separadas: a nova se soma à que espera. A versão de partida continua a da mais
    // antiga; na hora do envio vale a que `body` der.
    last.saved = { method, path, body: { ...last.saved.body, ...body(), rev: last.saved.body?.rev } }
    last.body = () => ({ ...last.saved.body, ...body() })
    // Chave nova: se outra aba já retomou e enviou a cópia antiga, o servidor não pode tomar este texto por repetição
    // (devolveria a resposta guardada sem gravar). Com chave nova, vira o conflito de sempre, à vista.
    drop(last.key)
    last.key = newKey()
    keep(last)
    return last.run as Promise<T>
  }
  if (!askedToPersist) {
    askedToPersist = true
    // Pede ao navegador para não apagar o que está guardado quando o aparelho ficar sem espaço.
    void navigator.storage?.persist?.().catch(() => {})
  }
  const item: Queued = { key: newKey(), saved: { method, path, body: body?.() }, body }
  keep(item)
  return enqueue<T>(item)
}

/** O que o DELETE de espaço, coluna, tarefa, doc e bookmark devolve: a entrada da lixeira onde o item ficou. */
export type Trashed = { trash_id: number }
export const restoreTrash = (trashId: number) => write<Restored>('POST', `trash/${trashId}/restore`, () => ({}))
/**
 * O "Desfazer" de uma exclusão que já está na fila. Espera a exclusão responder, porque é dela que vem o trash_id, e só
 * então manda restaurar: apertado sem conexão, as duas saem em ordem quando ela voltar. undefined = a exclusão foi
 * recusada, e não há o que restaurar.
 * ponytail: enquanto a exclusão não responde, o pedido de desfazer só existe nesta aba. Se ela fechar antes, o item
 * fica na Lixeira (de onde dá para restaurar). Para sobreviver, a fila guardada teria de saber encadear gravações.
 */
export async function undoDelete(deleted: Promise<Trashed | undefined>): Promise<Restored | undefined> {
  const trashed = await deleted
  return trashed && restoreTrash(trashed.trash_id)
}

/** Reenvia o que ficou guardado da última vez. Chame uma vez, antes de qualquer leitura. */
export function resumeWrites(onRefused: (item: Saved, err: unknown) => void) {
  let keys: string[] = []
  try {
    keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).sort()
  } catch {
    // Armazenamento bloqueado: não há nada guardado.
  }
  for (const k of keys) {
    let saved: Saved | null = null
    try {
      saved = JSON.parse(localStorage.getItem(k)!)
    } catch {
      localStorage.removeItem(k)
    }
    if (!saved) continue // ilegível, ou outra aba enviou e apagou enquanto esta lia
    const item: Queued = { key: k.slice(PREFIX.length), saved }
    enqueue(item).catch((err) => onRefused(item.saved, err))
  }
}

export async function login(password: string): Promise<string | null> {
  try {
    await once('POST', 'login', { password })
    setNet({ locked: false })
    return null
  } catch (err) {
    return err instanceof ApiError ? err.message : 'Sem conexão com o servidor.'
  }
}

export async function logout() {
  await writesIdle()
  await once('POST', 'logout', {}).catch(() => {})
  location.assign('/')
}

/** Vários campos gravam ao perder o foco; se a tela mudar com o cursor neles, o navegador não avisa. */
export function leaveField() {
  const el = document.activeElement
  if (el instanceof HTMLElement && el.matches('input, textarea')) el.blur()
}

addEventListener('beforeunload', (e) => {
  leaveField()
  if (net.pending > 0) e.preventDefault()
})
