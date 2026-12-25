import { useEffect, useRef, useState } from 'react'
import type { Agenda } from '../shared/types.ts'
import { read, useNet } from './api.ts'
import { today } from './dates.ts'
import { notify } from './pwa.ts'
import { go, href } from './router.ts'
import { recall, remember, toast } from './ui.tsx'

/** "3 atrasadas e 2 para hoje". Só uma das partes quando a outra é zero; '' quando não há nada. */
export function reminderText(overdue: number, due: number): string {
  return [overdue && `${overdue} ${overdue === 1 ? 'atrasada' : 'atrasadas'}`, due && `${due} para hoje`].filter(Boolean).join(' e ')
}

/**
 * A permissão de notificação do navegador: 'default' = ainda não decidida; null = aqui não há como notificar.
 * O Chrome do Android (e Edge, Samsung, Opera) só notifica por service worker, e `new Notification` lança erro: lá
 * só conta com o service worker já no comando da página (public/sw.js; notify() em pwa.ts notifica por ele). Sem ele
 * (http pelo IP de casa, primeira abertura) fica só o aviso na tela.
 */
export const notifyPermission = (): NotificationPermission | null =>
  'Notification' in globalThis && (!/Android.*Chrome\//.test(navigator.userAgent) || navigator.serviceWorker?.controller)
    ? Notification.permission
    : null

/** Pergunta ao navegador se pode notificar (só vale a partir de um clique) e devolve a resposta. */
export async function askNotifications(): Promise<NotificationPermission | null> {
  await Notification.requestPermission()
  return notifyPermission()
}

// O dia do último lembrete neste aparelho: o aviso na tela e a notificação, cada um com o seu, porque a permissão pode
// chegar depois de o aviso do dia já ter saído. A cópia em memória vale onde o navegador não deixa guardar.
const SEEN = 'lembrete'
const NOTIFIED = 'lembrete-notificado'
const said = new Map<string, string>()

/**
 * O lembrete do dia: chame a cada leitura da agenda, com quantas estão atrasadas e quantas vencem hoje. Só a primeira
 * chamada de cada dia neste aparelho avisa ("3 atrasadas e 2 para hoje · Ver"); com a permissão dada, o mesmo texto sai
 * também como notificação do navegador. O dia conta mesmo sem nada a avisar: tarefa criada depois não dispara lembrete.
 * ponytail: só com o app aberto; com ele fechado precisa de push (fase de publicação).
 */
export function remind(overdue: number, due: number) {
  const day = today()
  const text = reminderText(overdue, due)
  const first = (key: string) => {
    // Os dois: a memória desta aba pode ser de ontem, com outra aba já tendo avisado hoje.
    if (said.get(key) === day || recall(key) === day) return false
    said.set(key, day)
    remember(key, day)
    return true
  }
  // Com a aba escondida o aviso sumiria sem ser visto: o dia não é gasto, e a leitura da volta do foco avisa.
  // Na própria tela Hoje o "Ver" não levaria a lugar nenhum.
  if (globalThis.document?.visibilityState !== 'hidden' && first(SEEN) && text && location.hash !== href({ page: 'hoje' })) {
    toast(text, 'info', { action: { label: 'Ver', run: () => go({ page: 'hoje' }) } })
  }
  if (notifyPermission() !== 'granted' || !first(NOTIFIED) || !text) return
  // Pelo service worker, onde há um; o clique abre a tela Hoje. Se o navegador recusar (notify devolve false), fica só
  // o aviso na tela.
  void notify(text, href({ page: 'hoje' }))
}

const GAP = 5000

/**
 * Quantas tarefas estão atrasadas ou vencem hoje (o número ao lado de "Hoje") o dia em que isso foi contado e
 * quantas atrasadas há em cada espaço (`late`). Lê a
 * agenda ao abrir, ao voltar o foco, quando as gravações terminam e quando o dia vira com o app aberto, no máximo uma
 * vez a cada 5 s; cada leitura passa pelo lembrete do dia. Use uma vez só no app (o Shell).
 */
export function useAgendaCount(): { count: number; day: string; late: Record<number, number> } {
  const [state, setState] = useState(() => ({ count: 0, day: today(), late: {} as Record<number, number> }))
  const [asked, setAsked] = useState(0)
  const ready = useNet((n) => n.pending === 0 && !n.offline && !n.locked)
  const last = useRef(0)

  useEffect(() => {
    const ask = () => setAsked((n) => n + 1)
    const onFocus = () => {
      if (document.visibilityState === 'visible') ask()
    }
    addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    // A virada do dia: o que vencia hoje passa a atrasado, e o lembrete do dia novo sai.
    const clock = setInterval(() => {
      if (today() !== state.day) ask()
    }, 60_000)
    return () => {
      removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
      clearInterval(clock)
    }
  }, [state.day])

  // Com gravação na fila a resposta já nasceria velha; sem conexão ou sem sessão, read() ficaria esperando a cada pedido.
  // Quando a fila esvazia, a conexão volta ou a senha entra, o estado da rede muda e a leitura é feita.
  useEffect(() => {
    if (!ready) return
    let live = true
    const timer = setTimeout(async () => {
      last.current = Date.now()
      const agenda = await read<Agenda>('agenda').catch(() => null) // erro do servidor: o número fica como está
      if (!live || !agenda) return
      const [overdue, due] = [agenda.overdue.length, agenda.today.length]
      const late: Record<number, number> = {}
      for (const t of agenda.overdue) late[t.space_id] = (late[t.space_id] ?? 0) + 1
      const next = { count: overdue + due, day: today(), late }
      setState((s) => (JSON.stringify(s) === JSON.stringify(next) ? s : next))
      remind(overdue, due)
    }, Math.max(0, last.current + GAP - Date.now()))
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [ready, asked])

  return state
}
