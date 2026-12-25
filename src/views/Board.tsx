import {
  closestCenter, DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors,
  type Active, type Announcements, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DropAnimation,
  type KeyboardCoordinateGetter, type Over, type UniqueIdentifier,
} from '@dnd-kit/core'
import {
  arrayMove, horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
  type SortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowDownWideNarrow, ArrowLeft, ArrowRight, ArrowUpToLine, CalendarClock, CalendarDays, Check, ListChecks, Maximize2, MoreHorizontal, Paperclip, Pencil, Plus, TextAlignStart, Trash2,
} from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject, type SyntheticEvent } from 'react'
import type { Status, Task } from '../../shared/types.ts'
import { useNet } from '../api.ts'
import { formatDate, formatDue, isOverdue } from '../dates.ts'
import { go } from '../router.ts'
import { moveBefore, type LocalTask, type SpaceStore, type TaskViewProps } from '../store.ts'
import { announce, BlockedBadge, ColorPicker, colorVar, Dialog, Field, IconButton, Menu, nextColor, PRIORITIES, RepeatMark, toast } from '../ui.tsx'
import { dueItems, taskActions } from './task-actions.tsx'
import { GrowText, InlineInput, isEnter, leftWindow, PriorityFlag, priorityItems, removeTask } from './TaskPanel.tsx'
import './Board.css'

// No dnd-kit, cartões usam o id numérico da tarefa; colunas usam "c<id>", para os dois nunca se confundirem.
const colId = (statusId: number) => `c${statusId}`
const isCol = (id: UniqueIdentifier): id is string => typeof id === 'string'
type DropData = { sortable?: { containerId: UniqueIdentifier } } | undefined
const listOf = (c: { data: { current?: unknown } } | undefined) => (c?.data.current as DropData)?.sortable?.containerId

/**
 * Primeiro a coluna, só pela posição horizontal; depois o cartão mais próximo dentro dela. Como colunas não mudam de
 * lugar enquanto um cartão é arrastado, mover o cartão não muda a resposta: é o que evita o vaivém sem fim entre
 * colunas. De quebra, a coluna inteira aceita o cartão, vazia ou abaixo do último.
 */
const collide: CollisionDetection = (args) => {
  const columns = args.droppableContainers.filter((c) => isCol(c.id))
  if (isCol(args.active.id)) return closestCenter({ ...args, droppableContainers: columns })
  const x = args.pointerCoordinates?.x ?? args.collisionRect.left + args.collisionRect.width / 2
  let column: UniqueIdentifier | null = null
  let best = Infinity
  for (const { id } of columns) {
    const rect = args.droppableRects.get(id)
    const distance = rect ? Math.max(rect.left - x, x - rect.right, 0) : Infinity
    if (distance < best) [best, column] = [distance, id]
  }
  if (column === null) return []
  const cards = args.droppableContainers.filter((c) => !isCol(c.id) && listOf(c) === column)
  return cards.length ? closestCenter({ ...args, droppableContainers: cards }) : [{ id: column }]
}

/** Setas: para cima e para baixo na mesma coluna; para os lados, só até a coluna vizinha (mesmo vazia). */
const keyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const { droppableContainers: all, droppableRects } = args.context
  const enabled = all.getEnabled()
  const columns = enabled.filter((c) => isCol(c.id))
  let allowed = columns
  if (!isCol(args.active)) {
    let target = listOf(all.get(args.active))
    const step = event.code === 'ArrowRight' ? 1 : event.code === 'ArrowLeft' ? -1 : 0
    if (step) {
      const left = (id: UniqueIdentifier) => droppableRects.get(id)?.left ?? 0
      const ids = columns.map((c) => c.id).sort((a, b) => left(a) - left(b))
      target = ids[ids.indexOf(target ?? '') + step]
    }
    allowed = enabled.filter((c) => !isCol(c.id) && listOf(c) === target)
    if (!allowed.length) allowed = columns.filter((c) => c.id === target)
  }
  // sortableKeyboardCoordinates só usa estes dois métodos da lista.
  const droppableContainers = { get: (id: UniqueIdentifier) => all.get(id), getEnabled: () => allowed } as typeof all
  return sortableKeyboardCoordinates(event, { ...args, context: { ...args.context, droppableContainers } })
}

