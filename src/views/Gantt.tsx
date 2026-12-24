import { ArrowLeft, ArrowRight, CalendarPlus, Check, ChevronRight, CircleAlert, SquareKanban } from 'lucide-react'
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent,
} from 'react'
import { PALETTE, type Status, type Task } from '../../shared/types.ts'
import { addDays, formatDate, fromDay, isOverdue, toDay, today } from '../dates.ts'
import {
  diffDates, dragPatch, headerSegments, taskSpan, timeRange, weekday,
  type Dates, type DragMode, type Segment, type Span, type Zoom,
} from '../gantt-math.ts'
import { go, href } from '../router.ts'
import type { SpaceStore } from '../store.ts'
import { colorVar, EmptyState, recall, remember } from '../ui.tsx'
import './Gantt.css'

const ZOOMS: { value: Zoom; label: string; px: number }[] = [
  { value: 'day', label: 'Dia', px: 40 },
  { value: 'week', label: 'Semana', px: 16 },
  { value: 'month', label: 'Mês', px: 5 },
]
const ZOOM_KEY = 'gantt-zoom'
const DRAG_THRESHOLD = 4
const SCROLL_EDGE = 40

/** O que as linhas usam da grade. Nunca muda de identidade, para as linhas memorizadas não redesenharem. */
type View = {
  /** Dia (com fração) sob essa posição da tela, preso à parte visível da grade. */
  dayAt: (clientX: number) => number
  /** Rola um passo se o ponteiro estiver na borda para a qual foi arrastado. */
  autoScroll: (clientX: number, moved: number) => boolean
  reveal: (day: number) => void
  save: (id: number, patch: Partial<Dates>) => void
  open: (id: number) => void
  announce: (text: string) => void
}
type RowProps = { task: Task; status: Status | undefined; start: number; end: number; px: number; view: View }

function describe({ start_date: s, due_date: d }: Dates): string {
  if (s && d) return s === d ? `${formatDate(s)} (1 dia)` : `${formatDate(s)} a ${formatDate(d)} (${toDay(d) - toDay(s) + 1} dias)`
  return d ? `Prazo ${formatDate(d)}` : s ? `Início ${formatDate(s)}` : 'Sem data'
}

export function Gantt({ store }: { store: SpaceStore }) {
  const { tasks, statuses } = store.data
  const byStatus = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses])
  const { dated, undated } = useMemo(() => {
    const withSpan = tasks.flatMap((task) => {
      const span = taskSpan(task)
      return span ? [{ task, span }] : []
    })
    withSpan.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end)
    return {
      dated: withSpan,
      undated: tasks.filter((t) => !t.start_date && !t.due_date && !byStatus.get(t.status_id)?.done),
    }
  }, [tasks, byStatus])

  if (!dated.length && !undated.length) {
    return (
      <EmptyState icon={<SquareKanban size={24} />} title={tasks.length ? 'Nada para mostrar no Gantt' : 'Nenhuma tarefa neste espaço'}>
        <p>
          {tasks.length
            ? 'As tarefas concluídas sem data ficam só no quadro.'
            : 'Crie tarefas no quadro. Elas aparecem aqui para você planejar as datas.'}
        </p>
        <a className="btn btn-primary" href={href({ spaceId: store.spaceId, tab: 'quadro' })}>Ir para o quadro</a>
      </EmptyState>
    )
  }
  return <Chart store={store} byStatus={byStatus} dated={dated} undated={undated} />
}

