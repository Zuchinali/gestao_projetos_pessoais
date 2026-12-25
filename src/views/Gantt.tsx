import { ArrowLeft, ArrowRight, CalendarPlus, Check, ChevronRight, CircleAlert, CircleCheck, SquareKanban, TriangleAlert } from 'lucide-react'
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode,
} from 'react'
import { repeatLabel } from '../../shared/repeat.ts'
import { PALETTE, type Status } from '../../shared/types.ts'
import { useNet } from '../api.ts'
import { addDays, formatDate, fromDay, isOverdue, toDay, today } from '../dates.ts'
import {
  barBox, diffDates, dragPatch, headerSegments, isMilestone, linkRoutes, outside, taskSpan, timeRange, titleWidth, weekday,
  type Bar, type Dates, type DragMode, type Segment, type Side, type Span, type Zoom,
} from '../gantt-math.ts'
import { go, href } from '../router.ts'
import type { LocalTask, SpaceStore, TaskViewProps } from '../store.ts'
import { colorVar, EmptyState, recall, remember, RepeatMark, toast } from '../ui.tsx'
import './Gantt.css'
import { GANTT_TODAY } from './Shortcuts.tsx'

const ZOOMS: { value: Zoom; label: string; px: number }[] = [
  { value: 'day', label: 'Dia', px: 40 },
  { value: 'week', label: 'Semana', px: 16 },
  { value: 'month', label: 'Mês', px: 5 },
]
const ZOOM_KEY = 'gantt-zoom'
const DONE_KEY = 'gantt-concluidas'
const DRAG_THRESHOLD = 4
const SCROLL_EDGE = 40
/** Toque longo que pega a barra com o dedo: tempo parado, e quanto o dedo pode tremer nesse tempo. */
const HOLD_MS = 350
const HOLD_SLOP = 8
/** O nome acessível não repete o do botão "Nova tarefa" do topo, que abre a janela: este cria direto, já com datas. */
const NEW_LABEL = 'Nova tarefa a partir de hoje'
/** Há uma barra pega com o dedo: enquanto isso o gesto não rola a tela (veja o ouvinte de touchmove em Chart). Um arraste por vez. */
let grabbed = false

/** O que as linhas usam da grade. Nunca muda de identidade, para as linhas memorizadas não redesenharem. */
type View = {
  /** Dia (com fração) sob essa posição da tela, preso à parte visível da grade. */
  dayAt: (clientX: number) => number
  /** Rola um passo se o ponteiro estiver na borda para a qual foi arrastado. */
  autoScroll: (clientX: number, moved: number) => boolean
  reveal: (day: number) => void
  /** Avisa de que lado a barra ficou quando ela sai inteira da parte visível da grade (null = à vista). Devolve como parar. */
  watch: (bar: Element, tell: (side: Side | null) => void) => () => void
  save: (id: number, patch: Partial<Dates>) => void
  open: (id: number) => void
  announce: (text: string) => void
}
type RowProps = { task: LocalTask; status: Status | undefined; start: number; end: number; px: number; view: View }
type Dated = { task: LocalTask; span: Span }
/**
 * As dependências de uma tarefa, para a linha dela. `open`: as bloqueadoras ainda não concluídas (vazio se a própria
 * tarefa está concluída), inteiras, para o conflito acompanhar as datas enquanto a barra é arrastada. `rest`: os
 * títulos das outras, já em texto.
 */
type Deps = { open: LocalTask[]; rest: string }
/** O mesmo objeto para toda tarefa sem bloqueadoras: a linha memorizada dela não redesenha. */
const NO_DEPS: Deps = { open: [], rest: '' }
const list = new Intl.ListFormat('pt-BR')
/**
 * Conflito de datas: as bloqueadoras cujo prazo é depois do dia em que a tarefa começa (o início, ou o prazo se ela
 * não tem início). Começar no dia do prazo da bloqueadora não é conflito. O Gantt só avisa: nunca muda datas sozinho.
 */
function clashes({ start_date, due_date }: Dates, open: LocalTask[]): LocalTask[] {
  const from = start_date ?? due_date
  return from ? open.filter((b) => b.due_date !== null && from < b.due_date) : []
}
/** Comprimento da ponta de seta das linhas de dependência. */
const HEAD = 5

