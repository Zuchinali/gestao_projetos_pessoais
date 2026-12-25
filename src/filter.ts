import { plain } from '../shared/text.ts'
import type { Priority, Status, Task } from '../shared/types.ts'
import { isOverdue } from './dates.ts'

export { plain }

/** Filtro do Quadro e do Gantt. Dentro de etiquetas e de prioridades basta uma bater; entre os grupos, todos valem. */
export type TaskFilter = { text: string; tags: string[]; priorities: Priority[]; overdue: boolean; /** Sem prazo (nunca junto com `overdue`). */ noDue: boolean; /** Não concluídas e sem ninguém bloqueando. */ free: boolean }
export const NO_FILTER: TaskFilter = { text: '', tags: [], priorities: [], overdue: false, noDue: false, free: false }

export const isFiltering = (f: TaskFilter) =>
  f.text.trim() !== '' || f.tags.length > 0 || f.priorities.length > 0 || f.overdue || f.noDue || f.free

/** Põe o item na lista, ou tira se já estava. */
export const toggle = <T>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item])

/**
 * O que uma tarefa nova herda do filtro ligado, para aparecer na lista: a etiqueta e a prioridade, se há só uma de cada.
 * Do resto (texto, atraso, várias etiquetas) não dá para saber o que a pessoa quer.
 */
export const inherit = (f: TaskFilter): Partial<Pick<Task, 'tags' | 'priority'>> => ({
  ...(f.tags.length === 1 && { tags: f.tags }),
  ...(f.priorities.length === 1 && { priority: f.priorities[0] }),
})

/** Onde o texto do filtro procura: título, descrição, etiquetas e subtarefas. */
const textOf = (t: Task) => plain([t.title, t.description, ...t.tags, ...t.subtasks.map((s) => s.title)].join('\n'))

/** As tarefas que passam no filtro, na mesma ordem. `tasks` são todas as do espaço ("livres" olha quem bloqueia). Sem filtro devolve a própria lista (quem memoriza não redesenha). */
export function filterTasks<T extends Task>(tasks: T[], statuses: Status[], f: TaskFilter): T[] {
  if (!isFiltering(f)) return tasks
  const words = plain(f.text).split(/\s+/).filter(Boolean)
  const byId = new Map(statuses.map((s) => [s.id, s]))
  const open = new Set(f.free ? tasks.filter((t) => !byId.get(t.status_id)?.done).map((t) => t.id) : [])
  return tasks.filter((t) => {
    const text = words.length ? textOf(t) : ''
    return (
      words.every((w) => text.includes(w)) &&
      (!f.tags.length || f.tags.some((tag) => t.tags.includes(tag))) &&
      (!f.priorities.length || f.priorities.includes(t.priority)) &&
      (!f.overdue || isOverdue(t, byId.get(t.status_id))) &&
      (!f.noDue || t.due_date === null) &&
      (!f.free || (open.has(t.id) && !t.blocked_by.some((b) => open.has(b))))
    )
  })
}
