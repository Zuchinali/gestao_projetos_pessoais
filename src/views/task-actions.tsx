import { CopyPlus, FolderInput, Link } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import type { Space, Task } from '../../shared/types.ts'
import { href } from '../router.ts'
import type { SpaceStore } from '../store.ts'
import { colorVar, copyText, Dialog, toast, type MenuItem } from '../ui.tsx'

/** A tarefa que espera a escolha do espaço de destino; null = janela fechada. */
type Moving = { store: SpaceStore; task: Task; onLeave?: () => void }
let moving: Moving | null = null
const listeners = new Set<() => void>()
function setMoving(next: Moving | null) {
  moving = next
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/**
 * As ações que valem para a tarefa em qualquer lugar (menu do cartão e menu do painel): espalhe o resultado nos itens
 * do Menu. `onLeave` roda antes de a tarefa sair desta tela, ao ser movida para outro espaço: o painel passa o onClose
 * dele, para não ficar aberto numa tarefa que saiu.
 */
export function taskActions(store: SpaceStore, task: Task, { onLeave }: { onLeave?: () => void } = {}): MenuItem[] {
  // Tarefa ainda não gravada (id provisório): não há o que copiar, mover nem para onde apontar.
  const disabled = task.id < 0
  return [
    {
      label: 'Duplicar', icon: <CopyPlus size={16} />, disabled,
      onSelect: async () => {
        // O aviso vale também para o painel, que fica na frente do cartão novo.
        if (await store.duplicateTask(task)) toast('Tarefa duplicada.')
      },
    },
    { label: 'Mover para outro espaço…', icon: <FolderInput size={16} />, disabled, onSelect: () => setMoving({ store, task, onLeave }) },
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
  const others = spaces.filter((s) => s.id !== m.store.spaceId)
  const move = async (to: Space) => {
    setMoving(null)
    m.onLeave?.()
    if (await m.store.moveTaskToSpace(m.task.id, to.id)) toast(`Movida para ${to.name}`)
  }
  return (
    <Dialog title="Mover para outro espaço" onClose={() => setMoving(null)}>
      {others.length ? (
        <>
          <p className="muted">
            “{m.task.title}” vai para a primeira coluna não concluída do espaço escolhido.
            {/* Dependência vale dentro de um espaço: o servidor corta as dela ao mover, e mover de volta não as devolve. */}
            {m.store.blockers(m.task).length + m.store.blocking(m.task).length > 0 && ' As dependências dela neste espaço serão removidas.'}
          </p>
          <ul className="pick-list">
            {others.map((s, i) => (
              <li key={s.id}>
                <button type="button" className="menu-item" data-autofocus={i === 0 || undefined} onClick={() => void move(s)}>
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
