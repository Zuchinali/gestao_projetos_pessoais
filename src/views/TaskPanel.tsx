import {
  closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type Announcements, type DragEndEvent, type UniqueIdentifier,
} from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowUpRight, ChevronDown, CircleCheck, File as FileIcon, Flag, GripVertical, MoreHorizontal, Paperclip, Pencil, Plus, SkipForward, Trash2, X,
} from 'lucide-react'
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ClipboardEvent as PasteEvent, type ComponentProps, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode,
} from 'react'
import { formatRepeat, nextDate, parseRepeat, type Rule, type Unit } from '../../shared/repeat.ts'
import type { FileInfo, Priority, Subtask, Task } from '../../shared/types.ts'
import { useNet } from '../api.ts'
import { candidates, startsBefore } from '../blockers.ts'
import { addDays, duePatch, dueShortcuts, formatDate, formatDue, isOverdue, toDay, today } from '../dates.ts'
import { useDraft, type DraftState } from '../draft.ts'
import { fileUrl, formatSize, isImage, listFiles, removeFile, uploadFile } from '../files.ts'
import { renderMarkdown } from '../markdown.ts'
import { mdArea } from '../md-area.ts'
import { pastedItems, toggleTask } from '../md-edit.ts'
import { putBack, seen } from '../order.ts'
import { go, href, useRoute } from '../router.ts'
import type { SpaceStore } from '../store.ts'
import { announce, colorVar, Dialog, IconButton, Menu, PRIORITIES, SaveState, toast } from '../ui.tsx'
import { setDue, taskActions } from './task-actions.tsx'
import './TaskPanel.css'

export const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ')
/** Trocar de janela também dispara blur, mas o campo continua sendo o ativo: não é "sair do campo". */
export const leftWindow = (e: FocusEvent) => document.activeElement === e.target
/** Enter que só confirma um acento ou uma sugestão do teclado não conta. */
export const isEnter = (e: KeyboardEvent) => e.key === 'Enter' && !e.nativeEvent.isComposing

export function PriorityFlag({ value }: { value: Priority }) {
  const { color } = PRIORITIES.find((p) => p.value === value)!
  return (
    <span className="tp-flag" style={{ color }} aria-hidden>
      <Flag size={14} fill={value ? 'currentColor' : 'none'} />
    </span>
  )
}

export const priorityItems = (task: Task, store: SpaceStore) =>
  PRIORITIES.map((p) => ({
    label: p.label,
    icon: <PriorityFlag value={p.value} />,
    checked: p.value === task.priority,
    onSelect: () => void store.updateTask(task.id, { priority: p.value }),
  }))

/**
 * Exclui sem perguntar: a store tira a tarefa da tela e mostra "Tarefa excluída · Desfazer". `before` fecha o painel.
 * O foco estava num botão que some junto, e dali iria para o começo da página: vai para a linha vizinha (a de baixo; se
 * não houver, a de cima) ou, sem vizinha, para o "Adicionar tarefa" da coluna. A linha é a do cartão do Quadro ou a da
 * barra do Gantt. Tarefa sem data não tem barra: lá a linha é a de `from`, o que tinha o foco quando o painel abriu.
 * ponytail: tarefa escondida pelo filtro, ou linha sem data do Gantt aberta com o mouse no Safari (que não foca botão
 * no clique): não há linha para achar e o foco fica no começo da página. Se incomodar, o nome da linha do Gantt leva
 * data-task, como o cartão.
 */
export function removeTask(task: Task, store: SpaceStore, before?: () => void, from?: Element | null) {
  const row = document.querySelector(`button[data-task="${task.id}"], #gantt-${task.id}`)?.closest('li') ?? from?.closest('.gantt-row')
  const entry = (li?: Element | null) => li?.querySelector<HTMLElement>('button:not(:disabled, [tabindex="-1"])')
  const next = entry(row?.nextElementSibling) ?? entry(row?.previousElementSibling) ?? row?.closest('section')?.querySelector<HTMLElement>('.bd-add')
  // Lido antes de o botão sumir: no teclado a tela rola até o foco; com mouse ou dedo ela fica onde está.
  const keyboard = document.activeElement?.matches(':focus-visible')
  before?.()
  void store.removeTask(task.id)
  requestAnimationFrame(() => next?.focus({ preventScroll: !keyboard }))
}

/**
 * false depois que o componente sai da tela. O "Desfazer" de etiqueta removida e de subtarefa excluída pode ser apertado
 * com o painel já fechado, e aí ninguém sabe mais a lista do momento. Com o painel aberto, a lista do momento vai sem
 * `base`: o servidor grava como ela vai, com o item de volta no lugar dele. Fechado, vai a lista de antes com `base`: o
 * servidor junta com o que tiver (nada se perde), mas põe o item no fim.
 */
function useAlive() {
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  return alive
}

/** Textarea que cresce com o texto: uma cópia invisível em CSS dá a altura, sem medir nem fazer a rolagem pular. */
export function GrowText({ label, value, className = '', ...props }: { label: string; value: string } & ComponentProps<'textarea'>) {
  return (
    <span className={`tp-grow ${className}`} data-text={value}>
      <textarea rows={1} aria-label={label} value={value} {...props} />
    </span>
  )
}

/** Edição no lugar: Enter ou sair salva, Esc cancela. onDone recebe null se nada deve mudar. */
export function InlineInput({ label, value = '', onDone, ...props }: {
  label: string; value?: string; onDone: (text: string | null) => void
} & Omit<ComponentProps<'input'>, 'value'>) {
  const finished = useRef(false)
  const finish = (text: string) => {
    if (finished.current) return
    finished.current = true
    onDone(text.trim() || null)
  }
  return (
    <input
      className="input tp-inline" aria-label={label} defaultValue={value} autoFocus enterKeyHint="done"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => { if (!leftWindow(e)) finish(e.target.value) }}
      onKeyDown={(e) => {
        const cancel = e.key === 'Escape'
        if (!cancel && !isEnter(e)) return
        e.preventDefault() // no Esc, impede que o painel feche junto
        const place = e.currentTarget.parentElement
        finish(cancel ? '' : e.currentTarget.value)
        // Devolve o foco ao botão que volta para o lugar do campo.
        requestAnimationFrame(() => place?.querySelector('button')?.focus())
      }}
      {...props}
    />
  )
}

