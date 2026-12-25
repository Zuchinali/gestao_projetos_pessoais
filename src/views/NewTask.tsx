import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { Priority, Space, SpaceData, Task } from '../../shared/types.ts'
import { read } from '../api.ts'
import { dueShortcuts, nextMonday } from '../dates.ts'
import { createTaskIn, type SpaceStore } from '../store.ts'
import { Dialog, Field, PRIORITIES, toast } from '../ui.tsx'
import { addTags } from './TaskPanel.tsx'

/**
 * A janela curta de "Nova tarefa" (botão do topo e tecla N). Enter cria e ela continua aberta, com o título limpo,
 * para a próxima; Esc fecha. `store` é a do espaço aberto, se há um: nele o cartão aparece na hora. `defaults` e
 * `hides` vêm do filtro ligado (veja TaskViewProps): a tarefa nasce com o que ele pede, e o aviso diz se mesmo assim
 * ela ficou escondida.
 */
export function NewTask({ store, spaces, spaceId: initial, due: firstDue = '', defaults, hides, onClose }: {
  store?: SpaceStore; spaces: Space[]; spaceId: number; due?: string; defaults?: Partial<Pick<Task, 'tags' | 'priority'>>
  hides?: (task: Task) => boolean; onClose: () => void
}) {
  const [title, setTitle] = useState('')
  const [spaceId, setSpaceId] = useState(initial)
  /** Os dados de outro espaço (colunas, etiquetas), lidos quando ele é escolhido. Os do espaço aberto já estão na store. */
  const [other, setOther] = useState<{ spaceId: number; data: SpaceData } | null>(null)
  /** Coluna escolhida à mão. Sem escolha vale a primeira não concluída. */
  const [picked, setPicked] = useState<number | null>(null)
  const [due, setDue] = useState(firstDue)
  const [priority, setPriority] = useState<Priority>(defaults?.priority ?? 0)
  const [tags, setTags] = useState(defaults?.tags?.join(', ') ?? '')
  const field = useRef<HTMLInputElement>(null)
  const dueId = useId()

  const here = store?.spaceId === spaceId ? store : null
  const data = here ? here.data : other?.spaceId === spaceId ? other.data : null
  const statuses = data?.statuses
  const status = statuses?.find((s) => s.id === picked) ?? statuses?.find((s) => !s.done) ?? statuses?.[0]

  const known = Boolean(here)
  useEffect(() => {
    if (known) return
    let live = true
    read<SpaceData>(`spaces/${spaceId}`).then(
      (d) => { if (live) setOther({ spaceId, data: d }) },
      (err: Error) => { if (live) toast(err.message, 'error') },
    )
    return () => { live = false }
  }, [known, spaceId])

  function submit(e: FormEvent) {
    e.preventDefault()
    const name = title.trim()
    if (!name || !status) return
    const body = {
      status_id: status.id, title: name, due_date: due || null, priority,
      tags: addTags([], tags, data!.tasks.flatMap((t) => t.tags)),
    }
    // Recusada (o aviso de erro já apareceu): o título volta ao campo, se nada foi digitado depois.
    void (here ? here.createTask(body) : createTaskIn(spaceId, body)).then((saved) => {
      if (!saved) setTitle((t) => t || name)
      else if (here && hides?.(saved)) toast('O filtro pode estar escondendo ela.')
    })
    toast(`Criada em ${spaces.find((s) => s.id === spaceId)?.name ?? 'outro espaço'} · ${status.name}`)
    setTitle('')
    field.current!.focus()
  }

  // Domingo, "Segunda" é amanhã; segunda-feira, é daqui a uma semana: a data repetida não vira dois botões.
  const shortcuts = [...dueShortcuts(null).slice(0, 2), { label: 'Segunda', date: nextMonday() }, dueShortcuts(null)[2]!]
    .filter((s, i, all) => all.findIndex((x) => x.date === s.date) === i)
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
              {shortcuts.map(({ label, date }) => (
                <button key={label} type="button" aria-pressed={due === date} onClick={() => setDue(due === date ? '' : date)}>{label}</button>
              ))}
            </div>
          </div>
        </div>
        <div className="new-task-where">
          <Field label="Prioridade">
            <select className="input" value={priority} onChange={(e) => setPriority(Number(e.target.value) as Priority)}>
              {PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </Field>
          <Field label="Etiquetas">
            <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} maxLength={400} autoComplete="off" placeholder="casa, compras" />
          </Field>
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
