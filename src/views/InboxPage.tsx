import { Inbox as InboxIcon, Lightbulb, Send, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { InboxItem, Space } from '../../shared/types.ts'
import { formatDue } from '../dates.ts'
import type { Inbox } from '../store.ts'
import { EmptyState, IconButton } from '../ui.tsx'
import { Capture } from './Capture.tsx'

/** A tela #/entrada: as ideias guardadas sem espaço, da mais nova para a mais antiga. "Organizar" manda cada uma para o lugar dela. */
export function InboxPage({ inbox, items, spaces, spaceId, onCapture }: {
  inbox: Inbox; items: InboxItem[]; spaces: Space[]; spaceId?: number; onCapture: () => void
}) {
  const [open, setOpen] = useState<InboxItem | null>(null)
  const root = useRef<HTMLDivElement>(null)
  /** A linha vai sumir: o foco passa para o mesmo botão da vizinha (ou para a tela). */
  function focusNeighbour(item: InboxItem, button: string) {
    const buttons = [...root.current!.querySelectorAll<HTMLElement>(button)]
    const i = buttons.findIndex((b) => b.closest(`[data-row="${item.id}"]`))
    const next = buttons[i + 1] ?? buttons[i - 1] ?? root.current
    setTimeout(() => next?.focus())
  }
  function remove(item: InboxItem) {
    focusNeighbour(item, '.inbox-remove')
    void inbox.remove(item.id)
  }
  return (
    <div ref={root} className="trash" tabIndex={-1}>
      <header className="trash-head">
        <p className="muted">Anote na hora, organize depois.</p>
        <button type="button" className="btn btn-primary" onClick={onCapture}><Lightbulb size={16} /> Anotar</button>
      </header>
      {items.length === 0 && (
        <EmptyState icon={<InboxIcon size={24} />} title="A caixa de entrada está vazia">
          <p>O que você anotar sem escolher um espaço aparece aqui.</p>
        </EmptyState>
      )}
      <ul className="trash-list">
        {items.map((item) => {
          const title = item.text.split('\n')[0]!
          return (
            <li key={item.id} data-row={item.id} className="trash-row">
              <div className="trash-main">
                <span className="inbox-text">{item.text}</span>
                <span className="trash-meta">{item.id < 0 ? 'aguardando envio' : formatDue(new Date(item.created_at).toLocaleDateString('sv'))}</span>
              </div>
              {item.id > 0 && (
                <div className="trash-actions">
                  <button type="button" className="btn inbox-send" aria-label={`Organizar: ${title}`} onClick={() => setOpen(item)}><Send size={16} /> Organizar</button>
                  <IconButton className="inbox-remove" label={`Excluir: ${title}`} onClick={() => remove(item)}><X size={16} /></IconButton>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {open && <Capture inbox={inbox} spaces={spaces} spaceId={spaceId} item={open} onLeave={() => focusNeighbour(open, '.inbox-send')} onClose={() => setOpen(null)} />}
    </div>
  )
}