function Unsaved({ state }: { state: DraftState }) {
  return state === 'error' ? <span className="tp-unsaved" role="status">Não salvo</span> : null
}

export function TaskPanel({ store, task, onClose }: { store: SpaceStore; task: Task; onClose: () => void }) {
  const { statuses } = store.data
  const status = statuses.find((s) => s.id === task.status_id)
  const doneStatus = statuses.find((s) => s.done)
  const priority = PRIORITIES.find((p) => p.value === task.priority)!
  // O que tinha o foco quando o painel abriu (veja removeTask).
  const [opener] = useState(() => document.activeElement)
  const files = useAttachments(task)

  // O servidor recusa início depois do prazo: o campo que não foi mexido acompanha, na mesma gravação.
  const setStart = (v: string | null) =>
    void store.changeDates(task.id, { start_date: v, ...(v && task.due_date && v > task.due_date && { due_date: v }) })
  const saveDue = (v: string | null) => void store.changeDates(task.id, duePatch(task, v))

  // Ao fechar, o Dialog devolve o foco a quem abriu. Mas "Concluir" ou trocar de coluna refaz o cartão no Quadro, e
  // um clique no corpo do cartão não deixa foco nenhum: aí o foco iria para o começo da página. Vai para o cartão.
  useLayoutEffect(() => () => {
    // Lido antes de o painel sair da tela: no teclado a tela rola até o cartão; com mouse ou dedo ela fica onde está.
    const keyboard = document.activeElement?.matches(':focus-visible')
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      document.querySelector<HTMLElement>(`button[data-task="${task.id}"]`)?.focus({ preventScroll: !keyboard })
    })
  }, [task.id])

  return (
    <Dialog side hideTitle title={task.title} onClose={onClose}>
      {/* Arquivo solto em qualquer ponto do painel vira anexo; o realce é o de .drop-zone (styles.css). */}
      <div
        className="tp drop-zone"
        onDragOver={(e) => {
          // Só arquivo: texto arrastado segue como sempre. Sobre a descrição em edição o campo já aceitou
          // (md-area.ts: o arquivo entra no texto), e o realce é o dele.
          if (task.id < 0 || !e.dataTransfer.types.includes('Files')) return
          if (e.defaultPrevented) return void delete e.currentTarget.dataset.over
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          e.currentTarget.dataset.over = 'true'
        }}
        // Passar de um filho para outro também dispara dragleave: só vale quando o arquivo sai do painel.
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) delete e.currentTarget.dataset.over }}
        onDrop={(e) => {
          delete e.currentTarget.dataset.over
          const dropped = [...e.dataTransfer.files]
          if (e.defaultPrevented || !dropped.length || task.id < 0) return
          e.preventDefault()
          void files.attach(dropped)
        }}
      >
        <header className="tp-top">
          <Menu
            label={`Coluna: ${status?.name ?? ''}`}
            className="tp-pick"
            trigger={<span className="status tp-status" style={colorVar(status?.color ?? '')}><span>{status?.name}</span><ChevronDown size={14} /></span>}
            items={statuses.map((s) => ({
              label: s.name,
              icon: <span className="dot" style={colorVar(s.color)} />,
              checked: s.id === task.status_id,
              onSelect: () => { if (s.id !== task.status_id) void store.moveTask(task.id, s.id, null) },
            }))}
          />
          {doneStatus && !status?.done && (
            <button type="button" className="btn" onClick={() => void store.moveTask(task.id, doneStatus.id, null)}>
              <CircleCheck size={16} /> Concluir
            </button>
          )}
          <SaveState />
          <Menu
            label="Opções da tarefa"
            trigger={<MoreHorizontal size={18} />}
            items={[
              // Levada para outro espaço, a tarefa sai desta tela: o painel fecha antes.
              ...taskActions(store, task, { onLeave: onClose }),
              'separator',
              { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, onSelect: () => removeTask(task, store, onClose, opener) },
            ]}
          />
          <IconButton label="Fechar" onClick={onClose}><X size={18} /></IconButton>
        </header>

        <Title store={store} task={task} />

        <div className="tp-fields">
          <span className="tp-label">Prioridade</span>
          <div className="tp-value">
            <Menu
              label={`Prioridade: ${priority.label}`}
              className="tp-pick tp-pick-wide"
              trigger={<><PriorityFlag value={task.priority} /> <span className={task.priority ? '' : 'muted'}>{priority.label}</span></>}
              items={priorityItems(task, store)}
            />
          </div>
          <DateField label="Início" value={task.start_date} onSave={setStart} />
          <DateField label="Prazo" value={task.due_date} onSave={saveDue} late={isOverdue(task, status)} />
          <span />
          <div className="segments tp-quick" role="group" aria-label="Atalhos de prazo">
            {dueShortcuts(task.due_date).map(({ label, date }) => (
              <button
                key={label} type="button" aria-pressed={task.due_date === date} disabled={task.id < 0}
                onClick={() => { if (task.due_date !== date) void setDue(store, task, date) }}
              >
                {label}
              </button>
            ))}
          </div>
          <RepeatField store={store} task={task} />
          <Tags store={store} task={task} />
        </div>

        <Subtasks store={store} task={task} />
        <Dependencies store={store} task={task} />
        <Attachments task={task} files={files} />
        <Description store={store} task={task} />

        <footer className="tp-foot">
          <span>Criada em {new Date(task.created_at).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' })}</span>
          {/* O sueco escreve AAAA-MM-DD: o dia no fuso do aparelho, como formatDate espera. */}
          {task.done_at && <span>Concluída em {formatDate(new Date(task.done_at).toLocaleDateString('sv'))}</span>}
        </footer>
      </div>
    </Dialog>
  )
}

