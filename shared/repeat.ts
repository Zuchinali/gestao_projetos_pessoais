import type { Repeat } from './types.ts'

/**
 * A repetição como o banco guarda: a unidade, ':N' se for a cada N (2 a 99) e '@done' se conta a partir do dia em que
 * foi concluída, e não do prazo. 'workday' (dias úteis: segunda a sexta) não leva nem um nem outro.
 * ponytail: feriado conta como dia útil; uma lista de feriados só se isso incomodar.
 */
const FORMAT = /^(?:workday|(day|week|month|year)(?::([2-9]|[1-9]\d))?(@done)?)$/
export type Unit = 'day' | 'workday' | 'week' | 'month' | 'year'
export type Rule = { unit: Unit; every: number; fromDone: boolean }
/** null = não repete, ou texto que não é uma repetição. */
export function parseRepeat(repeat: Repeat): Rule | null {
  const m = FORMAT.exec(repeat)
  return m && { unit: (m[1] ?? 'workday') as Unit, every: Number(m[2] ?? 1), fromDone: Boolean(m[3]) }
}
export const formatRepeat = ({ unit, every, fromDone }: Rule): Repeat =>
  unit === 'workday' ? unit : `${unit}${every > 1 ? `:${every}` : ''}${fromDone ? '@done' : ''}`

const NAMES: Record<Unit, [one: string, many: string]> = {
  day: ['todo dia', 'dias'], workday: ['dias úteis', ''], week: ['toda semana', 'semanas'], month: ['todo mês', 'meses'], year: ['todo ano', 'anos'],
}
/** "toda semana", "a cada 3 meses", "a cada 2 semanas após concluir"; '' se não repete. */
export function repeatLabel(repeat: Repeat): string {
  const rule = parseRepeat(repeat)
  if (!rule) return ''
  const [one, many] = NAMES[rule.unit]
  return `${rule.every > 1 ? `a cada ${rule.every} ${many}` : one}${rule.fromDone ? ' após concluir' : ''}`
}

// Um "dia" é o número de dias desde 1970-01-01 em UTC: somar e comparar dias nunca esbarra em horário de verão.
const DAY_MS = 86_400_000
export const toDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS
export const fromDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)
export const addDays = (date: string, n: number) => fromDay(toDay(date) + n)

const pad = (n: number, size = 2) => String(n).padStart(size, '0')
/** Meses desde o ano 0: posição do mês na linha do tempo. */
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1

/** `date` + n meses. Se o dia não existe no mês de chegada, fica o último dia dele (31 jan + 1 mês = 28 ou 29 fev). */
function addMonths(date: string, n: number): string {
  const months = monthIndex(date) + n
  const year = Math.floor(months / 12)
  const month = months % 12
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]!
  return `${pad(year, 4)}-${pad(month + 1)}-${pad(Math.min(Number(date.slice(8)), last))}`
}

/**
 * A primeira data da série `date` + k intervalos (k >= 1) que cai DEPOIS de `today`. Datas em AAAA-MM-DD.
 * Mês e ano contam sempre a partir de `date` (date + k meses), sem acumular: 31 jan, 28 fev, 31 mar.
 * ponytail: quem chama guarda na tarefa seguinte só a data dela, então depois de um mês curto o dia fica o menor
 * (31 jan, 28 fev, 28 mar). Guardar o dia original da série na tarefa se isso incomodar.
 * Contando da conclusão, a série parte de `today`. Em dias úteis, é o primeiro depois de `date` e de `today`.
 */
export function nextDate(date: string, repeat: Repeat, today: string): string {
  const { unit, every, fromDone } = parseRepeat(repeat)!
  if (unit === 'workday') {
    let day = Math.max(toDay(date), toDay(today)) + 1
    while ((day + 4) % 7 === 0 || (day + 4) % 7 === 6) day++ // 1970-01-01 foi quinta: 0 é domingo, 6 é sábado
    return fromDay(day)
  }
  if (fromDone) date = today
  const days = unit === 'day' || unit === 'week'
  const step = every * { day: 1, week: 7, month: 1, year: 12 }[unit]
  const add = (k: number) => (days ? addDays : addMonths)(date, step * k)
  // Até o intervalo em que `today` está, tudo já passou: só ele e o seguinte podem ser a resposta.
  const gap = days ? toDay(today) - toDay(date) : monthIndex(today) - monthIndex(date)
  const k = Math.max(1, Math.floor(gap / step))
  return add(k) > today ? add(k) : add(k + 1)
}
