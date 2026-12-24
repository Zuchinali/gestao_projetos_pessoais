import { plain } from '../shared/text.ts'
import type { Task } from '../shared/types.ts'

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