function Title({ store, task }: { store: SpaceStore; task: Task }) {
  const draft = useDraft(task.title, async (title) => !!(await store.updateTask(task.id, { title })), { required: true })
  const before = useRef(task.title)
  const undo = useRef(false)
  const note = useId()
  const empty = !draft.text.trim()
  return (
    <div>
      <GrowText
        label="Título" className="tp-title" value={draft.text} maxLength={500} enterKeyHint="done"
        aria-invalid={empty} aria-describedby={empty ? note : undefined}
        onFocus={() => { before.current = draft.text }}
        onChange={(e) => draft.setText(oneLine(e.target.value))}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' && !isEnter(e)) return
          e.preventDefault()
          undo.current = e.key === 'Escape'
          e.currentTarget.blur()
        }}
        onBlur={(e) => {
          draft.setText(undo.current ? before.current : e.target.value.trim())
          undo.current = false
          void draft.flush()
        }}
      />
      {empty && <span id={note} className="tp-unsaved" role="alert">Título vazio não é salvo: ao sair do campo, volta o anterior.</span>}
      <Unsaved state={draft.state} />
    </div>
  )
}

function DateField({ label, value, onSave, late }: {
  label: string; value: string | null; onSave: (v: string | null) => void; late?: boolean
}) {
  const id = useId()
  const [text, setText] = useState(value ?? '')
  // Digitando, cada tecla já forma uma data válida (dia 2, depois 25): só vale ao sair do campo ou no Enter.
  // Escolhendo no calendário não há tecla, e vale na hora.
  const typing = useRef(false)
  useEffect(() => setText(value ?? ''), [value])

  function commit(input: HTMLInputElement) {
    typing.current = false
    const next = input.value
    const usable = next ? next.length === 10 && next >= '1900' : !input.validity.badInput
    if (!usable) {
      input.value = value ?? ''
      setText(value ?? '')
    } else if (next !== (value ?? '')) onSave(next || null)
  }

  return (
    <>
      <label className="tp-label" htmlFor={id}>{label}</label>
      <div className="tp-value">
        <input
          id={id} type="date" className={late ? 'input tp-date tp-late' : 'input tp-date'} max="9999-12-31" value={text}
          onPointerDown={() => { typing.current = false }}
          onChange={(e) => {
            setText(e.target.value)
            if (!typing.current) commit(e.target)
          }}
          onBlur={(e) => commit(e.target)}
          onKeyDown={(e) => {
            if (isEnter(e)) return commit(e.currentTarget)
            if (e.key === 'Escape') {
              if (text === (value ?? '')) return
              e.preventDefault()
              typing.current = false
              setText(value ?? '')
            } else if (e.key !== 'Tab') typing.current = true
          }}
        />
        {value && <IconButton label={`Limpar ${label.toLowerCase()}`} onClick={() => onSave(null)}><X size={16} /></IconButton>}
        {late && <span className="tp-late">Atrasada</span>}
      </div>
    </>
  )
}

const UNITS: [value: Unit | '', label: string, many: string][] = [
  ['', 'Não repete', ''], ['day', 'Todo dia', 'dias'], ['workday', 'Dias úteis', ''], ['week', 'Toda semana', 'semanas'], ['month', 'Todo mês', 'meses'],
  ['year', 'Todo ano', 'anos'],
]
/**
 * Só com prazo: sem ele o campo fica desligado e diz por quê. Tirar o prazo já volta a "Não repete" (a store cuida).
 * Repetindo, aparecem embaixo o intervalo ("a cada 3 meses"), de onde ele conta e "Pular esta vez".
 */
