import { useState, type FormEvent } from 'react'
import type { InboxItem, Space } from '../../shared/types.ts'
import type { Inbox, SendTo } from '../store.ts'
import { Dialog, Field } from '../ui.tsx'

const KINDS = [['inbox', 'Entrada'], ['task', 'Tarefa'], ['bookmark', 'Bookmark'], ['doc', 'Doc']] as const
export const hasLink = (text: string) => /https?:\/\/\S/i.test(text)

/**
 * Guardar um texto: na caixa de entrada, sem escolher mais nada, ou já como tarefa, bookmark ou doc de um espaço.
 * Serve ao "Anotar", ao que chega pelo "Compartilhar" do celular (`shared`) e ao "Organizar" de um item da caixa (`item`; `onLeave`:
 * ele vai sair de lá).
 */
export function Capture({ inbox, spaces, spaceId: first, shared = '', item, onLeave, onClose }: {
  inbox: Inbox; spaces: Space[]; spaceId?: number; shared?: string; item?: InboxItem; onLeave?: () => void; onClose: () => void
}) {
  const [text, setText] = useState(item?.text ?? shared)
  const [kind, setKind] = useState<'inbox' | SendTo['kind']>(() => (!spaces.length || !(item || shared) ? 'inbox' : hasLink(item?.text ?? shared) ? 'bookmark' : 'task'))
  const [spaceId, setSpaceId] = useState(first ?? spaces[0]?.id)
  const ready = text.trim() && (kind !== 'bookmark' || hasLink(text))
  function submit(e?: FormEvent) {
    e?.preventDefault()
    if (!ready) return
    onClose()
    if (kind !== 'inbox') onLeave?.()
    void inbox.save(text.trim(), kind === 'inbox' ? undefined : { kind, space_id: spaceId! }, item)
  }
  return (
    <Dialog title={item ? 'Organizar' : shared ? 'Guardar no Projetos' : 'Anotar'} onClose={onClose}>
      <form className="dialog-body" style={{ padding: 0 }} onSubmit={submit}>
        <Field label="Texto" hint={kind === 'bookmark' && text.trim() && !hasLink(text) ? 'Para virar bookmark, o texto precisa de um link.' : undefined}>
          <textarea
            className="input" rows={4} value={text} maxLength={10_000} data-autofocus={!item && !shared ? '' : undefined} placeholder="A ideia, do jeito que veio"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // No teclado do celular o Enter é a única quebra de linha.
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || (matchMedia('(pointer: coarse)').matches && !e.ctrlKey)) return
              e.preventDefault()
              submit()
            }}
          />
        </Field>
        {spaces.length > 0 && (
          <div className="capture-where" role="group" aria-label="Guardar como">
            <div className="segments">
              {KINDS.map(([value, label]) => (
                <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)}>{label}</button>
              ))}
            </div>
            {kind !== 'inbox' && (
              <Field label="Espaço">
                <select className="input" value={spaceId} onChange={(e) => setSpaceId(Number(e.target.value))}>
                  {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
            )}
          </div>
        )}
        <p className="field-hint keys-hint">Enter guarda. Shift + Enter quebra a linha.</p>
        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={!ready} data-autofocus={item || shared ? '' : undefined}>Guardar</button>
        </footer>
      </form>
    </Dialog>
  )
}
