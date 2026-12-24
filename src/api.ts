import { useSyncExternalStore } from 'react'

export class ApiError extends Error {
  status: number
  data: unknown
  constructor(status: number, message: string, data: unknown) {
    super(message)
    this.status = status
    this.data = data
  }
}

/** Situação da conexão, para a interface mostrar "Salvando…", "Sem conexão" e a tela de senha. */
export type NetState = { pending: number; offline: boolean; locked: boolean }
let net: NetState = { pending: 0, offline: false, locked: false }
const listeners = new Set<() => void>()
function setNet(patch: Partial<NetState>) {
  net = { ...net, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const useNet = () => useSyncExternalStore(subscribe, () => net)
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
    headers: { ...(payload !== undefined && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
    body: payload,
    // Deixa a gravação terminar mesmo se a aba fechar (o navegador limita a 64 KB).
    keepalive: payload !== undefined && payload.length < 20_000,
  })
  const data = await res.json().catch((err) => {
    if (res.ok) throw err // resposta cortada no caminho: conta como queda de rede, e send() tenta de novo
    return null
  })
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'O servidor não respondeu como esperado.', data?.data)
  return data
}

/**
 * Insiste enquanto o problema for passageiro: sem rede ou servidor reiniciando (tenta de novo) e sessão vencida
 * (espera a senha). Assim nada do que foi digitado se perde. Só erros de verdade chegam a quem chamou.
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
      if (err instanceof ApiError && ![502, 503, 504].includes(err.status)) {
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
export type Saved = { method: Method; path: string; body?: Record<string, unknown> }

// Cada gravação fica guardada no aparelho até o servidor responder: se a aba for descartada ou o navegador fechar
// sem conexão, ela é enviada na próxima vez que o app abrir. A chave do item é também a que o servidor reconhece.
const PREFIX = 'gravacao:'
let count = 0
const newKey = () => `${Date.now()}-${String(count++).padStart(6, '0')}-${Math.random().toString(36).slice(2)}`
function keep(key: string, item: Saved) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(item))
  } catch {
    // Sem espaço (doc enorme) ou armazenamento bloqueado: vale só enquanto a aba estiver aberta.
  }
}
const drop = (key: string) => {
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    // idem
  }
}

let tail: Promise<unknown> = Promise.resolve()

/** Fila única de gravações: uma por vez e na ordem em que você fez. `body` é avaliado de novo na hora do envio. */
export function write<T>(method: Method, path: string, body?: () => Record<string, unknown>, key = newKey()): Promise<T> {
  keep(key, { method, path, body: body?.() })
  setNet({ pending: net.pending + 1 })
  const run = tail
    .then(() => {
      const now = body?.()
      if (now) keep(key, { method, path, body: now })
      return send<T>(method, path, now, key)
    })
    .finally(() => {
      drop(key)
      setNet({ pending: net.pending - 1 })
    })
  tail = run.catch(() => {})
  return run
}

/** Reenvia o que ficou guardado da última vez. Chame uma vez, antes de qualquer leitura. */
export function resumeWrites(onRefused: (item: Saved, err: unknown) => void) {
  let keys: string[] = []
  try {
    keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).sort()
  } catch {
    // Armazenamento bloqueado: não há nada guardado.
  }
  // Várias gravações seguidas do mesmo doc foram guardadas com a mesma versão de partida: cada uma segue a anterior.
  const revs = new Map<string, { from: unknown; to: unknown }>()
  for (const k of keys) {
    let item: Saved
    try {
      item = JSON.parse(localStorage.getItem(k)!)
    } catch {
      localStorage.removeItem(k)
      continue
    }
    const { method, path, body } = item
    const isDoc = method === 'PATCH' && path.startsWith('docs/')
    const now = () => {
      const last = isDoc ? revs.get(path) : undefined
      return last && last.from === body?.rev ? { ...body, rev: last.to } : body!
    }
    write<{ rev?: number } | null>(method, path, body && now, k.slice(PREFIX.length)).then(
      (result) => isDoc && revs.set(path, { from: body?.rev, to: result?.rev }),
      (err) => onRefused(item, err),
    )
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
