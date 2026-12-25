import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { Space, SpaceData, Status } from '../../shared/types.ts'
import { read } from '../api.ts'
import { addDays, today } from '../dates.ts'
import { createTaskIn, type SpaceStore } from '../store.ts'
import { Dialog, Field, toast } from '../ui.tsx'

/**
 * A janela curta de "Nova tarefa" (botão do topo e tecla N). Enter cria e ela continua aberta, com o título limpo,
 * para a próxima; Esc fecha. `store` é a do espaço aberto: nele o cartão aparece na hora.
 */
export function NewTask({ store, spaces, onClose }: { store: SpaceStore; spaces: Space[]; onClose: () => void }) {
  const [title, setTitle] = useState('')
  const [spaceId, setSpaceId] = useState(store.spaceId)
  /** As colunas de outro espaço, lidas quando ele é escolhido. As do espaço aberto já estão na store. */
  const [other, setOther] = useState<{ spaceId: number; statuses: Status[] } | null>(null)
  /** Coluna escolhida à mão. Sem escolha vale a primeira não concluída. */
  const [picked, setPicked] = useState<number | null>(null)
  const [due, setDue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const dueId = useId()

  const here = spaceId === store.spaceId
  const statuses = here ? store.data.statuses : other?.spaceId === spaceId ? other.statuses : null
  const status = statuses?.find((s) => s.id === picked) ?? statuses?.find((s) => !s.done) ?? statuses?.[0]

  useEffect(() => {
    if (here) return
    let live = true
    read<SpaceData>(`spaces/${spaceId}`).then(
      (d) => { if (live) setOther({ spaceId, statuses: d.statuses }) },
      (err: Error) => { if (live) toast(err.message, 'error') },
    )
    return () => { live = false }
  }, [here, spaceId])

  function submit(e: FormEvent) {
    e.preventDefault()
    const name = title.trim()
    if (!name || !status) return
    const body = { status_id: status.id, title: name, due_date: due || null }
    // Recusada (o aviso de erro já apareceu): o título volta ao campo, se nada foi digitado depois.
    void (here ? store.createTask(body) : createTaskIn(spaceId, body)).then((saved) => {
      if (!saved) setTitle((t) => t || name)
    })
    toast(`Criada em ${spaces.find((s) => s.id === spaceId)?.name ?? 'outro espaço'} · ${status.name}`)
    setTitle('')
    field.current!.focus()
  }

  const shortcuts = [['Hoje', today()], ['Amanhã', addDays(today(), 1)]] as const
  return (
    <Dialog title="Nova tarefa" onClose={onClose}>
      <form className="dialog-body" style={{ padding: 0 }} onSubmit={submit}>
        <Field label="Título">
          <input
            ref={field} className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} required
            data-autofocus autoComplete="off" enterKeyHint="done" placeholder="O que precisa ser feito?"
          />
        </Field>
        <div className="new-task-where">
          <Field label="Espaço">
            <select className="input" value={spaceId} onChange={(e) => { setSpaceId(Number(e.target.value)); setPicked(null) }}>
              {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Coluna">
            <select className="input" value={status?.id ?? ''} disabled={!statuses} onChange={(e) => setPicked(Number(e.target.value))}>
              {statuses ? statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>) : <option value="">carregando…</option>}
            </select>
          </Field>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={dueId}>Prazo</label>
          <div className="new-task-due">
            <input id={dueId} type="date" className="input" max="9999-12-31" value={due} onChange={(e) => setDue(e.target.value)} />
            <div className="segments">
              {shortcuts.map(([label, date]) => (
                <button key={label} type="button" aria-pressed={due === date} onClick={() => setDue(due === date ? '' : date)}>{label}</button>
              ))}
            </div>
          </div>
        </div>
        <p className="field-hint keys-hint">Enter cria e deixa a janela aberta para a próxima. Esc fecha.</p>
        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>Fechar</button>
          <button className="btn btn-primary" disabled={!title.trim() || !status}>Criar tarefa</button>
        </footer>
      </form>
    </Dialog>
  )
}