const MOUSE = { activationConstraint: { distance: 5 } }
const TOUCH = { activationConstraint: { delay: 200, tolerance: 8 } }
// Enter abre o cartão; Espaço pega e solta.
const KEYBOARD = {
  coordinateGetter: keyboardCoordinates,
  keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter', 'Tab'] },
}
const AUTO_SCROLL = { acceleration: 5 }
const DROP: DropAnimation | null = matchMedia('(prefers-reduced-motion: reduce)').matches ? null : { duration: 160, easing: 'ease-out' }

/** Onde a tarefa ficaria: na coluna, antes de `beforeId` (null = no fim). */
type Place = { id: number; statusId: number; beforeId: number | null }
type Columns = Map<number, LocalTask[]>

/** Quantas tarefas a coluna concluída mostra de início, e quantas mais a cada "Mostrar N anteriores". */
const PAGE = 30
/** Na coluna concluída os cartões não abrem espaço para o que é arrastado: lá a ordem é a da conclusão. */
const noSort: SortingStrategy = () => null

/**
 * Os cartões de uma coluna. Na concluída a ordem é a da conclusão, a mais recente em cima; `arriving` é o cartão que o
 * arraste está trazendo de coluna não concluída (ainda sem data de conclusão): entra em cima, onde vai ficar ao ser solto.
 * Quem vem de outra coluna concluída mantém a data e, com ela, o lugar.
 */
function cardsOf(list: LocalTask[], status: Status, arriving?: number) {
  const cards = list.filter((t) => t.status_id === status.id)
  if (!status.done) return cards
  // Datas ISO: a ordem do texto é a do tempo. '~' vem depois de qualquer data.
  const key = (t: Task) => (t.id === arriving ? '~' : (t.done_at ?? ''))
  return cards.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0))
}

const columnOf = (columns: Columns, id: UniqueIdentifier) =>
  isCol(id) ? Number(id.slice(1)) : [...columns].find(([, list]) => list.some((t) => t.id === id))?.[0]

function dropPlace(columns: Columns, statuses: Status[], active: Active, over: Over | null): Place | null {
  const id = Number(active.id)
  const from = columnOf(columns, id)
  const to = over ? columnOf(columns, over.id) : from
  const ids = to === undefined ? undefined : columns.get(to)?.map((t) => t.id)
  if (from === undefined || to === undefined || !ids) return null
  // Coluna concluída: vale a ordem da conclusão, não o ponto onde o cartão foi solto. Quem chega entra em cima; quem
  // já é dela fica onde está.
  if (statuses.find((s) => s.id === to)?.done) return { id, statusId: to, beforeId: (from === to ? ids[ids.indexOf(id) + 1] : ids[0]) ?? null }
  let at = over ? ids.indexOf(Number(over.id)) : -1
  if (from === to) {
    const order = at < 0 ? ids : arrayMove(ids, ids.indexOf(id), at)
    return { id, statusId: to, beforeId: order[order.indexOf(id) + 1] ?? null }
  }
  if (at < 0) return { id, statusId: to, beforeId: null }
  const card = active.rect.current.translated
  if (card && card.top + card.height / 2 > over!.rect.top + over!.rect.height / 2) at++
  return { id, statusId: to, beforeId: ids[at] ?? null }
}

// Onde estava a rolagem horizontal de cada quadro (chave: id do espaço) e a vertical de cada coluna (chave: colId).
// Só na memória: vale ao trocar de aba ou de espaço e voltar, não ao recarregar a página.
const scrolls = new Map<UniqueIdentifier, number>()
function useKeepScroll(ref: RefObject<HTMLElement | null>, key: UniqueIdentifier, side: 'scrollLeft' | 'scrollTop') {
  // Layout, e não useEffect: na saída o elemento ainda está na página (fora dela a rolagem lê 0), e na entrada a
  // rolagem volta antes do primeiro desenho.
  useLayoutEffect(() => {
    const el = ref.current!
    const saved = scrolls.get(key)
    if (saved) el[side] = saved
    return () => void scrolls.set(key, el[side])
  }, [ref, key, side])
}

