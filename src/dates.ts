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

const weekdayName = fmt({ weekday: 'long' })
/** O título de um dia próximo: "Amanhã", ou "Quinta, 31". */
export function dayTitle(date: string): string {
  if (date === addDays(today(), 1)) return 'Amanhã'
  const name = weekdayName(toDay(date)).split('-')[0]!
  return `${name[0]!.toUpperCase()}${name.slice(1)}, ${Number(date.slice(8))}`
}

/** Os atalhos de prazo de uma tarefa. "+1 semana" conta do prazo que ela tem, ou de hoje, se não tem ou já passou. */
export function dueShortcuts(due: string | null): { label: string; date: string }[] {
  const now = today()
  return [
    { label: 'Hoje', date: now },
    { label: 'Amanhã', date: addDays(now, 1) },
    { label: '+1 semana', date: addDays(due && due > now ? due : now, 7) },
  ]
}
/** A segunda-feira que vem (nunca hoje). 1970-01-01 foi quinta. */
export const nextMonday = () => fromDay(toDay(today()) + 7 - ((toDay(today()) + 3) % 7))

/** O que gravar para a tarefa vencer em `due`: o início nunca fica depois do prazo. */
export const duePatch = (task: Pick<Task, 'start_date'>, due: string | null): Partial<Pick<Task, 'start_date' | 'due_date'>> =>
  due && task.start_date && due < task.start_date ? { start_date: due, due_date: due } : { due_date: due }

export const isOverdue = (task: Task, status: Status | undefined) =>
  task.due_date !== null && !status?.done && task.due_date < today()