function RepeatField({ store, task }: { store: SpaceStore; task: Task }) {
  const id = useId()
  const off = !task.due_date
  const rule = parseRepeat(task.repeat)
  const save = (next: Rule | null) => void store.updateTask(task.id, { repeat: next ? formatRepeat(next) : '' })
  // O número fica como foi digitado; só grava quando é um intervalo possível.
  const [every, setEvery] = useState('')
  useEffect(() => setEvery(String(rule?.every ?? 1)), [rule?.every])

  /** A data vai para a próxima da série, sem concluir nem criar outra tarefa; o início anda junto. */
  function skip() {
    const due = nextDate(task.due_date!, formatRepeat({ ...rule!, fromDone: false }), today())
    const start = task.start_date && addDays(task.start_date, toDay(due) - toDay(task.due_date!))
    void store.changeDates(task.id, { start_date: start, due_date: due }, `Pulada: agora vence ${formatDue(due).toLowerCase()}`)
  }
  return (
    <>
      <label className="tp-label" htmlFor={id}>Repetir</label>
      <div className="tp-value tp-repeat">
        <select
          id={id} className="input" value={rule?.unit ?? ''} disabled={off} aria-describedby={off ? `${id}-hint` : undefined}
          onChange={(e) => save(e.target.value ? { unit: e.target.value as Unit, every: 1, fromDone: rule?.fromDone ?? false } : null)}
        >
          {UNITS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {off && <span id={`${id}-hint`} className="tp-hint">Para repetir, defina um prazo.</span>}
      </div>
      {rule && !off && (
        <>
          <span />
          <div className="tp-rule">
            {rule.unit !== 'workday' && (
              <>
                <label>
                  a cada{' '}
                  <input
                    type="number" className="input" min={1} max={99} value={every}
                    onChange={(e) => {
                      setEvery(e.target.value)
                      const n = Number(e.target.value)
                      if (Number.isInteger(n) && n >= 1 && n <= 99 && n !== rule.every) save({ ...rule, every: n })
                    }}
                    onBlur={() => setEvery(String(rule.every))}
                  />{' '}
                  {UNITS.find(([u]) => u === rule.unit)![2]}
                </label>
                <label className="tp-rule-done">
                  <input type="checkbox" checked={rule.fromDone} onChange={(e) => save({ ...rule, fromDone: e.target.checked })} />
                  Contar da conclusão
                </label>
              </>
            )}
            <button type="button" className="btn" onClick={skip}><SkipForward size={16} /> Pular esta vez</button>
          </div>
        </>
      )}
    </>
  )
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** As etiquetas de `tags` mais as de `raw` (separadas por vírgula), com a grafia que o espaço já usa: "casa" vira "Casa". */
export function addTags(tags: string[], raw: string, known: string[]): string[] {
  const next = [...tags]
  for (const piece of raw.split(',')) {
    const tag = piece.trim().slice(0, 40).trim()
    if (tag && !next.some((t) => same(t, tag))) next.push(known.find((k) => same(k, tag)) ?? tag)
  }
  return next.slice(0, Math.max(tags.length, 30)) // o servidor aceita até 30
}

function Tags({ store, task }: { store: SpaceStore; task: Task }) {
  const id = useId()
  const [text, setText] = useState('')
  const { tags } = task
  const alive = useAlive()
  // Para o "Desfazer", que roda depois: as etiquetas do desenho mais recente.
  const latest = useRef(tags)
  useLayoutEffect(() => { latest.current = tags }, [tags])
  const save = (next: string[]) => void store.updateTask(task.id, { tags: next }, { tags })
  const known = [...new Set(store.data.tasks.flatMap((t) => t.tags))].sort((a, b) => a.localeCompare(b))

  function add(raw: string) {
    setText('')
    const next = addTags(tags, raw, known)
    if (next.length > tags.length) save(next)
  }

  // A ordem de referência para o "Desfazer" (veja putBack). A chave é a etiqueta sem caixa, como em same().
  const order = useRef<string[]>([])
  const key = (t: string) => t.toLowerCase()

  function remove(tag: string) {
    order.current = seen(order.current, tags.map(key))
    const rest = tags.filter((t) => t !== tag)
    save(rest)
    toast('Etiqueta removida', 'info', {
      action: {
        label: 'Desfazer',
        run: () => {
          const now = latest.current
          if (!alive.current) void store.updateTask(task.id, { tags }, { tags: rest })
          else if (!now.some((t) => same(t, tag))) void store.updateTask(task.id, { tags: putBack(now, tag, order.current, key) })
        },
      },
    })
  }

  return (
    <>
      <label className="tp-label" htmlFor={id}>Etiquetas</label>
      <div className="tp-value tp-tags">
        {tags.map((t) => (
          <span key={t} className="tag tp-tag">
            <span>{t}</span>
            <button type="button" aria-label={`Remover etiqueta ${t}`} onClick={() => remove(t)}><X size={13} /></button>
          </span>
        ))}
        {/* O servidor aceita até 30. */}
        {tags.length < 30 && (
          <input
            id={id} className="input" list={`${id}-list`} value={text} maxLength={40} autoComplete="off" enterKeyHint="done"
            placeholder={tags.length ? 'Adicionar' : 'Adicionar etiqueta'}
            onChange={(e) => {
              const { value } = e.target
              // Escolha na lista de sugestões: chega como substituição, não como digitação.
              const kind = (e.nativeEvent as InputEvent).inputType
              const picked = (!kind || kind === 'insertReplacementText') && known.includes(value)
              if (picked || value.includes(',')) add(value)
              else setText(value)
            }}
            onBlur={(e) => { if (!leftWindow(e)) add(text) }}
            onKeyDown={(e) => {
              if (isEnter(e)) {
                e.preventDefault()
                add(text)
              } else if (e.key === 'Escape' && text) {
                e.preventDefault()
                setText('')
              } else if (e.key === 'Backspace' && !e.repeat && !text && tags.length) remove(tags.at(-1)!)
            }}
          />
        )}
        <datalist id={`${id}-list`}>
          {known.filter((k) => !tags.some((t) => same(t, k))).map((k) => <option key={k} value={k} />)}
        </datalist>
      </div>
    </>
  )
}

/** O limite do servidor. */
const MAX_SUBTASKS = 500

/** A linha da subtarefa. Só a alça arrasta: no resto dela o toque marca, edita ou rola a tela. */
function SubtaskRow({ subtask, children }: { subtask: Subtask; children: ReactNode }) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } =
    useSortable({ id: subtask.id, attributes: { roleDescription: 'subtarefa' } })
  return (
    <li
      ref={setNodeRef} className={isDragging ? 'tp-sub-lift' : undefined}
      style={{ transform: CSS.Translate.toString(transform && { ...transform, x: 0 }), transition }}
    >
      <IconButton
        ref={setActivatorNodeRef} {...attributes} {...listeners} label={`Mover subtarefa ${subtask.title}`} title="Arraste para mudar a ordem"
        className="tp-grip"
      >
        <GripVertical size={16} />
      </IconButton>
      {children}
    </li>
  )
}