function describe({ start_date: s, due_date: d }: Dates): string {
  if (s && d) return s === d ? `${formatDate(s)} (1 dia)` : `${formatDate(s)} a ${formatDate(d)} (${toDay(d) - toDay(s) + 1} dias)`
  return d ? `Prazo ${formatDate(d)}` : s ? `Início ${formatDate(s)}` : 'Sem data'
}

export function Gantt({ store, tasks, filtering, defaults, hides }: TaskViewProps) {
  const { statuses } = store.data
  const byStatus = useMemo(() => new Map(statuses.map((s) => [s.id, s])), [statuses])
  const [showDone, setShowDone] = useState(() => recall(DONE_KEY) === '1')
  /** `hidden`: quantas tarefas com data o botão "Concluídas", desligado, está escondendo. */
  const { dated, undated, hidden } = useMemo(() => {
    const done = (t: LocalTask) => byStatus.get(t.status_id)?.done
    const withSpan = tasks.flatMap((task) => {
      const span = taskSpan(task)
      return span ? [{ task, span }] : []
    })
    const dated = withSpan.filter((d) => showDone || !done(d.task))
    dated.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end)
    return {
      dated,
      undated: tasks.filter((t) => !t.start_date && !t.due_date && !done(t)),
      hidden: withSpan.length - dated.length,
    }
  }, [tasks, byStatus, showDone])

  function toggleDone() {
    setShowDone(!showDone)
    remember(DONE_KEY, showDone ? '0' : '1')
  }
  /** A primeira coluna não concluída, como na janela "Nova tarefa". Espaço sem coluna não tem onde criar. */
  const first = statuses.find((s) => !s.done) ?? statuses[0]
  const create = first && (async () => {
    const here = href({ spaceId: store.spaceId, tab: 'gantt' })
    const task = await store.createTask({ ...defaults, status_id: first.id, title: 'Nova tarefa', start_date: today(), due_date: addDays(today(), 2) })
    if (task && hides(task)) toast(`Criada em ${first.name}. O filtro pode estar escondendo ela.`)
    // Sem conexão a resposta pode demorar: só abre o painel se a pessoa continua aqui, sem outra tarefa aberta.
    if (task && location.hash === here) go({ spaceId: store.spaceId, tab: 'gantt', itemId: task.id })
  })

  if (!dated.length && !undated.length) {
    const [title, text, action]: [string, string, ReactNode?] =
      filtering && !tasks.length
        ? ['Nenhuma tarefa passa no filtro', 'Mude ou limpe o filtro acima.']
        : !tasks.length
          ? [
              'Nenhuma tarefa neste espaço', 'Crie a primeira: ela aparece aqui para você planejar as datas.',
              <button type="button" className="btn btn-primary" aria-label={NEW_LABEL} disabled={!create} onClick={create}>Nova tarefa</button>,
            ]
          : hidden
            ? [
                'Nada em aberto no Gantt', hidden === 1 ? 'A única tarefa com data está concluída.' : `As ${hidden} tarefas com data estão concluídas.`,
                <button type="button" className="btn btn-primary" onClick={toggleDone}>Mostrar concluídas</button>,
              ]
            : [
                'Nada para mostrar no Gantt', 'As tarefas concluídas sem data ficam só no quadro.',
                <a className="btn btn-primary" href={href({ spaceId: store.spaceId, tab: 'quadro' })}>Ir para o quadro</a>,
              ]
    return (
      <EmptyState icon={<SquareKanban size={24} />} title={title}>
        <p>{text}</p>
        {action}
      </EmptyState>
    )
  }
  return <Chart store={store} byStatus={byStatus} dated={dated} undated={undated} showDone={showDone} onDone={toggleDone} onNew={create} />
}

