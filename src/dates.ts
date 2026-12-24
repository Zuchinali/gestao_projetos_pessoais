import type { Status, Task } from '../shared/types.ts'

// Um "dia" é o número de dias desde 1970-01-01 em UTC: somar e comparar dias nunca esbarra em horário de verão.
const DAY_MS = 86_400_000

export const toDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS
export const fromDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)
export const addDays = (date: string, n: number) => fromDay(toDay(date) + n)

/** Hoje, no fuso do aparelho. */
export function today(): string {
  const d = new Date()
  return fromDay(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS)
}

const fmt = (opts: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('pt-BR', { ...opts, timeZone: 'UTC' })
  return (day: number) => f.format(day * DAY_MS).replaceAll('.', '').replace(' de ', ' ')
}
const dayMonth = fmt({ day: 'numeric', month: 'short' })
const dayMonthYear = fmt({ day: 'numeric', month: 'short', year: '2-digit' })

/** "23 dez", ou "23 dez 27" quando não é deste ano. */
export function formatDate(date: string): string {
  return (date.slice(0, 4) === today().slice(0, 4) ? dayMonth : dayMonthYear)(toDay(date)).replace(' de ', ' ')
}

/** "Hoje", "Amanhã", "Ontem" ou a data curta. */
export function formatDue(date: string): string {
  const diff = toDay(date) - toDay(today())
  return diff === 0 ? 'Hoje' : diff === 1 ? 'Amanhã' : diff === -1 ? 'Ontem' : formatDate(date)
}

export const isOverdue = (task: Task, status: Status | undefined) =>
  task.due_date !== null && !status?.done && task.due_date < today()