function Subtasks({ store, task }: { store: SpaceStore; task: Task }) {
  const route = useRoute()
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  // A lista vai inteira a cada gravação: parte sempre da mais nova, mesmo antes de a tela redesenhar.
  const latest = useRef(task.subtasks)
  useLayoutEffect(() => { latest.current = task.subtasks }, [task.subtasks])
  const alive = useAlive()
  /** `merge: false` = sem `base`: a lista é gravada como vai (veja useAlive). */
  function save(change: (list: Subtask[]) => Subtask[], merge = true) {
    const before = latest.current
    latest.current = change(before)
    return store.updateTask(task.id, { subtasks: latest.current }, merge ? { subtasks: before } : undefined)
  }
  const patch = (id: string, p: Partial<Subtask>) => void save((list) => list.map((s) => (s.id === id ? { ...s, ...p } : s)))

  // A ordem de referência para o "Desfazer" (veja putBack).
  const order = useRef<string[]>([])

  function remove(id: string) {
    const before = latest.current
    const removed = before.find((s) => s.id === id)
    if (!removed) return
    order.current = seen(order.current, before.map((s) => s.id))
    void save((list) => list.filter((s) => s.id !== id))
    const rest = latest.current
    toast('Subtarefa excluída', 'info', {
      action: {
        label: 'Desfazer',
        run: () => {
          if (!alive.current) void store.updateTask(task.id, { subtasks: before }, { subtasks: rest })
          else if (!latest.current.some((s) => s.id === id)) void save((list) => putBack(list, removed, order.current, (s) => s.id), false)
        },
      },
    })
  }

  // crypto.randomUUID não existe em http sem TLS; aqui basta ser único dentro da tarefa.
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2)

  /** A linha vai sair: o foco passa para a vizinha, em vez de se perder. */
  function focusNear(button: HTMLElement) {
    const row = button.closest('li')
    const near = row?.nextElementSibling ?? row?.previousElementSibling
    requestAnimationFrame(() => near?.querySelector<HTMLElement>('.tp-sub-title button')?.focus({ preventScroll: true }))
  }

  /** "Virar tarefa": nasce na coluna desta (ou, se ela já foi concluída, na primeira que não é), e a subtarefa sai. */
  async function promote(s: Subtask) {
    const { statuses } = store.data
    const here = statuses.find((x) => x.id === task.status_id)
    const status = here && !here.done ? here : (statuses.find((x) => !x.done) ?? statuses[0]!)
    const before = latest.current
    if (!before.some((x) => x.id === s.id)) return // segundo toque no mesmo botão
    order.current = seen(order.current, before.map((x) => x.id))
    const creating = store.createTask({ status_id: status.id, title: s.title })
    // Sai já, sem esperar a resposta: sem conexão, as duas gravações ficam na fila, nesta ordem.
    void save((list) => list.filter((x) => x.id !== s.id))
    const rest = latest.current
    const created = await creating
    if (!created) {
      if (!alive.current) void store.updateTask(task.id, { subtasks: before }, { subtasks: rest })
      else void save((list) => putBack(list, s, order.current, (x) => x.id), false)
      return
    }
    toast(`Virou tarefa em ${status.name}`, 'info', { action: { label: 'Abrir', run: () => go({ ...route, itemId: created.id }) } })
  }

  /** Lista colada: uma subtarefa por linha. */
  function paste(e: PasteEvent<HTMLInputElement>) {
    const items = pastedItems(e.clipboardData.getData('text'))
    if (items.length < 2) return
    e.preventDefault()
    const room = Math.max(0, MAX_SUBTASKS - latest.current.length)
    if (items.length > room) toast(`Cabem ${MAX_SUBTASKS} subtarefas: ${items.length - room} ficaram de fora.`, 'error')
    if (!room) return
    void save((list) => [...list, ...items.slice(0, room).map((s) => ({ ...s, id: newId() }))])
    announce(`${Math.min(room, items.length)} subtarefas adicionadas`)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const spot = (id: UniqueIdentifier | undefined) => task.subtasks.findIndex((s) => s.id === id) + 1
  function onDragEnd({ active, over }: DragEndEvent) {
    const [from, to] = [spot(active.id) - 1, spot(over?.id) - 1]
    // Sem `base`: a junção do servidor manteria a ordem dele.
    if (to >= 0 && from !== to) void save((list) => arrayMove(list, from, to), false)
  }
  // Por announce() e não pela região do dnd-kit, que fica fora da janela e por isso não é lida com ela aberta.
  const announcements: Announcements = {
    onDragStart: ({ active }) => void announce(`Você pegou a subtarefa ${spot(active.id)}.`),
    onDragOver: ({ over }) => void (over && announce(`Posição ${spot(over.id)} de ${total}`)),
    onDragEnd: ({ over }) => void announce(over ? `Solta na posição ${spot(over.id)} de ${total}` : 'Solta.'),
    onDragCancel: () => void announce('Arraste cancelado.'),
  }

  async function add() {
    const title = text.trim()
    setText('')
    if (!title) return
    if (!(await save((list) => [...list, { id: newId(), title, done: false }]))) setText((t) => (t.trim() ? `${title} ${t}` : title))
  }

  const total = task.subtasks.length
  const done = task.subtasks.filter((s) => s.done).length
  return (
    <section>
      <div className="tp-head">
        <h3 className="prompt">Subtarefas</h3>
        {total > 0 && (
          <>
            <span className="muted num">{done} de {total}</span>
            <span className="tp-bar" aria-hidden><span style={{ width: `${(done / total) * 100}%` }} /></span>
          </>
        )}
      </div>
      <DndContext
        sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}
        accessibility={{ announcements, screenReaderInstructions: { draggable: 'Aperte Espaço para pegar, use as setas e aperte Espaço para soltar. Esc cancela.' } }}
      >
      <SortableContext items={task.subtasks} strategy={verticalListSortingStrategy}>
      <ul className="tp-subs">
        {task.subtasks.map((s) => (
          <SubtaskRow key={s.id} subtask={s}>
            <label className="tp-check">
              <input type="checkbox" checked={s.done} aria-label={s.title} onChange={(e) => patch(s.id, { done: e.target.checked })} />
            </label>
            <div className="tp-sub-title">
              {editing === s.id ? (
                <InlineInput
                  label="Subtarefa" value={s.title} maxLength={500}
                  onDone={(title) => {
                    setEditing(null)
                    if (title && title !== s.title) patch(s.id, { title })
                  }}
                />
              ) : (
                <button type="button" className={s.done ? 'tp-sub-done' : ''} title="Editar" onClick={() => setEditing(s.id)}>{s.title}</button>
              )}
            </div>
            <IconButton
              label={`Virar tarefa: ${s.title}`} title="Virar tarefa" disabled={task.id < 0}
              onClick={(e) => { focusNear(e.currentTarget); void promote(s) }}
            >
              <ArrowUpRight size={16} />
            </IconButton>
            <IconButton label={`Excluir subtarefa ${s.title}`} onClick={(e) => { focusNear(e.currentTarget); remove(s.id) }}><X size={16} /></IconButton>
          </SubtaskRow>
        ))}
      </ul>
      </SortableContext>
      </DndContext>
      <div className="tp-add">
        <Plus size={16} aria-hidden />
        <input
          className="input" aria-label="Nova subtarefa" placeholder="Adicionar subtarefa" title="Cole uma lista para criar várias de uma vez" onPaste={paste} value={text} maxLength={500} enterKeyHint="next"
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => { if (!leftWindow(e)) void add() }}
          onKeyDown={(e) => {
            if (isEnter(e)) {
              e.preventDefault()
              void add()
            } else if (e.key === 'Escape' && text) {
              e.preventDefault()
              setText('')
            }
          }}
        />
      </div>
    </section>
  )
}

