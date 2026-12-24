import { useSyncExternalStore } from 'react'
import { leaveField } from './api.ts'

export const TABS = ['quadro', 'gantt', 'docs', 'bookmarks'] as const
export type Tab = (typeof TABS)[number]

/** #/e/<espaço>/<aba>/<item>: o item é a tarefa (quadro, gantt) ou o doc (docs) aberto. */
export type Route = { spaceId: number | null; tab: Tab; itemId: number | null }

const num = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : null)

export function parse(hash: string): Route {
  const [, e, space, tab, item] = hash.replace(/^#/, '').split('/')
  return {
    spaceId: e === 'e' ? num(space) : null,
    tab: TABS.find((t) => t === tab) ?? 'quadro',
    itemId: num(item),
  }
}

export function href({ spaceId, tab, itemId }: Partial<Route>): string {
  if (!spaceId) return '#/'
  // Id negativo é de tarefa ainda não gravada (LocalTask em store.ts): não tem endereço, e por isso não abre.
  return `#/e/${spaceId}/${tab ?? 'quadro'}${itemId && itemId > 0 ? `/${itemId}` : ''}`
}

export function go(route: Partial<Route>, opts: { replace?: boolean } = {}) {
  const url = href(route)
  if (url === location.hash) return
  if (opts.replace) history.replaceState(null, '', url)
  else history.pushState({ opened: true }, '', url)
  dispatchEvent(new HashChangeEvent('hashchange'))
}

/** Fecha o item aberto. Se foi aberto por go(), sai também do histórico, para o Voltar não passar por ele de novo. */
export function closeItem({ spaceId, tab }: Route) {
  const opened = history.state?.opened
  go({ spaceId, tab }, { replace: true })
  if (opened) history.back()
}

// Registrado antes do React: o campo em edição grava enquanto a tela dele ainda existe.
addEventListener('hashchange', leaveField)

const subscribe = (cb: () => void) => {
  addEventListener('hashchange', cb)
  return () => removeEventListener('hashchange', cb)
}

export function useRoute(): Route {
  return parse(useSyncExternalStore(subscribe, () => location.hash))
}
