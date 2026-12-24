import { Bell, CalendarCheck, CalendarDays, Check } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Agenda, AgendaItem } from '../../shared/types.ts'
import { formatDue } from '../dates.ts'
import { askNotifications, notifyPermission, remind } from '../reminders.ts'
import { href } from '../router.ts'
import { announce, colorVar, EmptyState, IconButton, PRIORITIES, RepeatMark } from '../ui.tsx'
import { PriorityFlag } from './TaskPanel.tsx'
import './Today.css'

const SECTIONS: [key: keyof Agenda, title: string][] = [
  ['overdue', 'Atrasadas'],
  ['today', 'Hoje'],
  ['week', 'Próximos 7 dias'],
  ['done', 'Concluídas na semana'],
]
const titleOf = (item: AgendaItem) => item.title.trim() || 'Sem título'

/**
 * A tela #/hoje: as tarefas com prazo de todos os espaços, do que já passou ao que vem nos próximos dias, e o que foi
 * concluído na semana. `complete` é o de useAgenda (store.ts): tira a linha e mostra "Concluída · Desfazer".
 */
export function Today({ agenda, complete }: { agenda: Agenda; complete: (item: AgendaItem) => unknown }) {
  const root = useRef<HTMLDivElement>(null)
  const [permission, setPermission] = useState(notifyPermission)

  function finish(item: AgendaItem) {
    // A linha vai sumir: o foco passa para o botão da vizinha (ou para a tela), em vez de cair no começo da página.
    const buttons = [...root.current!.querySelectorAll<HTMLElement>('button.today-check')]
    const i = buttons.findIndex((b) => b.closest(`[data-row="${item.id}"]`))
    const next = buttons[i + 1] ?? buttons[i - 1] ?? root.current
    setTimeout(() => next?.focus())
    announce(`Concluída: ${titleOf(item)}`)
    complete(item)
  }

  async function enable() {
    const answer = await askNotifications()
    setPermission(answer)
    // O botão dá lugar ao texto: o foco fica na tela, em vez de cair no começo da página.
    if (answer !== 'default') root.current?.focus()
    // O lembrete de hoje sai já como notificação: é a prova de que ficou ligado.
    if (answer === 'granted') remind(agenda.overdue.length, agenda.today.length)
  }

  const shown = SECTIONS.filter(([key]) => agenda[key].length > 0)
  return (
    <div ref={root} className="today" tabIndex={-1}>
      {permission && (
        <header className="today-head">
          {permission === 'default' ? (
            <button type="button" className="btn" onClick={() => void enable()}><Bell size={16} /> Ativar avisos</button>
          ) : (
            <p className="today-note" role="status">{permission === 'granted' ? 'Avisos ativados' : 'Avisos bloqueados no navegador'}</p>
          )}
        </header>
      )}
      {shown.length === 0 && <EmptyState icon={<CalendarCheck size={24} />} title="Nada para hoje." />}
      {shown.map(([key, heading]) => (
        <section key={key}>
          <h2 className="prompt">{heading} <span className="num">{agenda[key].length}</span></h2>
          <ul className="today-list">
            {agenda[key].map((item) => {
              const title = titleOf(item)
              const priority = PRIORITIES.find((p) => p.value === item.priority)!.label
              return (
                <li key={item.id} data-row={item.id} className="today-row">
                  {key === 'done' ? (
                    <span className="today-check" aria-hidden><Check size={16} /></span>
                  ) : item.done_status_id === null ? (
                    // O espaço não tem coluna concluída: não há para onde levar a tarefa. O lugar do botão fica, para os títulos alinharem.
                    <span className="today-check" />
                  ) : (
                    <IconButton label={`Concluir ${title}`} className="today-check" onClick={() => finish(item)}><Check size={16} /></IconButton>
                  )}
                  <div className="today-main">
                    <a className="today-title" href={href({ spaceId: item.space_id, tab: 'quadro', itemId: item.id })}>{title}</a>
                    <div className="today-meta">
                      <span><span className="sr-only">Espaço: </span>{item.space}</span>
                      <span className="status" style={colorVar(item.status.color)}><span>{item.status.name}</span></span>
                      {item.due_date && (
                        <span className={key === 'overdue' ? 'today-late' : undefined}>
                          <CalendarDays size={14} aria-hidden />
                          {key === 'overdue' ? 'Atrasada · ' : <span className="sr-only">Prazo: </span>}
                          {formatDue(item.due_date)}
                        </span>
                      )}
                      {item.priority > 0 && (
                        <span><PriorityFlag value={item.priority} /><span className="sr-only">Prioridade: </span>{priority}</span>
                      )}
                      <RepeatMark repeat={item.repeat} />
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
