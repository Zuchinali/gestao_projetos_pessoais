import { Dialog } from '../ui.tsx'

/**
 * A tecla T no Gantt: o ouvinte de atalhos do App dispara este evento em `window`, e o Gantt o ouve para rolar até hoje:
 * addEventListener(GANTT_TODAY, goToday).
 */
export const GANTT_TODAY = 'gantt-hoje'

/** Os atalhos de uma tecla e o Ctrl+K moram no ouvinte do Shell (src/App.tsx); os do Quadro e do Gantt, nas telas deles. */
const GROUPS: [title: string, rows: [keys: string[], does: string][]][] = [
  ['Em qualquer tela', [
    [['1', '2', '3', '4'], 'Quadro, Gantt, Docs e Bookmarks'],
    [['H'], 'Hoje: o que está atrasado e o que vence nos próximos dias'],
    [['N'], 'Nova tarefa'],
    [['I'], 'Anotar uma ideia na caixa de entrada'],
    [['Ctrl', 'K'], 'Buscar em tudo, ir para um espaço ou rodar uma ação'],
    [['/'], 'Filtrar as tarefas; nos Docs e nos Bookmarks, buscar; sem campo na tela, buscar em tudo'],
    [['T'], 'No Gantt, ir para hoje'],
    [['?'], 'Abrir esta lista'],
  ]],
  ['Quadro, com o foco num cartão', [
    [['Setas'], 'Andar de cartão em cartão'],
    [['Enter'], 'Abrir a tarefa'],
    [['Espaço'], 'Pegar o cartão: as setas levam, Espaço solta'],
    [['Esc'], 'Cancelar o arraste'],
  ]],
  ['Gantt, com o foco numa barra', [
    [['Setas laterais'], 'Mover a barra 1 dia'],
    [['Shift + setas'], 'Mudar a duração'],
    [['Enter'], 'Abrir a tarefa'],
  ]],
]

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Atalhos" onClose={onClose}>
      {GROUPS.map(([title, rows]) => (
        <section key={title} className="keys">
          <h3 className="prompt">{title}</h3>
          <dl>
            {rows.map(([keys, does]) => (
              <div key={does}>
                <dt>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Dialog>
  )
}
