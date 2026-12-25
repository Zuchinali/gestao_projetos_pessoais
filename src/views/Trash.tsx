import { RotateCcw, Trash2 } from 'lucide-react'
import { useRef } from 'react'
import type { TrashItem, TrashKind } from '../../shared/types.ts'
import { formatDue, toDay, today } from '../dates.ts'
import { go, itemRoute } from '../router.ts'
import type { useTrash } from '../store.ts'
import { confirmDialog, EmptyState, toast } from '../ui.tsx'

/** O que a tela recebe do App: a lixeira já carregada. */
export type TrashStore = Omit<ReturnType<typeof useTrash>, 'items'> & { items: TrashItem[] }

const KIND: Record<TrashKind, [word: string, restored: string]> = {
  space: ['espaço', 'Espaço restaurado'],
  status: ['coluna', 'Coluna restaurada'],
  task: ['tarefa', 'Tarefa restaurada'],
  doc: ['doc', 'Doc restaurado'],
  bookmark: ['bookmark', 'Bookmark restaurado'],
}
const count = (n: number, one: string) => (n ? [`${n} ${one}${n === 1 ? '' : 's'}`] : [])
/** O que foi junto com o espaço: "12 tarefas, 3 docs". */
const inside = (c: NonNullable<TrashItem['counts']>) => [...count(c.tasks, 'tarefa'), ...count(c.docs, 'doc'), ...count(c.bookmarks, 'bookmark')]
/** O dia, no fuso do aparelho (o sueco escreve AAAA-MM-DD). */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('sv')
function ago(day: string) {
  const n = toDay(today()) - toDay(day)
  return n <= 0 ? 'hoje' : n === 1 ? 'há 1 dia' : `há ${n} dias`
}
/** O servidor apaga de vez o que passou de 30 dias. */
function left(day: string) {
  const n = 30 - (toDay(today()) - toDay(day))
  return n <= 0 ? 'some hoje' : n === 1 ? 'some amanhã' : `some em ${n} dias`
}
const titleOf = (item: TrashItem) => item.title.trim() || 'Sem título'

/** A tela #/lixeira: o que foi excluído nos últimos 30 dias, por dia, com "Restaurar" e "Excluir de vez". */
export function Trash({ trash, onSpaceRestored }: { trash: TrashStore; onSpaceRestored: () => Promise<void> }) {
  const { items } = trash
  const root = useRef<HTMLDivElement>(null)
  const rowButton = (id: number) => root.current?.querySelector<HTMLElement>(`[data-row="${id}"] button`)

  /** A linha vai sumir: o foco passa para a vizinha (ou para a tela), em vez de cair no começo da página. */
  function leave(id: number) {
    const rows = [...root.current!.querySelectorAll<HTMLElement>('[data-row]')]
    const i = rows.findIndex((r) => r.dataset.row === String(id))
    const next = (rows[i + 1] ?? rows[i - 1])?.querySelector('button') ?? root.current
    // No setTimeout: só dá para focar depois de a confirmação fechar e a linha sair da tela.
    setTimeout(() => next?.focus())
  }

  async function restore(item: TrashItem) {
    leave(item.id)
    const back = await trash.restore(item.id)
    if (!back) return // recusado: o aviso traz o motivo do servidor, e a linha volta
    if (back.kind === 'space') {
      // O espaço volta para a barra lateral, e os itens dele que estão aqui passam a ter para onde voltar.
      await onSpaceRestored()
      void trash.reload()
    }
    toast(KIND[back.kind][1], 'info', { action: { label: 'Abrir', run: () => go(itemRoute(back.kind, back.space_id, back.id)) } })
  }

  async function purge(item: TrashItem) {
    const ok = await confirmDialog({
      title: `Excluir "${titleOf(item)}" de vez?`,
      message: item.counts && inside(item.counts).length
        ? 'Sai da lixeira e não dá mais para restaurar. Vão junto:'
        : 'Sai da lixeira e não dá mais para restaurar.',
      details: item.counts && inside(item.counts),
      action: 'Excluir de vez',
    })
    if (!ok) return
    leave(item.id)
    void trash.purge(item.id)
  }

  async function empty() {
    const n = items.length
    const ok = await confirmDialog({
      title: 'Esvaziar a lixeira?',
      message: `${n === 1 ? '1 item será apagado' : `${n} itens serão apagados`} para sempre. Não dá para desfazer.`,
      action: 'Esvaziar lixeira',
    })
    if (!ok) return
    setTimeout(() => root.current?.focus())
    void trash.empty()
  }

  return (
    <div ref={root} className="trash" tabIndex={-1}>
      <header className="trash-head">
        <p className="muted">Os itens ficam aqui por 30 dias.</p>
        {items.length > 0 && (
          <button type="button" className="btn btn-danger" onClick={empty}><Trash2 size={16} /> Esvaziar lixeira</button>
        )}
      </header>
      {items.length === 0 && (
        <EmptyState icon={<Trash2 size={24} />} title="A lixeira está vazia">
          <p>O que você excluir aparece aqui, e dá para restaurar.</p>
        </EmptyState>
      )}
      {/* Vêm do mais recente ao mais antigo: os dias saem nessa ordem. */}
      {[...Map.groupBy(items, (i) => dayOf(i.deleted_at))].map(([day, group]) => (
        <section key={day}>
          <h2 className="prompt">{formatDue(day)}</h2>
          <ul className="trash-list">
            {group.map((item) => {
              const title = titleOf(item)
              // O espaço do item também foi excluído. Se ainda está aqui, é ele que volta primeiro.
              const orphan = item.kind !== 'space' && item.space === null
              const parent = orphan ? items.find((x) => x.kind === 'space' && x.space_id === item.space_id) : undefined
              const where = item.counts ? (inside(item.counts).join(', ') || 'vazio') : (item.space ?? 'espaço excluído')
              return (
                <li key={item.id} data-row={item.id} className="trash-row">
                  <div className="trash-main">
                    <span className="trash-title">{title}</span>
                    <span className="trash-meta">{KIND[item.kind][0]} · {where} · {ago(day)} · {left(day)}</span>
                  </div>
                  <div className="trash-actions">
                    {parent ? (
                      <button type="button" className="btn" onClick={() => rowButton(parent.id)?.focus()}>Restaurar o espaço primeiro</button>
                    ) : (
                      <button type="button" className="btn" aria-label={`Restaurar: ${title}`} onClick={() => void restore(item)}>
                        <RotateCcw size={16} /> Restaurar
                      </button>
                    )}
                    <button type="button" className="btn btn-ghost" aria-label={`Excluir de vez: ${title}`} onClick={() => void purge(item)}>
                      Excluir de vez
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
