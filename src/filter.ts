import type { Priority, Status, Task } from '../shared/types.ts'
import { isOverdue } from './dates.ts'

/** Sem acentos nem maiúsculas. */
export const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Filtro do Quadro e do Gantt. Dentro de etiquetas e de prioridades basta uma bater; entre os grupos, todos valem. */
export type TaskFilter = { text: string; tags: string[]; priorities: Priority[]; overdue: boolean }
export const NO_FILTER: TaskFilter = { text: '', tags: [], priorities: [], overdue: false }

export const isFiltering = (f: TaskFilter) =>
  f.text.trim() !== '' || f.tags.length > 0 || f.priorities.length > 0 || f.overdue

/** Põe o item na lista, ou tira se já estava. */
export const toggle = <T>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])

/** As tarefas que passam no filtro, na mesma ordem. Sem filtro devolve a própria lista (quem memoriza não redesenha). */
export function filterTasks<T extends Task>(tasks: T[], statuses: Status[], f: TaskFilter): T[] {
  if (!isFiltering(f)) return tasks
  const words = plain(f.text).split(/\s+/).filter(Boolean)
  const byId = new Map(statuses.map((s) => [s.id, s]))
  return tasks.filter((t) => {
    const title = plain(t.title)
    return (
      words.every((w) => title.includes(w)) &&
      (!f.tags.length || f.tags.some((tag) => t.tags.includes(tag))) &&
      (!f.priorities.length || f.priorities.includes(t.priority)) &&
      (!f.overdue || isOverdue(t, byId.get(t.status_id)))
    )
  })
}
