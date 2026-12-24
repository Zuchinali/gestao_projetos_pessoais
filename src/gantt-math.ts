import type { Task } from '../shared/types.ts'
import { fromDay, toDay } from './dates.ts'

export type Dates = Pick<Task, 'start_date' | 'due_date'>
/** Dias inteiros (ver dates.ts), com as duas pontas incluídas. */
export type Span = { start: number; end: number }
export type DragMode = 'move' | 'start' | 'end'
export type Zoom = 'day' | 'week' | 'month'
export type Segment = { day: number; days: number; label: string }

// O servidor só aceita anos de 4 dígitos.
const FIRST_DAY = toDay('0001-01-01')
const LAST_DAY = toDay('9999-12-31')
/** Teto da faixa para cada lado de hoje: uma tarefa em 9999 não pode criar milhões de px. */
const MAX_PX = 60_000

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

/** Só prazo ou só início vale 1 dia. null = tarefa sem data. */
export function taskSpan({ start_date, due_date }: Dates): Span | null {
  const start = start_date ?? due_date
  const end = due_date ?? start_date
  return start && end ? { start: toDay(start), end: toDay(end) } : null
}

/** Marco: tarefa só com prazo. É desenhada como um losango no dia do prazo, e não como uma barra de 1 dia. */
export const isMilestone = ({ start_date, due_date }: Dates) => !start_date && Boolean(due_date)

/** Largura do losango do marco, em px: a mesma em qualquer zoom, para ele não sumir no zoom Mês. */
export const MILESTONE = 16
/** Posição de uma barra dentro da faixa desenhada, em px. */
export type Box = { left: number; width: number }

/** Onde desenhar: a barra cortada no que passa da faixa (com 1 px de respiro de cada lado), o marco no meio do dia dele. */
export function barBox(span: Span, range: Span, px: number, milestone = false): Box {
  if (milestone) return { left: (span.end - range.start + 0.5) * px - MILESTONE / 2, width: MILESTONE }
  const from = clamp(span.start, range.start, range.end)
  const to = clamp(span.end, range.start, range.end)
  return { left: (from - range.start) * px + 1, width: Math.max(6, (to - from + 1) * px - 2) }
}

export type Side = 'before' | 'after'
type Stretch = { left: number; right: number }
/**
 * De que lado da área fica o trecho que está inteiro fora dela: é para onde a seta da linha aponta. null = há um pedaço
 * dentro. Serve para px (a barra e a parte visível da grade) e para dias (o intervalo e a faixa desenhada, com
 * `right` = último dia + 1).
 */
export function outside(bar: Stretch, area: Stretch): Side | null {
  return bar.right <= area.left ? 'before' : bar.left >= area.right ? 'after' : null
}

/** Só os campos que mudaram. */
export function diffDates(from: Dates, to: Dates): Partial<Dates> {
  return {
    ...(to.start_date !== from.start_date && { start_date: to.start_date }),
    ...(to.due_date !== from.due_date && { due_date: to.due_date }),
  }
}

/** O que gravar ao arrastar `n` dias. Mover não inventa a data que falta; redimensionar passa a ter as duas. */
export function dragPatch(task: Dates, mode: DragMode, n: number): Partial<Dates> {
  const span = taskSpan(task)
  if (!span) return {}
  if (mode === 'move') {
    const by = clamp(n, FIRST_DAY - span.start, LAST_DAY - span.end)
    const shift = (date: string | null) => date && fromDay(toDay(date) + by)
    return diffDates(task, { start_date: shift(task.start_date), due_date: shift(task.due_date) })
  }
  const start = mode === 'start' ? clamp(span.start + n, FIRST_DAY, span.end) : span.start
  const end = mode === 'end' ? clamp(span.end + n, span.start, LAST_DAY) : span.end
  if (start === span.start && end === span.end) return {}
  return diffDates(task, { start_date: fromDay(start), due_date: fromDay(end) })
}

/**
 * Faixa de dias desenhada: as tarefas, hoje e `keep` (o dia que precisa poder ficar no centro), com uma tela de folga
 * de cada lado. A folga garante a largura preenchida e espaço para arrastar além da última tarefa.
 */
export function timeRange(spans: Span[], today: number, px: number, width: number, keep = today): Span {
  let start = Math.min(today, Math.floor(keep))
  let end = Math.max(today, Math.ceil(keep))
  for (const s of spans) {
    start = Math.min(start, s.start)
    end = Math.max(end, s.end)
  }
  const slack = Math.max(7, Math.ceil(width / px))
  const reach = Math.floor(MAX_PX / px)
  return { start: Math.max(start - slack, today - reach), end: Math.min(end + slack, today + reach) }
}

/** 0 = segunda … 6 = domingo. */
export const weekday = (day: number) => (((day + 3) % 7) + 7) % 7

const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' })
const MONTHS = Array.from({ length: 12 }, (_, i) => {
  const name = monthName.format(Date.UTC(2024, i, 1))
  return name[0]!.toUpperCase() + name.slice(1)
})
const year = (day: number) => fromDay(day).slice(0, 4)
const month = (day: number) => MONTHS[Number(fromDay(day).slice(5, 7)) - 1]!
const dayOfMonth = (day: number) => Number(fromDay(day).slice(8))

// Dia 1 + 31 cai sempre no mês seguinte; 1º de janeiro + 366, sempre no ano seguinte.
const nextMonth = (day: number) => toDay(`${fromDay(day - dayOfMonth(day) + 32).slice(0, 8)}01`)
const nextYear = (day: number) => toDay(`${year(toDay(`${year(day)}-01-01`) + 366)}-01-01`)
const nextWeek = (day: number) => day + 7 - weekday(day)

function split({ start, end }: Span, next: (day: number) => number, label: (day: number) => string): Segment[] {
  const out: Segment[] = []
  for (let day = start; day <= end; ) {
    const stop = Math.min(next(day), end + 1)
    out.push({ day, days: stop - day, label: label(day) })
    day = stop
  }
  return out
}

/** Os dois níveis do cabeçalho. O primeiro e o último segmento podem vir cortados pela faixa. */
export function headerSegments(range: Span, zoom: Zoom): { major: Segment[]; minor: Segment[] } {
  if (zoom === 'month') return { major: split(range, nextYear, year), minor: split(range, nextMonth, month) }
  const major = split(range, nextMonth, (d) => `${month(d)} ${year(d)}`)
  const minor =
    zoom === 'day'
      ? split(range, (d) => d + 1, (d) => String(dayOfMonth(d)))
      : split(range, nextWeek, (d) => `${dayOfMonth(d - weekday(d))} – ${dayOfMonth(d - weekday(d) + 6)}`)
  return { major, minor }
}