function Chart({ store, byStatus, dated, undated }: {
  store: SpaceStore; byStatus: Map<number, Status>; dated: { task: Task; span: Span }[]; undated: Task[]
}) {
  const [zoom, setZoom] = useState<Zoom>(() => ZOOMS.find((z) => z.value === recall(ZOOM_KEY))?.value ?? 'week')
  const px = ZOOMS.find((z) => z.value === zoom)!.px
  const now = toDay(today())
  /** Dia que fica no centro ao trocar o zoom. */
  const [center, setCenter] = useState(now)
  const [width, setWidth] = useState(0)
  const [open, setOpen] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  const corner = useRef<HTMLDivElement>(null)
  const live = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const measure = () => setWidth(box.current!.clientWidth - corner.current!.offsetWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])

  // No mesmo zoom a faixa só cresce: se encolhesse, a tela pularia ao mover a primeira tarefa.
  const drawn = useRef<(Span & { zoom: Zoom }) | null>(null)
  const wanted = useMemo(() => timeRange(dated.map((d) => d.span), now, px, width, center), [dated, now, px, width, center])
  const kept = drawn.current?.zoom === zoom ? drawn.current : wanted
  const start = Math.min(wanted.start, kept.start)
  const end = Math.max(wanted.end, kept.end)

  const latest = useRef({ store, start, px, now })
  useLayoutEffect(() => {
    latest.current = { store, start, px, now }
  })

  useLayoutEffect(() => {
    if (!width) return
    const el = box.current!
    const before = drawn.current
    drawn.current = { zoom, start, end }
    if (!before) el.scrollLeft = (now - start) * px - width / 4
    else if (before.zoom !== zoom) el.scrollLeft = (center - start) * px - width / 2
    else if (start < before.start) el.scrollLeft += (before.start - start) * px
  }, [width, zoom, start, end, px, center, now])

  const edited = useRef<number | null>(null)
  const view = useMemo<View>(() => {
    const lane = () => {
      const el = box.current!
      const left = el.getBoundingClientRect().left + corner.current!.offsetWidth
      return { el, left, right: el.getBoundingClientRect().left + el.clientWidth }
    }
    return {
      dayAt: (clientX) => {
        const { el, left, right } = lane()
        const x = Math.max(left, Math.min(right - 1, clientX))
        return latest.current.start + (x - left + el.scrollLeft) / latest.current.px
      },
      autoScroll: (clientX, moved) => {
        const { el, left, right } = lane()
        const past = moved < 0 ? Math.min(0, clientX - left - SCROLL_EDGE) : Math.max(0, clientX - right + SCROLL_EDGE)
        if (!past) return false
        const before = el.scrollLeft
        el.scrollLeft += Math.sign(past) * Math.min(18, 1 + Math.abs(past) / 4)
        return el.scrollLeft !== before
      },
      reveal: (day) => {
        const { el, left, right } = lane()
        const x = (day - latest.current.start) * latest.current.px
        if (x < el.scrollLeft || x + latest.current.px > el.scrollLeft + right - left) el.scrollLeft = x - (right - left) / 4
      },
      save: (id, patch) => {
        if (!Object.keys(patch).length) return
        edited.current = id
        void latest.current.store.updateTask(id, patch)
      },
      open: (id) => go({ spaceId: latest.current.store.spaceId, tab: 'gantt', itemId: id }),
      announce: (text) => {
        live.current!.textContent = text
      },
    }
  }, [])

  // Mudar a data reordena as linhas: mantém a tarefa editada à vista (e o foco nela, se a linha dela foi trocada).
  useLayoutEffect(() => {
    const row = dated.find((d) => d.task.id === edited.current)
    edited.current = null
    if (!row) return
    const bar = document.getElementById(`gantt-${row.task.id}`)
    const el = box.current!
    const left = el.scrollLeft
    if (document.activeElement === document.body) bar?.focus({ preventScroll: true })
    bar?.scrollIntoView({ block: 'nearest' })
    // Na horizontal só rola se a barra inteira tiver ficado fora da tela.
    el.scrollLeft = left
    const { start, px } = latest.current
    const x = (day: number) => (day - start) * px - left
    if (x(row.span.end + 1) <= 0 || x(row.span.start) >= el.clientWidth - corner.current!.offsetWidth) view.reveal(row.span.start)
  }, [dated, view])

  function changeZoom(next: Zoom) {
    setCenter(start + (box.current!.scrollLeft + width / 2) / px)
    setZoom(next)
    remember(ZOOM_KEY, next)
  }
  function goToday() {
    box.current!.scrollTo({
      left: (now - start) * px - width / 4,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }

  const row = { start, end, px, view }
  const vars = {
    '--px': `${px}px`,
    '--lane': `${(end - start + 1) * px}px`,
    '--monday': `${-weekday(start) * px}px`,
    '--today': `${(now - start + 0.5) * px}px`,
  } as CSSProperties
  return (
    <section className="gantt" data-zoom={zoom} aria-label="Gantt">
      <div className="gantt-tools">
        <div className="segments" role="radiogroup" aria-label="Zoom">
          {ZOOMS.map((z) => (
            <label key={z.value}>
              <input type="radio" name="gantt-zoom" className="sr-only" checked={zoom === z.value} onChange={() => changeZoom(z.value)} />
              {z.label}
            </label>
          ))}
        </div>
        <button type="button" className="btn" onClick={goToday}>Hoje</button>
        <ul className="gantt-legend" aria-label="Colunas">
          {store.data.statuses.map((s) => <li key={s.id}><span className="status" style={colorVar(s.color)}><span>{s.name}</span></span></li>)}
        </ul>
      </div>
      <p id="gantt-help" className="sr-only">
        Setas para os lados movem 1 dia. Shift com as setas muda a duração. Enter abre a tarefa.
      </p>
      <div ref={live} className="sr-only" role="status" />

      <div ref={box} className="gantt-scroll">
        <div className="gantt-canvas" style={vars}>
          <div className="gantt-head">
            <div ref={corner} className="gantt-corner">Tarefa</div>
            <Header start={start} end={end} zoom={zoom} now={now} />
          </div>
          <Grid start={start} end={end} zoom={zoom} />
          {width > 0 && (
            <>
              <ul className="gantt-rows" aria-label="Tarefas com data">
                {dated.map(({ task }) => (
                  <TaskRow key={task.id} task={task} status={byStatus.get(task.status_id)} {...row} />
                ))}
              </ul>
              {undated.length > 0 && (
                <>
                  <div className="gantt-row gantt-group">
                    <div className="gantt-name">
                      <button type="button" className="gantt-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
                        <ChevronRight size={16} aria-hidden />
                        Sem data <span className="muted num">{undated.length}</span>
                      </button>
                    </div>
                    <div className="gantt-lane">
                      {open && (
                        <>
                          <span className="gantt-hint">Clique em um dia ou arraste para agendar</span>
                          <span className="gantt-hint gantt-touch">Toque na tarefa para agendar</span>
                        </>
                      )}
                    </div>
                  </div>
                  {open && (
                    <ul className="gantt-rows" aria-label="Tarefas sem data">
                      {undated.map((task) => (
                        <UndatedRow key={task.id} task={task} status={byStatus.get(task.status_id)} {...row} />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  )
}

const Header = memo(function Header({ start, end, zoom, now }: Span & { zoom: Zoom; now: number }) {
  const { major, minor } = headerSegments({ start, end }, zoom)
  const cell = (s: Segment, className: string) => (
    <span key={s.day} className={className} style={{ '--days': s.days } as CSSProperties}><span>{s.label}</span></span>
  )
  // O fim de semana não precisa de classe: é a faixa de fundo de .gantt-minor, a mesma da grade.
  const minorClass = (s: Segment) => (now >= s.day && now < s.day + s.days ? 'gantt-cell now' : 'gantt-cell')
  return (
    <div className="gantt-dates num" aria-hidden>
      <div className="gantt-major">{major.map((s) => cell(s, 'gantt-cell'))}</div>
      <div className="gantt-minor">{minor.map((s) => cell(s, minorClass(s)))}</div>
    </div>
  )
})

/** Fundo único para todas as linhas: dias, semanas e fins de semana são gradientes; só as viradas de mês/ano são elementos. */
const Grid = memo(function Grid({ start, end, zoom }: Span & { zoom: Zoom }) {
  const { major, minor } = headerSegments({ start, end }, zoom)
  return (
    <div className="gantt-grid" aria-hidden>
      {(zoom === 'month' ? minor : major).slice(1).map((s) => (
        <i key={s.day} style={{ left: `calc(var(--px) * ${s.day - start})` }} />
      ))}
      <b />
    </div>
  )
})

/**
 * Acompanha um arraste do mouse até soltar. `onDay` só é chamado depois de passar do limiar que separa clique de
 * arraste. Esc, pointercancel e perder a captura terminam com ok = false. Devolve como cancelar.
 */
function trackDrag(e: PointerEvent<HTMLElement>, view: View, onDay: (day: number) => void, onEnd: (ok: boolean) => void) {
  const el: HTMLElement = e.currentTarget
  const { pointerId, clientX: from } = e
  let x = from
  let moving = false
  let frame = 0
  const off = new AbortController()
  const step = () => {
    moving ||= Math.abs(x - from) >= DRAG_THRESHOLD
    if (moving) onDay(view.dayAt(x))
  }
  const loop = () => {
    if (moving && view.autoScroll(x, x - from)) step()
    frame = requestAnimationFrame(loop)
  }
  const finish = (ok: boolean) => {
    if (off.signal.aborted) return
    off.abort()
    cancelAnimationFrame(frame)
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
    onEnd(ok)
  }
  const on = { signal: off.signal }
  el.setPointerCapture(pointerId)
  el.addEventListener('pointermove', (ev) => { x = ev.clientX; step() }, on)
  el.addEventListener('pointerup', (ev) => { x = ev.clientX; step(); finish(true) }, on)
  el.addEventListener('pointercancel', () => finish(false), on)
  el.addEventListener('lostpointercapture', () => finish(false), on)
  addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return
    ev.preventDefault()
    ev.stopPropagation()
    finish(false)
  }, { ...on, capture: true })
  frame = requestAnimationFrame(loop)
  return () => finish(false)
}

/** Edição ainda não gravada. `base` são as datas de quando ela começou; `keys` = feita pelo teclado. */
type Draft = { base: Dates; dates: Dates; mode: DragMode; keys: boolean }

const TaskRow = memo(function TaskRow({ task, status, start, end, px, view }: RowProps) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const current = useRef<Draft | null>(null)
  const cancelDrag = useRef<() => void>(undefined)
  const dragged = useRef(false)

  const change = useCallback((next: Draft | null) => {
    current.current = next
    setDraft(next)
  }, [])
  const commit = useCallback(() => {
    const done = current.current
    if (!done) return
    change(null)
    view.save(task.id, diffDates(done.base, done.dates))
  }, [change, view, task.id])

  // Segurar a seta gera dezenas de passos: grava um só, quando ela para.
  useEffect(() => {
    if (!draft?.keys) return
    const timer = setTimeout(commit, 400)
    addEventListener('pagehide', commit)
    return () => {
      clearTimeout(timer)
      removeEventListener('pagehide', commit)
    }
  }, [draft, commit])
  useEffect(() => () => {
    cancelDrag.current?.()
    commit()
  }, [commit])

  function edit(from: Dates, mode: DragMode, n: number, base: Dates, keys: boolean) {
    const { start_date, due_date } = from
    const dates = { start_date, due_date, ...dragPatch(from, mode, n) }
    change({ base, dates, mode, keys })
    return dates
  }

  function onPointerDown(e: PointerEvent<HTMLButtonElement>) {
    dragged.current = false
    // ponytail: só o mouse arrasta. No toque o dedo rola a tela e o toque abre o painel, onde as datas são editáveis;
    // para arrastar com o dedo seria preciso um toque longo que desligue a rolagem.
    if (e.button !== 0 || e.pointerType !== 'mouse') return
    const base = current.current?.dates ?? task
    commit()
    const mode = ((e.target as HTMLElement).dataset.edge as DragMode | undefined) ?? 'move'
    const from = view.dayAt(e.clientX)
    let n: number | null = null
    cancelDrag.current = trackDrag(
      e, view,
      (day) => {
        dragged.current = true
        const next = Math.round(day - from)
        if (next === n) return
        n = next
        edit(base, mode, n, base, false)
      },
      (ok) => (ok ? commit() : change(null)),
    )
  }

  function onKeyDown(e: KeyboardEvent) {
    if (current.current && !current.current.keys) return
    if (e.key === 'Escape') return change(null)
    const n = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    if (!n || e.ctrlKey || e.altKey || e.metaKey) return
    e.preventDefault()
    const mode = e.shiftKey ? 'end' : 'move'
    const dates = edit(current.current?.dates ?? task, mode, n, current.current?.base ?? task, true)
    const next = taskSpan(dates)!
    view.reveal(mode === 'end' ? next.end : next.start)
    view.announce(describe(dates))
  }

  function onClick(e: MouseEvent) {
    // Soltar um arraste também gera clique. detail 0 = veio do teclado.
    if (dragged.current && e.detail > 0) return
    view.open(task.id)
  }

  const dates = draft?.dates ?? task
  const span = taskSpan(dates)!
  const done = status?.done ?? false
  const late = isOverdue({ ...task, ...dates }, status)
  const when = describe(dates)
  const common = {
    id: `gantt-${task.id}`,
    type: 'button',
    'aria-label': [task.title, when, status?.name, late && 'Atrasada'].filter(Boolean).join(', '),
    title: [task.title, when, status?.name, late && 'Atrasada'].filter(Boolean).join('\n'),
  } as const

  const before = span.end < start
  let bar
  if (!draft && (before || span.start > end)) {
    const year = fromDay(before ? span.end : span.start).slice(0, 4)
    bar = (
      <button {...common} className={before ? 'gantt-far' : 'gantt-far after'} onClick={() => view.open(task.id)}>
        {before && <ArrowLeft size={12} aria-hidden />}
        {year}
        {!before && <ArrowRight size={12} aria-hidden />}
      </button>
    )
  } else {
    // A faixa tem teto: o que passa dele aparece cortado.
    const from = Math.min(end, Math.max(start, span.start))
    const to = Math.max(start, Math.min(end, span.end))
    const size = Math.max(6, (to - from + 1) * px - 2)
    const at = { left: (from - start) * px + 1, width: size }
    // ponytail: 7,2 px por letra (mono de 12 px, 0,6 em). Letra que a fonte embutida não tem pode errar o lado;
    // medir com canvas se acontecer.
    const inside = task.title.length * 7.2 + (done ? 38 : 20) <= size
    const cutStart = span.start < start
    const cutEnd = span.end > end
    const className = [
      'gantt-bar', done && 'done', late && 'late', size < 28 && 'tiny',
      cutStart && 'cut-start', cutEnd && 'cut-end', draft && !draft.keys && `dragging ${draft.mode}`,
    ].filter(Boolean).join(' ')
    bar = (
      <>
        <button
          {...common} className={className} style={{ ...colorVar(status?.color ?? PALETTE[0]), ...at }}
          aria-describedby="gantt-help" onPointerDown={onPointerDown} onClick={onClick} onKeyDown={onKeyDown}
          onBlur={() => { if (current.current?.keys) commit() }}
        >
          <span className="gantt-title">
            {done && size >= 22 && <Check size={14} aria-hidden />}
            {inside && <span>{task.title}</span>}
          </span>
          {!cutStart && <span className="gantt-edge" data-edge="start" />}
          {!cutEnd && <span className="gantt-edge" data-edge="end" />}
        </button>
        {!inside && <span className={done ? 'gantt-aside done' : 'gantt-aside'} style={{ left: at.left + size }} aria-hidden>{task.title}</span>}
        {draft && <Tip at={at} mode={draft.mode} text={when} />}
      </>
    )
  }
  return (
    <li className={draft ? 'gantt-row active' : 'gantt-row'}>
      <Name task={task} status={status} late={late} view={view} focusable={false} />
      <div className="gantt-lane">{bar}</div>
    </li>
  )
})

const UndatedRow = memo(function UndatedRow({ task, status, start, px, view }: RowProps) {
  const [ghost, setGhost] = useState<Span | null>(null)
  const cancelDrag = useRef<() => void>(undefined)
  const drawing = useRef(false)
  useEffect(() => () => cancelDrag.current?.(), [])

  const show = (a: number, b: number) =>
    setGhost((g) => (g && g.start === Math.min(a, b) && g.end === Math.max(a, b) ? g : { start: Math.min(a, b), end: Math.max(a, b) }))
  const usable = (e: PointerEvent) => e.pointerType === 'mouse' && !(e.target as HTMLElement).closest('button')

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !usable(e)) return
    const from = Math.floor(view.dayAt(e.clientX))
    let to = from
    drawing.current = true
    show(from, to)
    cancelDrag.current = trackDrag(
      e, view,
      (day) => {
        to = Math.floor(day)
        show(from, to)
      },
      (ok) => {
        drawing.current = false
        setGhost(null)
        if (ok) view.save(task.id, { start_date: fromDay(Math.min(from, to)), due_date: fromDay(Math.max(from, to)) })
      },
    )
  }
  function schedule() {
    view.save(task.id, { start_date: today(), due_date: addDays(today(), 2) })
  }

  const at = ghost && { left: (ghost.start - start) * px + 1, width: Math.max(6, (ghost.end - ghost.start + 1) * px - 2) }
  return (
    <li className={ghost ? 'gantt-row active' : 'gantt-row'}>
      <Name task={task} status={status} late={false} view={view} focusable />
      <div
        className="gantt-lane free" onPointerDown={onPointerDown}
        onPointerMove={(e) => {
          if (drawing.current) return
          if (!usable(e)) return setGhost(null)
          const day = Math.floor(view.dayAt(e.clientX))
          show(day, day)
        }}
        onPointerLeave={() => { if (!drawing.current) setGhost(null) }}
      >
        <button type="button" className="gantt-schedule" onClick={schedule} aria-label={`Agendar ${task.title} de hoje até daqui a 2 dias`} title="De hoje até daqui a 2 dias">
          <CalendarPlus size={14} aria-hidden /> Agendar
        </button>
        {ghost && at && (
          <>
            <span className="gantt-ghost" style={{ ...colorVar(status?.color ?? PALETTE[0]), ...at }} aria-hidden />
            <Tip at={at} mode="move" text={describe({ start_date: fromDay(ghost.start), due_date: fromDay(ghost.end) })} />
          </>
        )}
      </div>
    </li>
  )
})

/** Com barra na linha, o nome sai da ordem do Tab: a barra já abre a mesma tarefa. */
function Name({ task, status, late, view, focusable }: {
  task: Task; status: Status | undefined; late: boolean; view: View; focusable: boolean
}) {
  return (
    <div className="gantt-name">
      <button type="button" className={status?.done ? 'gantt-open done' : 'gantt-open'} title={task.title} tabIndex={focusable ? undefined : -1} onClick={() => view.open(task.id)}>
        <span className="dot" style={colorVar(status?.color ?? PALETTE[0])} />
        <span>{task.title}</span>
        {late && <span className="gantt-late"><CircleAlert size={14} aria-hidden /><span>atrasada</span></span>}
      </button>
    </div>
  )
}

function Tip({ at, mode, text }: { at: { left: number; width: number }; mode: DragMode; text: string }) {
  return (
    <div className={`gantt-tip ${mode}`} style={at} aria-hidden>
      <span className="num">{text}</span>
    </div>
  )
}