// O Quadro, a coluna e o cartão são memorizados: abrir o painel de uma tarefa (troca de rota), ou uma gravação entrar na
// fila e sair dela, não redesenha nenhum cartão. A store muda a cada alteração do espaço, e aí todos redesenham: é o que
// mantém certo o selo "bloqueada", que depende das outras tarefas.
// ponytail: cada alteração de tarefa ainda redesenha todos os cartões uma vez (medido com 600: cerca de 25 ms). Se pesar,
// o cartão deixa de receber a store: `blocked` vem pronto da coluna, e o menu do cartão lê a store só ao abrir.
export const Board = memo(function Board({ store, tasks, onTag, defaults, hides }: TaskViewProps) {
  const { statuses } = store.data
  const [activeId, setActiveId] = useState<UniqueIdentifier | null>(null)
  // Enquanto o cartão está em outra coluna, a cópia local é só o lugar dele, aplicado sobre os dados do momento.
  // Assim uma recarga no meio do arraste não quebra nada, e ao soltar a store repete exatamente a mesma conta.
  const [place, setPlace] = useState<Place | null>(null)
  const [newColumn, setNewColumn] = useState<string | null>(null)
  const board = useRef<HTMLDivElement>(null)
  useKeepScroll(board, store.spaceId, 'scrollLeft')

  const columns: Columns = useMemo(() => {
    const list = place ? moveBefore(tasks, place.id, place.beforeId, { status_id: place.statusId }) : tasks
    const moved = place && tasks.find((t) => t.id === place.id)
    const arriving = moved && moved.status_id !== place.statusId && !moved.done_at ? place.id : undefined
    return new Map(statuses.map((s) => [s.id, cardsOf(list, s, arriving)]))
  }, [statuses, tasks, place])

  const sensors = useSensors(useSensor(MouseSensor, MOUSE), useSensor(TouchSensor, TOUCH), useSensor(KeyboardSensor, KEYBOARD))
  const reset = () => {
    setActiveId(null)
    setPlace(null)
  }

  function onDragOver({ active, over }: DragOverEvent) {
    if (isCol(active.id)) return
    const next = dropPlace(columns, statuses, active, over)
    // Dentro da coluna quem abre espaço é o próprio sortable.
    if (next && next.statusId !== columnOf(columns, active.id)) setPlace(next)
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    reset()
    if (isCol(active.id)) {
      const from = statuses.findIndex((s) => colId(s.id) === active.id)
      const to = statuses.findIndex((s) => colId(s.id) === over?.id)
      if (from < 0 || to < 0 || from === to) return
      return void store.moveStatus(statuses[from]!.id, arrayMove(statuses, from, to)[to + 1]?.id ?? null)
    }
    const next = dropPlace(columns, statuses, active, over)
    if (!next) return
    const column = tasks.filter((t) => t.status_id === next.statusId)
    const at = column.findIndex((t) => t.id === next.id)
    // Coluna concluída: quem já é dela não muda de lugar. Quem chega vai para o fim da ordem manual, como ao concluir
    // pelo menu, e aparece em cima pela data de conclusão.
    if (statuses.find((s) => s.id === next.statusId)?.done) {
      if (at < 0) void store.moveTask(next.id, next.statusId, null)
      return
    }
    if (at >= 0 && (column[at + 1]?.id ?? null) === next.beforeId) return
    void store.moveTask(next.id, next.statusId, next.beforeId)
  }

  const nameOf = (id: UniqueIdentifier) =>
    (isCol(id) ? statuses.find((s) => colId(s.id) === id)?.name : tasks.find((t) => t.id === id)?.title) ?? 'Item'
  function whereIs(active: Active, over: Over | null) {
    if (isCol(active.id)) {
      const at = statuses.findIndex((s) => colId(s.id) === over?.id)
      return at < 0 ? '' : `posição ${at + 1} de ${statuses.length}`
    }
    const to = dropPlace(columns, statuses, active, over)
    if (!to) return ''
    const others = columns.get(to.statusId)!.filter((t) => t.id !== to.id)
    const at = to.beforeId === null ? others.length : others.findIndex((t) => t.id === to.beforeId)
    return `${nameOf(colId(to.statusId))}, posição ${at + 1} de ${others.length + 1}`
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Você pegou ${nameOf(active.id)}.`,
    onDragOver: ({ active, over }) => whereIs(active, over),
    onDragEnd: ({ active, over }) => `Você soltou ${nameOf(active.id)}. ${whereIs(active, over)}`,
    onDragCancel: ({ active }) => `Arraste cancelado. ${nameOf(active.id)} voltou ao lugar.`,
  }

  async function createColumn(name: string | null) {
    setNewColumn(null)
    if (!name) return
    if (!(await store.createStatus({ name, color: nextColor(statuses.length) }))) return setNewColumn(name)
    requestAnimationFrame(() => board.current?.scrollTo({ left: board.current.scrollWidth }))
  }

  /**
   * Setas levam o foco de cartão em cartão: para cima e para baixo na coluna; para os lados, ao cartão da mesma posição
   * na coluna vizinha (o último, se ela for mais curta; coluna vazia é pulada). Com um cartão pego (Espaço), as setas
   * são do dnd-kit. Só vale com o foco no título de um cartão: campos de texto e menus ficam de fora.
   */
  function onArrow(e: KeyboardEvent<HTMLDivElement>) {
    const from = e.target as HTMLElement
    const [across, down] = [{ ArrowLeft: -1, ArrowRight: 1 }[e.key], { ArrowUp: -1, ArrowDown: 1 }[e.key]]
    if (activeId !== null || (!across && !down) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (!from.matches('.bd-list > .bd-card > .bd-title')) return
    // Sem isto a seta também rolaria a lista.
    e.preventDefault()
    const lists = [...e.currentTarget.querySelectorAll('.bd-list')].map((l) => [...l.querySelectorAll<HTMLElement>('.bd-title')])
    const col = lists.findIndex((l) => l.includes(from))
    const row = lists[col]!.indexOf(from)
    let next = down ? lists[col]![row + down] : undefined
    for (let c = col + (across ?? 0); across && !next && lists[c]; c += across) next = lists[c]![Math.min(row, lists[c]!.length - 1)]
    next?.focus()
  }

  const activeTask = tasks.find((t) => t.id === activeId)
  const activeStatus = statuses.find((s) => colId(s.id) === activeId)

  return (
    <DndContext
      sensors={sensors} collisionDetection={collide} autoScroll={AUTO_SCROLL}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: 'Para mover, aperte Espaço, use as setas e aperte Espaço de novo para soltar. Esc cancela.',
        },
      }}
      onDragStart={({ active }) => setActiveId(active.id)} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={reset}
    >
      <div ref={board} className={activeId === null ? 'bd' : 'bd bd-dragging'} onKeyDown={onArrow}>
        <SortableContext items={statuses.map((s) => colId(s.id))} strategy={horizontalListSortingStrategy}>
          {statuses.map((s, i) => <Column key={s.id} store={store} status={s} index={i} tasks={columns.get(s.id)!} keep={place?.id} onTag={onTag} defaults={defaults} hides={hides} />)}
        </SortableContext>
        <div className="bd-new">
          {newColumn === null ? (
            <button type="button" className="btn btn-ghost" onClick={() => setNewColumn('')}><Plus size={16} /> Nova coluna</button>
          ) : (
            <InlineInput label="Nome da nova coluna" placeholder="Nome da coluna" value={newColumn} maxLength={60} onDone={createColumn} />
          )}
        </div>
      </div>
      <DragOverlay dropAnimation={DROP}>
        {activeTask ? (
          <div className="bd-card bd-lift">
            {canCheck(store, activeTask) && <span className="bd-check" />}
            <span className="bd-title"><span>{activeTask.title}</span></span>
            <CardInfo task={activeTask} status={statuses.find((s) => s.id === activeTask.status_id)} blocked={isBlocked(store, activeTask)} />
          </div>
        ) : activeStatus ? (
          <div className="bd-col bd-lift" data-done={activeStatus.done || undefined}>
            <div className="bd-col-head"><StatusName status={activeStatus} /></div>
            <div className="bd-list">
              {/* Só o que cabe na tela: é a sombra de uma coluna em movimento. */}
              {columns.get(activeStatus.id)!.slice(0, 20).map((t) => (
                <div key={t.id} className="bd-card">
                  <span className="bd-title"><span>{t.title}</span></span>
                  <CardInfo task={t} status={activeStatus} blocked={isBlocked(store, t)} />
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
})

const StatusName = ({ status }: { status: Status }) => (
  <span className="status" style={colorVar(status.color)}><span>{status.name}</span></span>
)

const Column = memo(function Column({ store, status, index, tasks, keep, onTag, defaults, hides }: {
  store: SpaceStore; status: Status; index: number; tasks: LocalTask[]; keep?: number
} & Pick<TaskViewProps, 'onTag' | 'defaults' | 'hides'>) {
  const { statuses } = store.data
  const [renaming, setRenaming] = useState(false)
  const [removing, setRemoving] = useState(false)
  /** Texto da nova tarefa; null = campo fechado. */
  const [draft, setDraft] = useState<string | null>(null)
  /** Coluna concluída: só as últimas ficam na tela; o botão no fim da lista abre mais um tanto. O contador segue com o total. */
  const [limit, setLimit] = useState(PAGE)
  // O cartão que está sendo arrastado fica na tela mesmo além do limite: desmontá-lo no meio cancelaria o arraste.
  const shown = status.done ? tasks.filter((t, i) => i < limit || t.id === keep) : tasks
  /** A coluna inteira: com filtro ligado, `tasks` são só as que aparecem. */
  const total = store.data.tasks.filter((t) => t.status_id === status.id).length
  const more = Math.min(PAGE, tasks.length - shown.length)
  const list = useRef<HTMLUListElement>(null)
  useKeepScroll(list, colId(status.id), 'scrollTop')
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: colId(status.id),
    attributes: { roleDescription: 'coluna' },
  })

  // A tarefa recém-criada entra no fim (na coluna concluída, em cima): mantém esse lado à vista.
  const composing = draft !== null
  useEffect(() => {
    if (composing) list.current!.scrollTop = status.done ? 0 : list.current!.scrollHeight
  }, [composing, tasks.length, status.done])

  async function create(next: string | null) {
    const title = draft?.trim()
    setDraft(next)
    // Recusada: devolve o texto ao campo, sem apagar o que já foi digitado depois.
    if (!title) return
    const saved = await store.createTask({ ...defaults, status_id: status.id, title })
    if (!saved) setDraft((d) => (d?.trim() ? `${title} ${d}` : title))
    else if (hides(saved)) toast(`Criada em ${status.name}. O filtro pode estar escondendo ela.`)
  }

  /** Vale para a coluna inteira, e não só para o que o filtro mostra. Depois de ordenar, arrastar continua livre. */
  function sort(by: 'prazo' | 'prioridade') {
    const due = (a: Task, b: Task) => (a.due_date ?? '9999-99').localeCompare(b.due_date ?? '9999-99')
    const urgent = (a: Task, b: Task) => b.priority - a.priority
    const [first, then] = by === 'prazo' ? [due, urgent] : [urgent, due]
    const sorted = store.data.tasks.filter((t) => t.status_id === status.id).sort((a, b) => first(a, b) || then(a, b))
    void store.orderColumn(status.id, sorted.map((t) => t.id), `Coluna ordenada por ${by}`)
  }

  /**
   * A store mostra "Coluna excluída", com "Desfazer" se ela estava vazia. O foco estava no menu da coluna, ou na
   * janela que acabou de fechar, e iria para o começo da página: vai para o nome da coluna vizinha.
   */
  function removeTo(moveTo: number | null) {
    const column = list.current!.closest('section')!
    const name = (el: Element | null) => el?.querySelector<HTMLElement>('h2 button')
    const near = name(column.nextElementSibling) ?? name(column.previousElementSibling)
    void store.removeStatus(status.id, moveTo)
    requestAnimationFrame(() => near?.focus())
  }
  // Coluna vazia sai sem pergunta. Com tarefas, a janela pergunta para onde elas vão.
  const remove = () => (total ? setRemoving(true) : removeTo(null))

  return (
    <section
      ref={setNodeRef} className={isDragging ? 'bd-col bd-gap' : 'bd-col'} aria-label={status.name} data-done={status.done || undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <header className="bd-col-head" {...(renaming ? {} : listeners)}>
        <h2>
          {renaming ? (
            <InlineInput
              label="Nome da coluna" value={status.name} maxLength={60}
              onDone={(name) => {
                setRenaming(false)
                if (name && name !== status.name) void store.updateStatus(status.id, { name })
              }}
            />
          ) : (
            <button
              ref={setActivatorNodeRef} type="button" {...attributes} title="Arraste para mover; clique duas vezes para renomear"
              onDoubleClick={() => setRenaming(true)}
              // detail 0 = veio do teclado (Enter).
              onClick={(e) => { if (e.detail === 0) setRenaming(true) }}
              onKeyUp={noSpaceClick}
            >
              <StatusName status={status} />
            </button>
          )}
        </h2>
        <span className="bd-count num">{tasks.length}<span className="sr-only">{tasks.length === 1 ? ' tarefa' : ' tarefas'}</span></span>
        <span className="bd-actions" {...noDrag}>
          <IconButton label={`Nova tarefa em ${status.name}`} onClick={() => setDraft((d) => d ?? '')}><Plus size={16} /></IconButton>
          <Menu
            label={`Opções da coluna ${status.name}`}
            trigger={<MoreHorizontal size={16} />}
            extra={() => (
              <div className="bd-colors"><ColorPicker value={status.color} onChange={(color) => void store.updateStatus(status.id, { color })} /></div>
            )}
            items={[
              { label: 'Renomear', icon: <Pencil size={16} />, onSelect: () => setRenaming(true) },
              { label: 'Tarefas aqui contam como concluídas', checked: status.done, onSelect: () => void store.updateStatus(status.id, { done: !status.done }) },
              'separator',
              // Na coluna concluída a ordem é sempre a da conclusão.
              { label: 'Ordenar por prazo', icon: <CalendarClock size={16} />, disabled: status.done || total < 2, onSelect: () => sort('prazo') },
              { label: 'Ordenar por prioridade', icon: <ArrowDownWideNarrow size={16} />, disabled: status.done || total < 2, onSelect: () => sort('prioridade') },
              'separator',
              { label: 'Mover para a esquerda', icon: <ArrowLeft size={16} />, disabled: index === 0, onSelect: () => void store.moveStatus(status.id, statuses[index - 1]!.id) },
              { label: 'Mover para a direita', icon: <ArrowRight size={16} />, disabled: index === statuses.length - 1, onSelect: () => void store.moveStatus(status.id, statuses[index + 2]?.id ?? null) },
              'separator',
              { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, disabled: statuses.length === 1, onSelect: remove },
            ]}
          />
        </span>
      </header>

      <SortableContext id={colId(status.id)} items={shown} strategy={status.done ? noSort : verticalListSortingStrategy}>
        <ul ref={list} className="bd-list">
          {shown.map((t) => <Card key={t.id} store={store} task={t} status={status} onTag={onTag} />)}
          {more > 0 && (
            <li className="bd-more">
              <button
                type="button" className="btn btn-ghost"
                onClick={() => {
                  setLimit(limit + PAGE)
                  // O botão desce ou some: o foco segue para o primeiro cartão que apareceu.
                  requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>('.bd-title')[limit]?.focus())
                }}
              >
                {more === 1 ? 'Mostrar 1 anterior' : `Mostrar ${more} anteriores`}
              </button>
            </li>
          )}
        </ul>
      </SortableContext>

      {draft === null ? (
        <button type="button" className="btn btn-ghost bd-add" onClick={() => setDraft('')}><Plus size={16} /> Adicionar tarefa</button>
      ) : (
        <GrowText
          label={`Nova tarefa em ${status.name}`} className="bd-card bd-composer" placeholder="Nome da tarefa" value={draft}
          maxLength={500} autoFocus enterKeyHint="enter"
          onChange={(e) => setDraft(e.target.value.replace(/\s*\n\s*/g, ' '))}
          onBlur={(e) => { if (!leftWindow(e)) void create(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              const column = e.currentTarget.closest('section')
              setDraft(null)
              requestAnimationFrame(() => column?.querySelector<HTMLElement>('.bd-add')?.focus())
            } else if (isEnter(e)) {
              e.preventDefault()
              void create('')
            }
          }}
        />
      )}
      {removing && <RemoveColumn store={store} status={status} index={index} count={total} onClose={() => setRemoving(false)} onRemove={removeTo} />}
    </section>
  )
})

function RemoveColumn({ store, status, index, count, onClose, onRemove }: {
  store: SpaceStore; status: Status; index: number; count: number; onClose: () => void; onRemove: (moveTo: number) => void
}) {
  const { statuses } = store.data
  const others = statuses.filter((s) => s.id !== status.id)
  const [target, setTarget] = useState((statuses[index + 1] ?? statuses[index - 1])?.id)
  return (
    <Dialog title={`Excluir "${status.name}"?`} onClose={onClose}>
      <Field label={count === 1 ? 'Mover a tarefa desta coluna para' : `Mover as ${count} tarefas desta coluna para`}>
        <select className="input" value={target} onChange={(e) => setTarget(Number(e.target.value))}>
          {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      <footer className="dialog-foot">
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
        <button
          type="button" className="btn btn-danger" disabled={!target}
          onClick={() => {
            onClose()
            onRemove(target!)
          }}
        >
          Mover e excluir
        </button>
      </footer>
    </Dialog>
  )
}

// Botões dentro de algo arrastável: o toque neles não começa um arraste.
const stop = (e: SyntheticEvent) => e.stopPropagation()
// No teclado só Espaço e Enter pegam o cartão: o resto segue viagem, para os atalhos do app (N, /, 1 a 4, ?) valerem aqui.
const noDrag = { onMouseDown: stop, onTouchStart: stop, onKeyDown: (e: KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation() } }
/** O Espaço que pega ou solta não pode virar também um clique ao subir a tecla. */
const noSpaceClick = (e: KeyboardEvent) => { if (e.key === ' ') e.preventDefault() }

/** A palavra do cartão ainda não gravado. Componente à parte: só ele ouve a rede, não todos os cartões. */
const Sending = () => <span className="bd-meta"><span>{useNet((n) => n.offline) ? 'sem conexão' : 'enviando'}</span></span>

const Card = memo(function Card({ store, task, status, onTag }: { store: SpaceStore; task: LocalTask; status: Status; onTag: (tag: string) => void }) {
  // Ainda não gravado (id provisório): não abre, não tem menu, não é arrastado nem serve de alvo.
  const { pending } = task
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: task.id,
    // Os dois: só `true` desligaria o arraste, e o cartão seguiria sendo alvo.
    disabled: { draggable: pending, droppable: pending },
    attributes: { roleDescription: 'cartão' },
  })
  return (
    <li
      ref={setNodeRef} className={`bd-card${isDragging ? ' bd-gap' : ''}${pending ? ' bd-pending' : ''}`} {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onClick={pending ? undefined : () => openTask(store, task)}
    >
      <button ref={setActivatorNodeRef} type="button" className="bd-title" data-task={task.id} {...attributes} onKeyUp={noSpaceClick}>
        <span>{task.title}</span>
      </button>
      {/* Depois do título no código, para o Tab e as setas passarem primeiro por ele; na tela fica à esquerda. */}
      {!pending && canCheck(store, task) && (
        <button
          type="button" className="bd-check" aria-label={`Concluir ${task.title}`} title="Concluir" {...noDrag}
          onClick={(e) => {
            e.stopPropagation()
            complete(store, task, e.currentTarget)
          }}
        >
          <Check size={12} aria-hidden />
        </button>
      )}
      {pending && <Sending />}
      <CardInfo task={task} status={status} blocked={isBlocked(store, task)} onTag={pending ? undefined : onTag} />
      {!pending && <CardMenu store={store} task={task} status={status} />}
    </li>
  )
})

/** O círculo de concluir: só em coluna não concluída, e se há uma concluída para onde levar. */
const canCheck = (store: SpaceStore, task: Task) =>
  store.data.statuses.some((s) => s.done) && !store.data.statuses.find((s) => s.id === task.status_id)?.done
/** Conclui pelo círculo. O cartão sai da coluna: o foco passa para o vizinho, para seguir a lista. */
function complete(store: SpaceStore, task: Task, from: HTMLElement) {
  const card = from.closest('.bd-card')
  // Sem vizinho, o "Adicionar tarefa" da coluna.
  const near = (card?.nextElementSibling ?? card?.previousElementSibling)?.querySelector<HTMLElement>('.bd-title')
    ?? card?.closest('section')?.querySelector<HTMLElement>('.bd-add')
  void store.moveTask(task.id, store.data.statuses.find((s) => s.done)!.id, null)
  requestAnimationFrame(() => near?.focus({ preventScroll: true }))
}

const openTask = (store: SpaceStore, task: Task) => go({ spaceId: store.spaceId, tab: 'quadro', itemId: task.id })
/** O selo "bloqueada" do cartão. Na coluna concluída ele não aparece: a tarefa já foi feita, não espera mais nada. */
const isBlocked = (store: SpaceStore, task: Task) => !store.data.statuses.find((s) => s.id === task.status_id)?.done && store.isBlocked(task)

// Memorizados: durante o arraste o dnd-kit redesenha a casca de todos os cartões, mas não o conteúdo.
// Com `onTag`, cada etiqueta é um botão que liga o filtro dela (e desliga, se já estava ligado).
// `blocked` vem de fora (isBlocked): depende das outras tarefas, e aqui só a própria tarefa refaz o desenho.
const CardInfo = memo(function CardInfo({ task, status, blocked, onTag }: {
  task: Task; status: Status | undefined; blocked: boolean; onTag?: (tag: string) => void
}) {
  const { start_date: start, due_date: due, subtasks } = task
  const late = isOverdue(task, status)
  const done = subtasks.filter((s) => s.done).length
  const priority = PRIORITIES.find((p) => p.value === task.priority)!.label
  const hasText = task.description.trim() !== ''
  const attached = task.files === 1 ? '1 anexo' : `${task.files} anexos`
  return (
    <>
      {task.tags.length > 0 && (
        <span className="bd-tags">
          {task.tags.map((t) => onTag ? (
            // noDrag e o stop do clique: a etiqueta não começa arraste nem abre a tarefa.
            <button
              key={t} type="button" className="tag" title={`Filtrar por ${t}`} aria-label={`Filtrar por ${t}`} {...noDrag}
              onClick={(e) => { e.stopPropagation(); onTag(t) }}
            >
              <span>{t}</span>
            </button>
          ) : (
            <span key={t} className="tag"><span>{t}</span></span>
          ))}
        </span>
      )}
      {(blocked || task.priority > 0 || start || due || subtasks.length > 0 || hasText || task.files > 0) && (
        <span className="bd-meta">
          {blocked && <BlockedBadge />}
          {task.priority > 0 && (
            <span title={`Prioridade: ${priority}`}><PriorityFlag value={task.priority} /><span className="sr-only">Prioridade: </span>{priority}</span>
          )}
          {(start || due) && (
            <span className={late ? 'bd-late' : undefined} title={late ? 'Atrasada' : due ? 'Prazo' : 'Início'}>
              <CalendarDays size={14} aria-hidden />
              {late ? <span>Atrasada ·</span> : due && <span className="sr-only">Prazo: </span>}
              {!due ? `Início ${formatDate(start!)}` : start && start !== due ? `${formatDate(start)} – ${formatDue(due)}` : formatDue(due)}
              <RepeatMark repeat={task.repeat} />
            </span>
          )}
          {subtasks.length > 0 && (
            <span className="num" title="Subtarefas feitas"><ListChecks size={14} aria-hidden /><span className="sr-only">Subtarefas: </span>{done}/{subtasks.length}</span>
          )}
          {hasText && <span title="Tem descrição"><TextAlignStart size={14} aria-hidden /><span className="sr-only">Tem descrição</span></span>}
          {/* role="img": sem papel, o leitor de tela ignoraria o rótulo e leria só o número. */}
          {task.files > 0 && <span className="num" role="img" aria-label={attached} title={attached}><Paperclip size={14} aria-hidden />{task.files}</span>}
        </span>
      )}
    </>
  )
})

/** Mover pelo menu: o foco segue o cartão até o lugar novo e o leitor de tela ouve onde ele ficou. `top` = no topo; senão, no fim. */
function moveByMenu(store: SpaceStore, task: Task, to: Status, top = false) {
  const others = store.data.tasks.filter((t) => t.status_id === to.id && t.id !== task.id)
  // O menu acabou de devolver o foco ao seu botão: se ele mostra o contorno, a pessoa está no teclado e a tela rola
  // atrás do cartão. Com mouse ou dedo ela fica onde está, para dar para seguir movendo os cartões vizinhos.
  const keyboard = document.activeElement?.matches(':focus-visible')
  void store.moveTask(task.id, to.id, top ? (others[0]?.id ?? null) : null)
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(`button[data-task="${task.id}"]`)?.focus({ preventScroll: !keyboard })
    // Depois do foco: a mudança de foco cortaria um anúncio feito antes dela.
    // Na coluna concluída o lugar é o da data de conclusão, não o fim: o anúncio não diz posição.
    announce(`${task.title} movida para ${to.name}${to.done ? '' : `, posição ${top ? 1 : others.length + 1} de ${others.length + 1}`}`)
  })
}

const CardMenu = memo(function CardMenu({ store, task, status }: { store: SpaceStore; task: Task; status: Status }) {
  const { statuses, tasks } = store.data
  return (
    <span className="bd-card-menu" {...noDrag}>
      <Menu
        label={`Opções de ${task.title}`} title="Opções"
        trigger={<MoreHorizontal size={16} />}
        items={[
          { label: 'Abrir', icon: <Maximize2 size={16} />, onSelect: () => openTask(store, task) },
          'separator',
          ...priorityItems(task, store),
          'separator',
          dueItems(store, task),
          'separator',
          {
            label: 'Mover para o topo', icon: <ArrowUpToLine size={16} />,
            // Na coluna concluída a ordem é a da conclusão: não há topo para onde mover.
            disabled: status.done || tasks.find((t) => t.status_id === status.id)?.id === task.id,
            onSelect: () => moveByMenu(store, task, status, true),
          },
          ...statuses.filter((s) => s.id !== status.id).map((s) => ({
            label: `Mover para ${s.name}`,
            icon: <span className="dot" style={colorVar(s.color)} />,
            onSelect: () => moveByMenu(store, task, s),
          })),
          'separator',
          ...taskActions(store, task),
          'separator',
          { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, onSelect: () => removeTask(task, store) },
        ]}
      />
    </span>
  )
})
