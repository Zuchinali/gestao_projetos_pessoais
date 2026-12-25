import { plain } from '../shared/text.ts'
import type { Status, Task } from '../shared/types.ts'
import { addDays, toDay } from './dates.ts'

/**
 * A tarefa `id` e todas as que dependem dela, direto ou por meio de outras. Nenhuma delas pode virar bloqueadora de
 * `id`: fecharia um círculo, que o servidor recusa.
 */
export function dependents(tasks: Task[], id: number): Set<number> {
  const seen = new Set([id])
  // O Set cresce durante a volta, e o for passa também por quem entrou depois.
  for (const blocker of seen) for (const t of tasks) if (t.blocked_by.includes(blocker)) seen.add(t.id)
  return seen
}

/**
 * O que o campo "Bloqueada por" do painel oferece para o texto digitado: as tarefas do espaço cujo título tem todas as
 * palavras (sem acento nem caixa), na ordem do espaço. Ficam de fora a própria tarefa, as que já a bloqueiam, as que
 * fechariam um círculo e as ainda não gravadas (id provisório). Texto vazio não oferece nada.
 */
export function candidates<T extends Task>(tasks: T[], task: Task, text: string): T[] {
  const words = plain(text).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const circle = dependents(tasks, task.id)
  return tasks.filter((t) => {
    if (t.id < 0 || circle.has(t.id) || task.blocked_by.includes(t.id)) return false
    const title = plain(t.title)
    return words.every((w) => title.includes(w))
  })
}

/**
 * O "conflito" de datas de uma dependência: a tarefa começa (no início ou, sem início, no prazo) antes do prazo da que
 * a bloqueia. Sem uma das duas datas não há o que comparar. Começar no dia em que a outra termina não é conflito.
 */
export function startsBefore(task: Task, blocker: Task): boolean {
  const start = task.start_date ?? task.due_date
  return !!start && !!blocker.due_date && start < blocker.due_date
}

export type Dates = Pick<Task, 'id' | 'start_date' | 'due_date'>
/**
 * "Empurrar junto": as datas novas de quem depende de `id`, direto ou por meio de outras, e começaria antes de a
 * bloqueadora terminar. Cada uma anda só o necessário para começar no dia do prazo dela, com a mesma duração. Quem já
 * foi concluída não anda, nem quem depende só dela.
 */
export function pushed(tasks: Task[], statuses: Status[], id: number): Dates[] {
  const done = new Set(statuses.filter((s) => s.done).map((s) => s.id))
  const now = new Map(tasks.map((t) => [t.id, t]))
  const moved = new Map<number, Dates>()
  // A fila cresce durante a volta. Não há círculo (o servidor recusa), então ela acaba.
  const queue = [id]
  for (const blocker of queue) {
    for (const t of tasks) {
      const task = now.get(t.id)!
      if (!t.blocked_by.includes(blocker) || done.has(t.status_id) || !startsBefore(task, now.get(blocker)!)) continue
      const gap = toDay(now.get(blocker)!.due_date!) - toDay((task.start_date ?? task.due_date)!)
      const dates = {
        id: t.id,
        start_date: task.start_date && addDays(task.start_date, gap),
        due_date: task.due_date && addDays(task.due_date, gap),
      }
      moved.set(t.id, dates)
      now.set(t.id, { ...task, ...dates })
      queue.push(t.id)
    }
  }
  return [...moved.values()]
}
