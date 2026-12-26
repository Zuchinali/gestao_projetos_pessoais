import { Bell, CalendarCheck, CalendarDays, Check, Clock } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Agenda, AgendaItem } from '../../shared/types.ts'
import { dayTitle, dueShortcuts, formatDue, today } from '../dates.ts'
import { canPush, pushOn } from '../push.ts'
import { askNotifications, notifyPermission, remind } from '../reminders.ts'
import { href } from '../router.ts'
import { announce, BlockedBadge, colorVar, Dialog, EmptyState, Field, IconButton, Menu, PRIORITIES, RepeatMark } from '../ui.tsx'
import { PriorityFlag } from './TaskPanel.tsx'
import './Today.css'

type Section = { key: Exclude<keyof Agenda, 'idle'>; title: string; items: AgendaItem[] }
/** As listas na ordem da tela; os próximos 7 dias viram uma seção por dia. */
function sections(agenda: Agenda): Section[] {
  // O servidor repete na semana as que começam hoje.
  const week = agenda.week.filter((t) => !agenda.starts.some((s) => s.id === t.id))
  const days = [...new Set(week.map((t) => t.due_date!))]
  const list: Section[] = [
    { key: 'overdue', title: 'Atrasadas', items: agenda.overdue },
    { key: 'today', title: 'Hoje', items: agenda.today },
    { key: 'starts', title: 'Começam hoje', items: agenda.starts },
    // A resposta guardada no aparelho pode ser de antes de esta lista existir.
    { key: 'ongoing', title: 'Em andamento', items: agenda.ongoing ?? [] },
    ...days.map((day): Section => ({ key: 'week', title: dayTitle(day), items: week.filter((t) => t.due_date === day) })),
    { key: 'done', title: 'Concluídas na semana', items: agenda.done },
  ]
  return list.filter((s) => s.items.length > 0)
}
/** O primeiro passo ainda não feito da tarefa. */
const nextStep = (item: AgendaItem) => item.subtasks.find((s) => !s.done && s.title.trim())?.title
const titleOf = (item: AgendaItem) => item.title.trim() || 'Sem título'

/**
 * A tela #/hoje: as tarefas com prazo de todos os espaços, do que já passou ao que vem nos próximos dias, e o que foi
 * concluído na semana. `complete` e `postpone` são os de useAgenda (store.ts): tiram a linha e mostram o aviso com
 * "Desfazer".
 */
export function Today({ agenda, complete, postpone }: {
  agenda: Agenda; complete: (item: AgendaItem) => unknown; postpone: (item: AgendaItem, day: string) => unknown
}) {
  const root = useRef<HTMLDivElement>(null)
  const [permission, setPermission] = useState(notifyPermission)

  /** A tarefa que espera a data de "Escolher data…". */
  const [picking, setPicking] = useState<AgendaItem | null>(null)

  /** A linha vai sumir: o foco passa para o mesmo botão da vizinha (ou para a tela), em vez de cair no começo da página. */
  function focusNeighbour(item: AgendaItem, button: string) {
    const buttons = [...root.current!.querySelectorAll<HTMLElement>(button)]
    const i = buttons.findIndex((b) => b.closest(`[data-row="${item.id}"]`))
    const next = buttons[i + 1] ?? buttons[i - 1] ?? root.current
    setTimeout(() => next?.focus())
  }
  function later(item: AgendaItem, day: string) {
    focusNeighbour(item, 'button.today-later')
    postpone(item, day)
  }
  function finish(item: AgendaItem) {
    focusNeighbour(item, 'button.today-check')
    announce(`Concluída: ${titleOf(item)}`)
    complete(item)
  }

  async function enable() {
    const answer = await askNotifications()
    setPermission(answer)
    // O botão dá lugar ao texto: o foco fica na tela, em vez de cair no começo da página.
    if (answer !== 'default') root.current?.focus()
    // O lembrete de hoje sai já como notificação: é a prova de que ficou ligado.
    if (answer !== 'granted') return
    remind(agenda.overdue.length, agenda.today.length)
    // E liga o aviso da manhã, que chega com o app fechado; a hora se muda em Ajustes.
    if (await canPush()) await pushOn(8).catch(() => {})
  }

  const shown = sections(agenda)
  const idle = agenda.idle ?? []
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
      {shown.map(({ key, title: heading, items }) => (
        <section key={heading}>
          <h2 className="prompt">{heading} <span className="num">{items.length}</span></h2>
          <ul className="today-list">
            {items.map((item) => {
              const title = titleOf(item)
              const step = key === 'done' ? undefined : nextStep(item)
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
                    {step && <p className="today-step">Próximo: {step}</p>}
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
                      {key !== 'done' && item.blocked && <BlockedBadge />}
                    </div>
                  </div>
                  {/* A que está em andamento não tem prazo perto: não há o que adiar. */}
                  {key !== 'done' && key !== 'ongoing' && (
                    <Menu
                      label={`Adiar ${title}`} className="icon-btn today-later" trigger={<Clock size={16} />}
                      items={[
                        // "Hoje" não adia nada. Na que está aqui por começar hoje, o que anda é o início.
                        ...dueShortcuts(key === 'starts' ? item.start_date : item.due_date).slice(1).map(({ label, date }) => ({
                          label, disabled: key !== 'starts' && date === item.due_date, onSelect: () => later(item, date),
                        })),
                        { label: 'Escolher data…', onSelect: () => setPicking(item) },
                      ]}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {idle.length > 0 && (
        <details className="today-idle">
          <summary>Sem próxima data ({idle.length})</summary>
          <p>Espaços em que nenhuma tarefa aberta tem início ou prazo.</p>
          <ul className="today-list">
            {idle.map((s) => (
              <li key={s.id} className="today-row">
                <a className="today-title" href={href({ spaceId: s.id, tab: 'quadro' })}>
                  <span className="dot" style={colorVar(s.color)} /> {s.name}
                </a>
                <span className="today-meta">{s.open === 1 ? '1 aberta' : `${s.open} abertas`}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {picking && (
        <PickDay
          item={picking} onClose={() => setPicking(null)}
          onPick={(day) => {
            setPicking(null)
            later(picking, day)
          }}
        />
      )}
    </div>
  )
}

function PickDay({ item, onPick, onClose }: { item: AgendaItem; onPick: (day: string) => void; onClose: () => void }) {
  const [day, setDay] = useState('')
  return (
    <Dialog title="Adiar para" onClose={onClose}>
      <form className="dialog-body" style={{ padding: 0 }} onSubmit={(e) => { e.preventDefault(); if (day) onPick(day) }}>
        <p className="muted">{titleOf(item)}</p>
        <Field label="Nova data">
          <input type="date" className="input" min={today()} max="9999-12-31" required data-autofocus value={day} onChange={(e) => setDay(e.target.value)} />
        </Field>
        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={!day}>Adiar</button>
        </footer>
      </form>
    </Dialog>
  )
}