function Chart({ store, byStatus, dated, undated, showDone, onDone, onNew }: {
  store: SpaceStore; byStatus: Map<number, Status>; dated: Dated[]; undated: LocalTask[]
  showDone: boolean; onDone: () => void; onNew: (() => void) | undefined
}) {
  const [zoom, setZoom] = useState<Zoom>(() => ZOOMS.find((z) => z.value === recall(ZOOM_KEY))?.value ?? 'week')
  const px = ZOOMS.find((z) => z.value === zoom)!.px
  const now = toDay(today())
  /** Dia que fica no centro ao trocar o zoom. */
  const [center, setCenter] = useState(now)
  const [width, setWidth] = useState(0)
  /** Largura da coluna de nomes (muda com a tela estreita). */
  const [names, setNames] = useState(0)
  const [open, setOpen] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  const corner = useRef<HTMLDivElement>(null)
  const live = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const measure = () => {
      setNames(corner.current!.offsetWidth)
      setWidth(box.current!.clientWidth - corner.current!.offsetWidth)
    }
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

  // Um observador só para todas as barras. A margem de cima e de baixo é enorme, para só a horizontal contar (a linha
  // que está fora da tela na vertical continua sabendo o lado da barra); a da esquerda desconta a coluna de nomes.
  // ponytail: 100.000 px cobrem umas 2.600 linhas acima e abaixo da tela; além disso a seta pode demorar a aparecer.
  // Se o Gantt chegar a esse tamanho, desenhar só as linhas visíveis resolve isto junto.
  const watched = useRef(new Map<Element, (side: Side | null) => void>())
  const observer = useRef<IntersectionObserver>(null)
  useEffect(() => {
    if (!names) return
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          watched.current.get(e.target)?.(e.isIntersecting || !e.rootBounds ? null : outside(e.boundingClientRect, e.rootBounds))
        }
      },
      { root: box.current, rootMargin: `100000px 0px 100000px -${names}px` },
    )
    observer.current = io
    for (const bar of watched.current.keys()) io.observe(bar)
    // O observador só avisa quando a barra passa a cruzar a área ou deixa de cruzar. Num salto (clicar numa seta, "Hoje")
    // a barra pode ir de fora à direita para fora à esquerda sem aviso: observar de novo entrega o lado atual.
    let wait = 0
    const again = () => {
      clearTimeout(wait)
      wait = window.setTimeout(() => {
        for (const bar of watched.current.keys()) {
          io.unobserve(bar)
          io.observe(bar)
        }
      }, 150)
    }
    const el = box.current!
    el.addEventListener('scroll', again, { passive: true })
    return () => {
      clearTimeout(wait)
      el.removeEventListener('scroll', again)
      io.disconnect()
    }
  }, [names])

  // Barra pega com o dedo: o gesto deixa de rolar a tela. Depois que o toque começou, só um touchmove não passivo
  // consegue isso, e no iOS ele precisa existir antes do toque: por isso fica sempre ligado, e não só no arraste.
  useEffect(() => {
    const el = box.current!
    const block = (e: TouchEvent) => {
      if (grabbed && e.cancelable) e.preventDefault()
    }
    el.addEventListener('touchmove', block, { passive: false })
    return () => el.removeEventListener('touchmove', block)
  }, [])

  const edited = useRef<number | null>(null)
  /** O id provisório mais novo já levado à vista: eles são negativos e cada um é menor que o anterior. */
  const newest = useRef(0)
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
      watch: (bar, tell) => {
        watched.current.set(bar, tell)
        observer.current?.observe(bar)
        return () => {
          watched.current.delete(bar)
          observer.current?.unobserve(bar)
        }
      },
      save: (id, patch) => {
        if (!Object.keys(patch).length) return
        edited.current = id
        void latest.current.store.changeDates(id, patch, 'Datas alteradas')
      },
      open: (id) => go({ spaceId: latest.current.store.spaceId, tab: 'gantt', itemId: id }),
      announce: (text) => {
        live.current!.textContent = text
      },
    }
  }, [])

  // Mudar a data reordena as linhas: mantém a tarefa editada à vista (e o foco nela, se a linha dela foi trocada).
  // A tarefa recém-criada, ainda com id provisório, também é levada à vista.
  useLayoutEffect(() => {
    const row = dated.find((d) => d.task.id === edited.current || d.task.id < newest.current)
    edited.current = null
    if (!row) return
    newest.current = Math.min(newest.current, row.task.id)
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
  // A tecla T: o ouvinte de atalhos do App avisa por este evento (veja Shortcuts.tsx).
  useEffect(() => {
    addEventListener(GANTT_TODAY, goToday)
    return () => removeEventListener(GANTT_TODAY, goToday)
  })

  /** Só das tarefas com bloqueadoras (veja Deps). Os títulos vêm do espaço inteiro, e não só do que passa no filtro. */
  const deps = useMemo(() => {
    const done = (t: LocalTask) => byStatus.get(t.status_id)?.done
    const out = new Map<number, Deps>()
    for (const { task } of dated) {
      const all = store.blockers(task)
      if (!all.length) continue
      const open = done(task) ? [] : all.filter((b) => !done(b))
      const rest = all.filter((b) => !open.includes(b)).map((b) => (done(b) ? `${b.title} (concluída)` : b.title))
      out.set(task.id, { open, rest: list.format(rest) })
    }
    return out
  }, [dated, store, byStatus])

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
        <button type="button" className="btn" title="Ir para hoje (T)" aria-keyshortcuts="T" onClick={goToday}>Hoje</button>
        <div className="segments">
          <button
            type="button" className="gantt-tool" aria-pressed={showDone} onClick={onDone}
            title={showDone ? 'Ocultar as tarefas concluídas' : 'Mostrar as tarefas concluídas'}
          >
            <CircleCheck size={16} aria-hidden /><span>Concluídas</span>
          </button>
        </div>
        <button type="button" className="btn gantt-tool" aria-label={NEW_LABEL} title="Nova tarefa, de hoje até daqui a 2 dias" disabled={!onNew} onClick={onNew}>
          <CalendarPlus size={16} aria-hidden /><span>Nova tarefa</span>
        </button>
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
              <div className="gantt-dated">
                {/* Antes da lista: assim o desenho fica por baixo das barras, sem z-index. */}
                {deps.size > 0 && <Links dated={dated} deps={deps} start={start} end={end} px={px} />}
                <ul className="gantt-rows" aria-label="Tarefas com data">
                  {dated.map(({ task }) => (
                    <TaskRow key={task.id} task={task} status={byStatus.get(task.status_id)} {...row} {...(deps.get(task.id) ?? NO_DEPS)} />
                  ))}
                </ul>
              </div>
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
                          <span className="gantt-hint gantt-touch">Toque em um dia para agendar; segure a barra para mover</span>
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
 * As dependências, num desenho só, por baixo das barras: do fim da bloqueadora ao início da bloqueada, em cotovelo.
 * A coluna por onde cada linha desce é escolhida por linkRoutes (gantt-math.ts): a linha desvia das outras linhas e de
 * barra e marco de outra tarefa quando há coluna livre por perto (o teto está no comentário de lá).
 * Só liga tarefas que têm barra (ou marco) na faixa desenhada; a mesma informação está em palavras no rótulo da barra.
 * Enquanto uma barra é arrastada o desenho inteiro some (regra de .gantt-dated no CSS): as datas do arraste só existem
 * dentro da linha dela.
 * ponytail: um <path> por dependência, custo linear; com centenas delas, desenhar só as visíveis se medir lentidão.
 */
const Links = memo(function Links({ dated, deps, start, end, px }: Span & { dated: Dated[]; deps: Map<number, Deps>; px: number }) {
  const svg = useRef<SVGSVGElement>(null)
  /** Altura de uma linha, em px (o --row do CSS): muda com o toque e com o celular deitado. */
  const [row, setRow] = useState(0)
  useLayoutEffect(() => {
    const rows = svg.current!.parentElement!
    const measure = () => setRow(rows.querySelector<HTMLElement>('li')?.offsetHeight ?? 0)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(rows)
    return () => observer.disconnect()
  }, [])

  /** Onde está a barra de cada tarefa. */
  const at = new Map<number, Bar>()
  /** O que as linhas evitam cruzar, e o peso de cada um: a barra esconde a linha (1); o título, não (2); o losango fica riscado (3). */
  const drawn: (Bar & { cost: number })[] = []
  dated.forEach(({ task, span }, i) => {
    if (outside({ left: span.start, right: span.end + 1 }, { left: start, right: end + 1 })) return
    const milestone = isMilestone(task)
    const box = barBox(span, { start, end }, px, milestone)
    at.set(task.id, { row: i, box })
    drawn.push({ row: i, box, cost: milestone ? 3 : 1 })
    // O título ao lado da barra (veja .gantt-aside e `inside` em TaskRow: 12 px depois dela, até 268 px de texto).
    // ponytail: a barra concluída pede 18 px a mais para o título caber dentro; aqui a conta é a da não concluída.
    const text = titleWidth(task.title)
    if (milestone || text + 20 > box.width) drawn.push({ row: i, cost: 2, box: { left: box.left + box.width + 12, width: Math.min(268, text) } })
  })
  const links: { key: string; from: Bar; to: Bar; conflict: boolean }[] = []
  for (const { task } of row ? dated : []) {
    const to = at.get(task.id)
    if (!to) continue
    const clash = clashes(task, deps.get(task.id)?.open ?? [])
    for (const id of task.blocked_by) {
      const from = at.get(id)
      if (from) links.push({ key: `${id}-${task.id}`, from, to, conflict: clash.some((b) => b.id === id) })
    }
  }
  /** O meio da barra de uma linha da lista. */
  const y = (bar: Bar) => bar.row * row + (row - 1) / 2
  const paths = linkRoutes(links, drawn).map(({ out, x }, i) => {
    const { key, from, to, conflict } = links[i]!
    // A ponta para 1 px antes da barra, para aparecer inteira.
    const x2 = to.box.left - 1
    let d = `M${from.box.left + from.box.width} ${y(from)}H${out}`
    // Sem descida direta: a linha vira no respiro entre a barra da bloqueadora e a borda da linha dela (3 px depois
    // da barra), do lado em que está a bloqueada, e vai até a coluna da descida.
    if (x !== out) d += `V${y(from) + Math.sign(to.row - from.row) * ((row - 1) / 2 - 2.5)}H${x}`
    d += `V${y(to)}H${x2}M${x2 - HEAD} ${y(to) - 3.5}L${x2} ${y(to)}L${x2 - HEAD} ${y(to) + 3.5}`
    return { conflict, el: <path key={key} className={conflict ? 'clash' : undefined} d={d} /> }
  })
  // As de conflito vão por último, para ficarem por cima das outras.
  const calm = paths.filter((p) => !p.conflict).map((p) => p.el)
  const hot = paths.filter((p) => p.conflict).map((p) => p.el)
  return <svg ref={svg} className="gantt-links" aria-hidden>{calm}{hot}</svg>
})

/**
 * Acompanha um arraste até soltar. `onDay` só é chamado depois de passar do limiar que separa clique de arraste.
 * Esc, pointercancel e perder a captura terminam com ok = false. Devolve como cancelar.
 * Com o dedo (ou a caneta) o arraste só vale depois de um toque longo parado, avisado por `onHold`, como no Quadro:
 * antes disso o gesto é do navegador, que rola a tela (e manda pointercancel) ou, se o dedo sair logo, dá o clique.
 */
function trackDrag(
  e: PointerEvent<HTMLElement>, view: View, onDay: (day: number) => void, onEnd: (ok: boolean) => void, onHold?: () => void,
) {
  const el: HTMLElement = e.currentTarget
  const { pointerId, clientX: from, clientY: top } = e
  let x = from
  let moving = false
  let frame = 0
  let held = e.pointerType === 'mouse'
  const off = new AbortController()
  const hold = held ? undefined : setTimeout(() => {
    held = grabbed = true
    navigator.vibrate?.(10)
    onHold?.()
  }, HOLD_MS)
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
    clearTimeout(hold)
    grabbed = false
    cancelAnimationFrame(frame)
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId)
    onEnd(ok)
  }
  const on = { signal: off.signal }
  el.setPointerCapture(pointerId)
  el.addEventListener('pointermove', (ev) => {
    if (!held) {
      // Mexeu antes do toque longo: era para rolar a tela.
      if (Math.hypot(ev.clientX - from, ev.clientY - top) > HOLD_SLOP) finish(false)
      return
    }
    x = ev.clientX
    step()
  }, on)
  // O toque longo também é o gesto do menu de contexto (e, no Android, tiraria o arraste da barra).
  if (!held) el.addEventListener('contextmenu', (ev) => ev.preventDefault(), on)
  el.addEventListener('pointerup', (ev) => {
    if (held) {
      x = ev.clientX
      step()
    }
    finish(true)
  }, on)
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

const TaskRow = memo(function TaskRow({ task, status, start, end, px, view, open, rest }: RowProps & Deps) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const current = useRef<Draft | null>(null)
  const cancelDrag = useRef<() => void>(undefined)
  const dragged = useRef(false)
  /** A barra está inteira fora da parte visível da grade, para este lado. */
  const [away, setAway] = useState<Side | null>(null)
  const watch = useCallback((el: HTMLButtonElement | null) => (el ? view.watch(el, setAway) : undefined), [view])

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
    if (e.button !== 0) return
    const base = current.current?.dates ?? task
    commit()
    const mode = ((e.target as HTMLElement).dataset.edge as DragMode | undefined) ?? 'move'
    const from = view.dayAt(e.clientX)
    let n: number | null = null
    const onDay = (day: number) => {
      dragged.current = true
      const next = Math.round(day - from)
      if (next === n) return
      n = next
      edit(base, mode, n, base, false)
    }
    // Pega com o dedo: a barra já aparece como arrastada, com as datas, e soltar sem mover não abre a tarefa.
    cancelDrag.current = trackDrag(e, view, onDay, (ok) => (ok ? commit() : change(null)), () => onDay(from))
  }

  /** A seta da borda: leva a rolagem até a barra, e o foco junto (o botão da seta some quando a barra aparece). */
  function jump() {
    view.reveal(span.start)
    document.getElementById(common.id)?.focus({ preventScroll: true })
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
  // Com as datas do arraste: a palavra "conflito" aparece e some enquanto a barra é movida.
  const clash = clashes(dates, open)
  const why = clash.length ? `começa antes de ${list.format(clash.map((b) => b.title))} terminar${clash.length > 1 ? 'em' : ''}` : ''
  // O que as linhas de dependência desenham também está aqui, em palavras.
  const label = [
    task.title, when, status?.name, late && 'Atrasada',
    task.repeat && `Repete: ${repeatLabel(task.repeat)}`,
    open.length > 0 && `Bloqueada por ${list.format(open.map((b) => b.title))}`, rest && `Depende de ${rest}`,
    why && `Conflito: ${why}`, task.pending && 'Ainda não gravada',
  ].filter(Boolean)
  // Ainda não gravada: aparece esmaecida (é o estilo de todo botão desligado) e não abre nem é arrastada.
  const common = { id: `gantt-${task.id}`, type: 'button', 'aria-label': label.join(', '), title: label.join('\n'), disabled: task.pending } as const

  // A faixa desenhada tem teto: a tarefa além dele não tem barra. Dentro dele a barra existe, mas pode estar fora da
  // parte visível. Nos dois casos a linha mostra, na borda, uma seta para o lado onde a tarefa está.
  const beyond = draft ? null : outside({ left: span.start, right: span.end + 1 }, { left: start, right: end + 1 })
  const side = beyond ?? away
  const day = fromDay(side === 'before' ? span.end : span.start)
  const far = side && (
    <button
      {...(beyond ? common : { type: 'button', tabIndex: -1, 'aria-label': `Ir até ${task.title}, ${when}`, title: `Ir até a barra\n${when}` })}
      className={side === 'before' ? 'gantt-far' : 'gantt-far after'} onClick={beyond ? () => view.open(task.id) : jump}
    >
      {side === 'before' && <ArrowLeft size={14} aria-hidden />}
      {beyond ? day.slice(0, 4) : formatDate(day)}
      {side === 'after' && <ArrowRight size={14} aria-hidden />}
    </button>
  )

  let bar
  if (!beyond) {
    const milestone = isMilestone(dates)
    // O que passa da faixa aparece cortado.
    const at = barBox(span, { start, end }, px, milestone)
    const size = at.width
    const inside = !milestone && titleWidth(task.title) + (done ? 38 : 20) <= size
    const cutStart = span.start < start
    const cutEnd = span.end > end
    const className = [
      'gantt-bar', milestone && 'milestone', done && 'done', late && 'late', size < 28 && 'tiny',
      cutStart && 'cut-start', cutEnd && 'cut-end', draft && !draft.keys && `dragging ${draft.mode}`,
    ].filter(Boolean).join(' ')
    const aside = ['gantt-aside', done && 'done', task.pending && 'pending'].filter(Boolean).join(' ')
    bar = (
      <>
        <button
          {...common} ref={watch} className={className} style={{ ...colorVar(status?.color ?? PALETTE[0]), ...at }}
          aria-describedby="gantt-help" onPointerDown={onPointerDown} onClick={onClick} onKeyDown={onKeyDown}
          onBlur={() => { if (current.current?.keys) commit() }}
        >
          {milestone ? <span className="gantt-diamond" /> : (
            <>
              <span className="gantt-title">
                {done && size >= 22 && <Check size={14} aria-hidden />}
                {inside && <span>{task.title}</span>}
              </span>
              {!cutStart && <span className="gantt-edge" data-edge="start" />}
              {!cutEnd && <span className="gantt-edge" data-edge="end" />}
            </>
          )}
        </button>
        {/* Com a barra escondida à esquerda, o título ao lado dela ficaria cortado pela coluna de nomes: sai, e fica a seta. */}
        {!inside && side !== 'before' && <span className={aside} style={{ left: at.left + size }} aria-hidden>{task.title}</span>}
        {draft && <Tip at={at} mode={draft.mode} text={when} />}
      </>
    )
  }
  return (
    <li className={draft ? 'gantt-row active' : 'gantt-row'}>
      <Name task={task} status={status} late={late} clash={why} view={view} focusable={false} />
      <div className="gantt-lane">{bar}{far}</div>
    </li>
  )
})

