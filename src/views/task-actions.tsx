import { CalendarCheck, CalendarDays, CopyPlus, FolderInput, Link } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import type { Space, Task } from '../../shared/types.ts'
import { duePatch, dueShortcuts, formatDue, today } from '../dates.ts'
import { href } from '../router.ts'
import type { SpaceStore } from '../store.ts'
import { colorVar, copyText, Dialog, toast, type MenuItem } from '../ui.tsx'

/** O que espera a escolha do espaço de destino (`from` = o de agora, que não é oferecido); null = janela fechada. */
type Moving = { from: number; text: string; move: (to: Space) => void }
let moving: Moving | null = null
const listeners = new Set<() => void>()
function setMoving(next: Moving | null) {
  moving = next
  listeners.forEach((l) => l())
}
/** Abre a janela "Mover para outro espaço". */
export const pickSpace = (next: Moving) => setMoving(next)
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** Muda o prazo por um atalho ("Hoje", "Amanhã", "+1 semana"), com "Desfazer" no aviso. */
export const setDue = (store: SpaceStore, task: Task, due: string) =>
  store.changeDates(task.id, duePatch(task, due), `Prazo: ${formatDue(due).toLowerCase()}`)
export const dueItems = (store: SpaceStore, task: Task): MenuItem => ({
  group: 'Prazo',
  items: dueShortcuts(task.due_date).map(({ label, date }) => ({
    label, icon: <CalendarDays size={16} />, checked: task.due_date === date,
    onSelect: () => { if (task.due_date !== date) void setDue(store, task, date) },
  })),
})

/**
 * As ações que valem para a tarefa em qualquer lugar (menu do cartão e menu do painel): espalhe o resultado nos itens
 * do Menu. `onLeave` roda antes de a tarefa sair desta tela, ao ser movida para outro espaço: o painel passa o onClose
 * dele, para não ficar aberto numa tarefa que saiu.
 */
export function taskActions(store: SpaceStore, task: Task, { onLeave }: { onLeave?: () => void } = {}): MenuItem[] {
  // Tarefa ainda não gravada (id provisório): não há o que copiar, mover nem para onde apontar.
  const disabled = task.id < 0
  const done = store.data?.statuses.find((s) => s.id === task.status_id)?.done
  // Com início ou prazo até hoje ela já está na tela Hoje.
  const there = [task.start_date, task.due_date].some((date) => date && date <= today())
  return [
    {
      // Muda só o início: o prazo combinado fica como está.
      label: 'Fazer hoje', icon: <CalendarCheck size={16} />, disabled: disabled || done || there,
      onSelect: () => void store.changeDates(task.id, { start_date: today() }, 'Começa hoje'),
    },
    {
      label: 'Duplicar', icon: <CopyPlus size={16} />, disabled,
      onSelect: async () => {
        // O aviso vale também para o painel, que fica na frente do cartão novo.
        if (await store.duplicateTask(task)) toast('Tarefa duplicada.')
      },
    },
    { label: 'Mover para outro espaço…', icon: <FolderInput size={16} />, disabled, onSelect: () => pickSpace({
      from: store.spaceId,
      text: `“${task.title}” vai para a primeira coluna não concluída do espaço escolhido.` +
        // Dependência vale dentro de um espaço: o servidor corta as dela ao mover, e mover de volta não as devolve.
        (store.blockers(task).length + store.blocking(task).length > 0 ? ' As dependências dela neste espaço serão removidas.' : ''),
      move: async (to) => {
        onLeave?.()
        if (await store.moveTaskToSpace(task.id, to.id)) toast(`Movida para ${to.name}`)
      },
    }) },
    {
      label: 'Copiar link', icon: <Link size={16} />, disabled,
      onSelect: () => void copyText(new URL(href({ spaceId: store.spaceId, tab: 'quadro', itemId: task.id }), location.href).href),
    },
  ]
}

/** A janela de "Mover para outro espaço…". Montada uma vez, no App, que tem a lista de espaços. */
export function TaskActionsHost({ spaces }: { spaces: Space[] }) {
  const m = useSyncExternalStore(subscribe, () => moving)
  if (!m) return null
  const others = spaces.filter((s) => s.id !== m.from && !s.archived)
  const move = (to: Space) => {
    setMoving(null)
    m.move(to)
  }
  return (
    <Dialog title="Mover para outro espaço" onClose={() => setMoving(null)}>
      {others.length ? (
        <>
          <p className="muted">{m.text}</p>
          <ul className="pick-list">
            {others.map((s, i) => (
              <li key={s.id}>
                <button type="button" className="menu-item" data-autofocus={i === 0 || undefined} onClick={() => move(s)}>
                  <span className="dot" style={colorVar(s.color)} />
                  <span>{s.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="muted">Não há outro espaço. Crie um na barra lateral.</p>
      )}
    </Dialog>
  )
}
