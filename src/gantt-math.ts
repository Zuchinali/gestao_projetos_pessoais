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

/**
 * Largura do título de uma tarefa na letra das barras, em px.
 * ponytail: 7,2 px por letra (mono de 12 px, 0,6 em). Letra que a fonte embutida não tem pode errar; medir com canvas
 * se acontecer.
 */
export const titleWidth = (title: string) => title.length * 7.2

/** Algo desenhado numa linha da lista (barra, marco ou o título ao lado deles): a linha e a caixa, em px. */
export type Bar = { row: number; box: Box }
/** Folga entre o fim da bloqueadora e a descida da linha: fica no respiro antes do título ao lado da barra. */
export const LINK_OUT = 4.5
/** Folga entre a descida e o início da bloqueada: a ponta de seta (5 px) cabe inteira nela. */
export const LINK_IN = 6.5
/** Distância entre duas descidas vizinhas, e quantas colunas são tentadas à esquerda da bloqueada. */
const LANE = 4
const LANES = 12
/** Folga mínima entre a descida e o desenho de outra tarefa para ela não contar como cruzada. */
const CLEAR = 3
/** Onde, na linha da bloqueadora, a linha de dependência vira para o lado: perto da borda, fora da barra (em linhas). */
const TURN = 0.4

/**
 * Por onde desce (ou sobe) cada linha de dependência. `out` é a coluna logo depois do fim da bloqueadora; `x`, a coluna
 * do trecho vertical. Com espaço entre as duas barras, `x` = `out`: um cotovelo só. Sem espaço (a bloqueada começa antes
 * de a bloqueadora terminar), ou com a coluna de `out` ruim, a linha vira na borda da linha da bloqueadora e desce por
 * uma coluna antes do início da bloqueada.
 * Coluna ruim: já usada por outra linha no mesmo trecho (com coluna livre, duas linhas diferentes não descem uma em
 * cima da outra; só as que saem da mesma bloqueadora dividem o tronco) ou que passa por cima do que está desenhado nas
 * linhas do meio do caminho (`drawn`: barra, marco e título das outras tarefas). Vale a primeira coluna boa, na ordem
 * das dependências; se toda coluna livre cruza algum desenho, a de menor custo. `cost` é quanto pesa cruzar cada
 * desenho: a barra esconde a linha que passa por baixo dela; o losango do marco e o título, não.
 * A saída de cada bloqueadora também é desenho no caminho das outras: a linha que desvia tem um toco vertical na coluna
 * `out`, da barra até a borda da linha dela, e esse toco não tem para onde ir. Quem atravessa aquela linha da lista
 * evita as colunas a menos de uma raia dele, com peso acima de qualquer soma de barras e títulos: linha em cima de linha
 * lê-se como dependência que não existe; linha em cima de título, não.
 * ponytail: só LANES colunas são tentadas à esquerda da bloqueada. Com todas ocupadas ou na saída de outra bloqueadora,
 * vale a de menor custo, e a linha pode descer a 1 ou 2 px do toco de outra (já acontece com 5 dependências em 9
 * tarefas, no zoom Semana); com todas ocupadas, desce pela primeira, por cima de outra linha. Para acabar com isso,
 * tentar mais colunas só enquanto o menor custo for de saída (100 ou mais), cuidando para `x` não ficar negativo.
 * ponytail: a busca é linear em `drawn` para cada coluna tentada (dependências × 13 × desenhos); com milhares de
 * barras, indexar por linha.
 */
export function linkRoutes(links: { from: Bar; to: Bar }[], drawn: (Bar & { cost: number })[]): { out: number; x: number }[] {
  const taken: { x: number; top: number; bottom: number; from: Bar }[] = []
  const exit = (from: Bar) => Math.round(from.box.left + from.box.width) + LINK_OUT
  const avoid = [
    ...drawn,
    // Com a folga CLEAR da conta abaixo, cobre do fim da barra até `out` + LANE.
    ...[...new Set(links.map((l) => l.from))].map((from) => ({ row: from.row, cost: 100, box: { left: exit(from) - LINK_OUT, width: LINK_OUT + LANE - CLEAR } })),
  ]
  return links.map(({ from, to }) => {
    const out = exit(from)
    const entry = Math.round(to.box.left - 1) - LINK_IN
    const turn = from.row + Math.sign(to.row - from.row) * TURN
    const columns = Array.from({ length: LANES }, (_, i) => entry - i * LANE)
    if (entry >= out) columns.unshift(out)
    let best = { x: columns[0]!, top: 0, bottom: 0, from }
    let least = Infinity
    for (const x of columns) {
      const start = x === out && entry >= out ? from.row : turn
      const top = Math.min(start, to.row)
      const bottom = Math.max(start, to.row)
      const busy = taken.some((t) => Math.abs(t.x - x) < LANE && t.top < bottom && top < t.bottom && !(t.from === from && t.x === x))
      let cost = busy ? Infinity : 0
      for (const b of busy ? [] : avoid) {
        if ((b.row - from.row) * (b.row - to.row) < 0 && x > b.box.left - CLEAR && x < b.box.left + b.box.width + CLEAR) cost += b.cost
      }
      if (cost < least) {
        least = cost
        best = { x, top, bottom, from }
      }
      if (!cost) break
    }
    taken.push(best)
    return { out, x: best.x }
  })
}
