import { useSyncExternalStore } from 'react'
import type { TrashKind } from '../shared/types.ts'
import { leaveField } from './api.ts'

export const TABS = ['quadro', 'gantt', 'docs', 'bookmarks'] as const
export type Tab = (typeof TABS)[number]

/** As telas que não são de um espaço: #/hoje, #/entrada, #/lixeira… */
export const PAGES = ['hoje', 'entrada', 'lixeira', 'backups', 'ajustes'] as const
export type Page = (typeof PAGES)[number]

/** #/e/<espaço>/<aba>/<item>: o item é a tarefa (quadro, gantt) ou o doc (docs) aberto. Ou #/<página>, sem espaço. */
export type Route = { page: Page | null; spaceId: number | null; tab: Tab; itemId: number | null }

const num = (s: string | undefined) => (s && /^\d+$/.test(s) ? Number(s) : null)

export function parse(hash: string): Route {
  const [, e, space, tab, item] = hash.replace(/^#/, '').split('/')
  return {
    page: PAGES.find((p) => p === e) ?? null,
    spaceId: e === 'e' ? num(space) : null,
    tab: TABS.find((t) => t === tab) ?? 'quadro',
    itemId: num(item),
  }
}

/**
 * Com o que o app foi aberto de fora (public/manifest.webmanifest): um atalho do ícone (/?acao=tarefa) ou o
 * "Compartilhar" do celular (/compartilhar?title=…&text=…&url=…), que aqui vira um texto só, sem repetir partes.
 */
export type Launch = { action?: 'tarefa' | 'buscar'; shared?: string }
export function readLaunch({ pathname, searchParams }: URL): Launch | null {
  if (pathname === '/compartilhar') {
    const parts = ['title', 'text', 'url'].map((k) => searchParams.get(k)?.trim() ?? '')
    const shared = parts.filter((p, i) => p && !parts.some((q, j) => i !== j && q.includes(p) && (q !== p || j < i))).join('\n').slice(0, 10_000)
    return shared ? { shared } : {}
  }
  const action = searchParams.get('acao')
  return action === 'tarefa' || action === 'buscar' ? { action } : null
}

export function href({ page, spaceId, tab, itemId }: Partial<Route>): string {
  if (page) return `#/${page}`
  if (!spaceId) return '#/'
  // Id negativo é de tarefa ainda não gravada (LocalTask em store.ts): não tem endereço, e por isso não abre.
  return `#/e/${spaceId}/${tab ?? 'quadro'}${itemId && itemId > 0 ? `/${itemId}` : ''}`
}

export function go(route: Partial<Route>, opts: { replace?: boolean } = {}) {
  const url = href(route)
  if (url === location.hash) return
  if (opts.replace) history.replaceState(null, '', url)
  // `from`: de onde se veio, para closeItem saber se a entrada anterior do histórico é a lista do item.
  else history.pushState({ opened: true, from: location.hash }, '', url)
  dispatchEvent(new HashChangeEvent('hashchange'))
}

/** Onde abre um resultado da busca ou um item que voltou da lixeira. Bookmark, coluna e espaço não têm endereço próprio. */
export const itemRoute = (kind: TrashKind, spaceId: number, id: number): Partial<Route> =>
  kind === 'task' ? { spaceId, tab: 'quadro', itemId: id }
  : kind === 'doc' ? { spaceId, tab: 'docs', itemId: id }
  : kind === 'bookmark' ? { spaceId, tab: 'bookmarks' }
  : { spaceId }

/**
 * Fecha o item aberto e fica na lista dele. Se foi aberto por go() a partir dessa lista, sai também do histórico, para o
 * Voltar não passar por ele de novo. Aberto de outra tela (busca, "Abrir" da Lixeira), a entrada anterior é essa outra
 * tela: o item só dá lugar à lista, e é o Voltar que leva para lá.
 */
export function closeItem({ spaceId, tab }: Route) {
  const fromList = history.state?.opened && history.state.from === href({ spaceId, tab })
  go({ spaceId, tab }, { replace: true })
  if (fromList) history.back()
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