const UndatedRow = memo(function UndatedRow({ task, status, start, end, px, view }: RowProps) {
  const [ghost, setGhost] = useState<Span | null>(null)
  const cancelDrag = useRef<() => void>(undefined)
  const drawing = useRef(false)
  useEffect(() => () => cancelDrag.current?.(), [])

  const show = (a: number, b: number) =>
    setGhost((g) => (g && g.start === Math.min(a, b) && g.end === Math.max(a, b) ? g : { start: Math.min(a, b), end: Math.max(a, b) }))
  /** O último toque nesta linha foi com o dedo (ou a caneta): o clique que vem dele agenda no dia tocado. */
  const finger = useRef(false)
  const usable = (e: PointerEvent) => !task.pending && e.pointerType === 'mouse' && !(e.target as HTMLElement).closest('button')

  function onTap(e: MouseEvent<HTMLDivElement>) {
    if (!finger.current || task.pending || (e.target as HTMLElement).closest('button')) return
    const day = fromDay(Math.floor(view.dayAt(e.clientX)))
    view.save(task.id, { start_date: day, due_date: day })
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    finger.current = e.pointerType !== 'mouse'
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

  const at = ghost && barBox(ghost, { start, end }, px)
  return (
    <li className={ghost ? 'gantt-row active' : 'gantt-row'}>
      <Name task={task} status={status} late={false} view={view} focusable />
      <div
        className="gantt-lane free" onPointerDown={onPointerDown} onClick={onTap}
        onPointerMove={(e) => {
          if (drawing.current) return
          if (!usable(e)) return setGhost(null)
          const day = Math.floor(view.dayAt(e.clientX))
          show(day, day)
        }}
        onPointerLeave={() => { if (!drawing.current) setGhost(null) }}
      >
        <button type="button" className="gantt-schedule" disabled={task.pending} onClick={schedule} aria-label={`Agendar ${task.title} de hoje até daqui a 2 dias`} title="De hoje até daqui a 2 dias">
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

/** Com barra na linha, o nome sai da ordem do Tab: a barra já abre a mesma tarefa. `clash`: o porquê do conflito de datas. */
function Name({ task, status, late, clash, view, focusable }: {
  task: LocalTask; status: Status | undefined; late: boolean; clash?: string; view: View; focusable: boolean
}) {
  return (
    <div className="gantt-name">
      <button
        type="button" className={status?.done ? 'gantt-open done' : 'gantt-open'} title={task.title} tabIndex={focusable ? undefined : -1}
        disabled={task.pending} onClick={() => view.open(task.id)}
      >
        <span className="dot" style={colorVar(status?.color ?? PALETTE[0])} />
        <span>{task.title}</span>
        <RepeatMark repeat={task.repeat} />
        {late && <span className="gantt-late" title="atrasada"><CircleAlert size={14} aria-hidden /><span>atrasada</span></span>}
        {clash && <span className="gantt-late" title={clash}><TriangleAlert size={14} aria-hidden /><span>conflito</span></span>}
      </button>
      {task.pending && <Sending />}
    </div>
  )
}

/** A palavra da tarefa ainda não gravada, a mesma do cartão do Quadro. Componente à parte: só ele ouve a rede. */
const Sending = () => <span className="gantt-sending">{useNet((n) => n.offline) ? 'sem conexão' : 'enviando'}</span>

function Tip({ at, mode, text }: { at: { left: number; width: number }; mode: DragMode; text: string }) {
  return (
    <div className={`gantt-tip ${mode}`} style={at} aria-hidden>
      <span className="num">{text}</span>
    </div>
  )
}