/** O título de uma tarefa da lista de dependências, que a abre no lugar desta (na mesma aba), e a coluna dela. */
function DepLink({ store, task }: { store: SpaceStore; task: Task }) {
  const route = useRoute()
  const status = store.data.statuses.find((s) => s.id === task.status_id)
  return (
    <>
      <a href={href({ ...route, itemId: task.id })}>{task.title}</a>
      <span className="status" style={colorVar(status?.color ?? '')}><span>{status?.name}</span></span>
    </>
  )
}

/**
 * "Bloqueada por": as tarefas que esta espera, com o X de remover e um campo para acrescentar. "Bloqueia": as que
 * esperam por esta, só para ler. O campo é um combobox, como o da busca: o foco não sai dele, as setas mudam a opção
 * marcada (aria-activedescendant), Enter a escolhe e Esc limpa. Quem pode entrar na lista: `candidates` (blockers.ts).
 */
function Dependencies({ store, task }: { store: SpaceStore; task: Task }) {
  const id = useId()
  const root = useRef<HTMLElement>(null)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const { statuses, tasks } = store.data
  const blockers = store.blockers(task)
  const blocking = store.blocking(task)
  // ponytail: só as 8 primeiras, sem rolagem na lista; quem não achar a tarefa digita mais um pedaço do nome.
  const found = candidates(tasks, task, text).slice(0, 8)
  const at = Math.min(active, found.length - 1)
  const marked = found[at]?.id
  // A lista fica no fluxo do painel, que rola: a opção marcada pelas setas tem de estar à vista, como na busca.
  useEffect(() => {
    document.getElementById(`${id}-${marked}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, marked])
  const isDone = (t: Task) => statuses.find((s) => s.id === t.status_id)?.done
  /** Tarefa concluída não espera mais nada, e bloqueadora concluída não segura mais nada: não há conflito a mostrar. */
  const conflict = (b: Task) => !isDone(task) && !isDone(b) && startsBefore(task, b)
  // `base` = a lista de antes: o servidor junta com o que outro aparelho tiver mudado, como nas etiquetas.
  const save = (next: number[], before = task.blocked_by) => void store.updateTask(task.id, { blocked_by: next }, { blocked_by: before })

  function add(t: Task) {
    setText('')
    // Com a 20ª o campo sai da tela: o foco fica na seção, em vez de cair no começo da página.
    if (task.blocked_by.length >= 19) setTimeout(() => root.current?.focus())
    save([...task.blocked_by, t.id])
  }

  function remove(b: Task, button: HTMLElement) {
    // A linha vai sumir: o foco passa para o X da vizinha (ou para a seção). Não para o campo: no celular abriria o teclado.
    const buttons = [...root.current!.querySelectorAll<HTMLElement>('.tp-dep button')]
    const i = buttons.indexOf(button)
    const next = buttons[i + 1] ?? buttons[i - 1] ?? root.current
    setTimeout(() => next?.focus())
    const before = task.blocked_by
    const rest = before.filter((x) => x !== b.id)
    save(rest)
    // Com `base` = a lista sem ela, o servidor só devolve a que saiu ao que houver na hora, com o painel aberto ou não.
    toast('Dependência removida', 'info', { action: { label: 'Desfazer', run: () => save(before, rest) } })
  }

  return (
    <section ref={root} className="tp-deps-box" tabIndex={-1}>
      <div className="tp-head"><h3 className="prompt">Dependências</h3></div>
      <p id={`${id}-by`} className="tp-label">Bloqueada por</p>
      {blockers.length > 0 && (
        <ul className="tp-deps" aria-labelledby={`${id}-by`}>
          {blockers.map((b) => (
            <li key={b.id}>
              <div className="tp-dep">
                <DepLink store={store} task={b} />
                <IconButton label={`Remover ${b.title}`} onClick={(e) => remove(b, e.currentTarget)}><X size={16} /></IconButton>
              </div>
              {conflict(b) && <p className="tp-conflict"><strong>conflito</strong> começa antes de {b.title} terminar</p>}
            </li>
          ))}
        </ul>
      )}
      {/* O servidor aceita até 20. */}
      {task.blocked_by.length < 20 && (
        <div className="tp-dep-add">
          <input
            className="input" role="combobox" aria-label="Adicionar tarefa que bloqueia esta" aria-autocomplete="list"
            aria-expanded={found.length > 0} aria-controls={found.length ? `${id}-list` : undefined}
            aria-activedescendant={found[at] ? `${id}-${found[at].id}` : undefined}
            placeholder="Adicionar tarefa que bloqueia esta" value={text} maxLength={500} autoComplete="off" enterKeyHint="done"
            onChange={(e) => {
              setText(e.target.value)
              setActive(0)
            }}
            onBlur={(e) => { if (!leftWindow(e)) setText('') }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!found.length) return
                e.preventDefault()
                setActive((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
              } else if (isEnter(e)) {
                e.preventDefault()
                if (found[at]) add(found[at])
              } else if (e.key === 'Escape' && text) {
                e.preventDefault() // senão o painel fecharia junto
                setText('')
              }
            }}
          />
          {found.length > 0 ? (
            <ul id={`${id}-list`} className="tp-options" role="listbox" aria-label="Tarefas que podem bloquear esta">
              {found.map((t, i) => (
                <li
                  key={t.id} id={`${id}-${t.id}`} className="search-row" role="option" aria-selected={i === at}
                  // O foco fica no campo: sair dele limparia o texto e fecharia a lista antes de o clique chegar.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(t)}
                  onMouseMove={() => { if (i !== at) setActive(i) }}
                >
                  <span className="search-title">{t.title}</span>
                  <span className="search-space">{statuses.find((s) => s.id === t.status_id)?.name}</span>
                </li>
              ))}
            </ul>
          ) : text.trim() && (
            // Também quando a tarefa existe mas não pode entrar: é a própria, já está na lista ou fecharia um círculo.
            <p className="tp-hint" role="status">Nenhuma tarefa disponível com esse nome.</p>
          )}
        </div>
      )}
      {blocking.length > 0 && (
        <>
          <p id={`${id}-of`} className="tp-label">Bloqueia</p>
          <ul className="tp-deps" aria-labelledby={`${id}-of`}>
            {blocking.map((t) => <li key={t.id} className="tp-dep"><DepLink store={store} task={t} /></li>)}
          </ul>
        </>
      )}
    </section>
  )
}

/**
 * Os anexos da tarefa: a lista, o que está sendo enviado, e enviar e remover. Fica no painel, e não na seção, porque
 * soltar um arquivo em qualquer ponto dele (e colar fora de um campo) também anexa.
 * A contagem `task.files` é relida depois de cada envio, remoção e "Desfazer" (files.ts), venha de onde vier (a
 * descrição também anexa): quando ela muda, a lista é relida. Enquanto isso a tela já mostra o que fez: a linha
 * removida some na hora e a enviada entra assim que o servidor responde.
 * ponytail: cada envio ou remoção relê a lista duas vezes (ao terminar e quando a contagem chega). São respostas
 * pequenas; se pesar, a store passa a trazer os anexos junto com a tarefa.
 */
function useAttachments(task: Task) {
  const [list, setList] = useState<FileInfo[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [sending, setSending] = useState<File[]>([])
  const idle = useNet((n) => n.pending === 0)
  // Um "Desfazer" apertado antes de a remoção sair (sem conexão, ou com ela lenta) vai colado nela: a contagem volta
  // ao mesmo número sem ter mudado na tela, e só a diferença para a lista daqui diz que falta uma linha. Com gravação
  // na fila não vale: o servidor ainda não sabe da remoção e devolveria a linha.
  const behind = idle && list !== null && list.length !== task.files
  useEffect(() => {
    if (task.id < 0) return // tarefa ainda não criada no servidor: não há anexos nem onde guardá-los
    let live = true
    listFiles('task', task.id).then(
      (next) => {
        if (!live) return
        setList(next)
        setFailed(false)
      },
      () => { if (live) setFailed(true) },
    )
    return () => { live = false }
  }, [task.id, task.files, behind])

  /** Um após o outro: os avisos de erro (10 MB, sem conexão, limite de 50) são os de uploadFile, e a linha some. */
  const attach = useCallback(async (files: File[]) => {
    if (task.id < 0) return
    setSending((s) => [...s, ...files])
    for (const file of files) {
      const info = await uploadFile('task', task.id, file)
      setSending((s) => s.filter((f) => f !== file))
      if (!info) continue
      announce(`${info.name} anexado`)
      setList((l) => (l && !l.some((f) => f.id === info.id) ? [...l, info] : l))
    }
  }, [task.id])

  function remove(info: FileInfo) {
    setList((l) => l && l.filter((f) => f.id !== info.id))
    // Recusada pelo servidor (o aviso já saiu): a linha volta para o lugar dela, que é a ordem de chegada.
    void removeFile(info).then((ok) => {
      if (!ok) setList((l) => (l && !l.some((f) => f.id === info.id) ? [...l, info].sort((a, b) => a.id - b.id) : l))
    })
  }

  // Colar um arquivo com o foco fora de um campo de texto anexa. Num campo, não: a descrição cuida do dela (o arquivo
  // entra no texto) e nos outros colar é só texto. Como em md-area.ts, só vale o que chega sem texto junto (Word e
  // planilha põem uma imagem do trecho copiado ao lado do texto). Ouvido no documento porque, sem nada focado, o
  // evento nasce no <body>; com o painel aberto (janela modal) o resto da página está inerte.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const pasted = [...(e.clipboardData?.files ?? [])]
      if (e.defaultPrevented || !pasted.length || e.clipboardData!.getData('text/plain')) return
      if (e.target instanceof Element && e.target.closest('input, textarea')) return
      e.preventDefault()
      void attach(pasted)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [attach])

  return { list, failed, sending, attach, remove }
}

/**
 * "$ anexos": imagem com miniatura (abre em outra aba), os outros com ícone; o nome baixa o arquivo. Vazia, só o botão.
 * ponytail: a miniatura é a imagem inteira (até 10 MB, baixada uma vez: o navegador guarda). Se pesar no celular, o
 * servidor passa a gerar miniaturas.
 */
function Attachments({ task, files }: { task: Task; files: ReturnType<typeof useAttachments> }) {
  const id = useId()
  const root = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const offline = useNet((n) => n.offline)
  const { list, failed, sending } = files
  if (task.id < 0) return null

  function remove(info: FileInfo, button: HTMLElement) {
    // A linha vai sumir: o foco passa para o X da vizinha ou, sem vizinha, para o "Anexar arquivo" (como nas dependências).
    const buttons = [...root.current!.querySelectorAll<HTMLElement>('.file-row .icon-btn')]
    const i = buttons.indexOf(button)
    const next = buttons[i + 1] ?? buttons[i - 1] ?? root.current!.querySelector<HTMLElement>('.btn')
    setTimeout(() => next?.focus())
    files.remove(info)
  }

  return (
    <section ref={root} className="tp-files">
      <div className="tp-head"><h3 id={id} className="prompt">Anexos</h3></div>
      {list && list.length > 0 && (
        <ul className="files" aria-labelledby={id}>
          {list.map((f) => (
            <li key={f.id} className="file-row">
              {isImage(f) ? (
                <a className="tp-file-open" href={fileUrl(f.id)} target="_blank" rel="noreferrer" aria-label={`Abrir ${f.name}`} title="Abrir em outra aba">
                  <img className="file-thumb" src={fileUrl(f.id)} alt={f.name} width={40} height={40} loading="lazy" decoding="async" />
                </a>
              ) : (
                <span className="file-thumb" aria-hidden><FileIcon size={18} /></span>
              )}
              {/* O link pega o nome e o tamanho: no dedo, um alvo da altura da linha, e não só a do texto. */}
              <a className="file-main tp-file-link" href={fileUrl(f.id)} download={f.name} title={`Baixar ${f.name}`}>
                <span className="file-name">{f.name}</span>
                <span className="file-meta">{formatSize(f.size)}</span>
              </a>
              <IconButton label={`Remover ${f.name}`} onClick={(e) => remove(f, e.currentTarget)}><X size={16} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className="tp-sending" aria-live="polite">
        {sending.map((file, i) => <p key={i}>Enviando {file.name}…</p>)}
      </div>
      {offline ? (
        <p className="tp-file-note">Anexos precisam de conexão.</p>
      ) : failed && !list && (
        <p className="tp-file-note" role="status">Não deu para carregar os anexos.</p>
      )}
      <button type="button" className="btn" onClick={() => input.current!.click()}><Paperclip size={16} /> Anexar arquivo</button>
      <input
        ref={input} type="file" hidden multiple
        onChange={(e) => {
          // Copiada antes de limpar o campo: a lista do campo esvazia junto. Limpo, o mesmo arquivo pode ser escolhido de novo.
          const picked = [...e.target.files!]
          e.target.value = ''
          void files.attach(picked)
        }}
      />
    </section>
  )
}

function Description({ store, task }: { store: SpaceStore; task: Task }) {
  const draft = useDraft(task.description, async (description, before) => {
    const saved = await store.updateTask(task.id, { description }, { description: before })
    if (saved && saved.description !== description) toast('A descrição também mudou em outro aparelho. As duas versões ficaram no texto.')
    return saved ? saved.description : false
  })
  const [editing, setEditing] = useState(false)
  const root = useRef<HTMLElement>(null)
  // Arquivo colado ou solto no campo vira anexo da tarefa e entra no texto (md-area.ts).
  const owner = { kind: 'task' as const, id: task.id }
  /**
   * Envios em andamento no campo. Ele precisa ficar na tela até o último terminar: se saísse no blur, o marcador
   * "Enviando…" ficaria no texto e o arquivo, guardado sem ser citado. Quem saiu do campo no meio do envio vê a edição
   * terminar quando ele acaba.
   */
  const busy = useRef(0)
  function hold(el: HTMLTextAreaElement, sent: Promise<void> | undefined) {
    if (!sent) return
    busy.current++
    void sent.then(() => {
      if (--busy.current || document.activeElement === el) return
      void draft.flush()
      setEditing(false)
    })
  }
  const html = useMemo(() => (editing ? '' : renderMarkdown(draft.text, { checkable: true })), [editing, draft.text])

  useEffect(() => {
    if (!editing) return
    const field = root.current!.querySelector('textarea')!
    // Texto longo: o cursor vai para o fim, mas a tela fica onde a pessoa clicou.
    field.focus({ preventScroll: true })
    field.setSelectionRange(field.value.length, field.value.length)
  }, [editing])

  function onClick(e: MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (target.closest('a')) return
    const n = target.closest<HTMLElement>('input[data-task]')?.dataset.task
    if (n !== undefined) {
      const next = toggleTask(draft.text, Number(n))
      if (next === draft.text) return e.preventDefault() // caixa escrita em HTML puro: não há o que trocar
      draft.setText(next)
      void draft.flush()
      // O HTML é refeito: devolve o foco à mesma caixa, para quem usa o teclado.
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-task="${n}"]`)?.focus({ preventScroll: true }))
      return
    }
    if (getSelection()?.isCollapsed !== false) setEditing(true)
  }

  return (
    <section ref={root}>
      <div className="tp-head">
        <h3 className="prompt">Descrição</h3>
        <Unsaved state={draft.state} />
        {!editing && draft.text.trim() && (
          <button type="button" className="btn btn-ghost tp-edit" onClick={() => setEditing(true)}><Pencil size={14} /> Editar</button>
        )}
      </div>
      {editing ? (
        <GrowText
          label="Descrição em Markdown" className="tp-desc-edit" value={draft.text} maxLength={200_000}
          placeholder="Aceita Markdown: **negrito**, listas, - [ ] caixas…"
          onChange={(e) => draft.setText(e.target.value)}
          onBlur={(e) => {
            void draft.flush()
            if (!leftWindow(e) && !busy.current) setEditing(false)
          }}
          onPaste={(e) => hold(e.currentTarget, mdArea.onPaste(e, owner))}
          onDrop={(e) => hold(e.currentTarget, mdArea.onDrop(e, owner))}
          onDragOver={(e) => mdArea.onDragOver(e, owner)} onDragLeave={mdArea.onDragLeave}
          onKeyDown={(e) => {
            // As mesmas ajudas do editor de docs: listas, Tab, Ctrl+B / I / K.
            if (e.key !== 'Escape') return mdArea.onKeyDown(e)
            // Esc aqui termina a edição e guarda o texto; não fecha o painel.
            e.preventDefault()
            e.currentTarget.blur()
          }}
        />
      ) : draft.text.trim() ? (
        <div className="md tp-desc" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <button type="button" className="tp-desc-empty" onClick={() => setEditing(true)}>Adicionar descrição…</button>
      )}
    </section>
  )
}
