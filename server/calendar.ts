// Os prazos num calendário de fora (iCalendar, RFC 5545): Google Agenda, celular, Outlook.
import type { DatabaseSync } from 'node:sqlite'
import { addDays } from '../shared/repeat.ts'

const escape = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\r\n?|\n/g, '\\n').replace(/\p{Cc}/gu, '')

/** Linha de até 75 bytes; o que passa continua na de baixo, depois de um espaço. Nunca corta uma letra ao meio. */
function fold(line: string): string {
  let out = ''
  let size = 0
  for (const c of line) {
    const n = Buffer.byteLength(c)
    if (size + n > 74) {
      out += '\r\n '
      size = 1
    }
    out += c
    size += n
  }
  return out
}

/** Todas as tarefas com prazo ainda não concluídas, fora as de espaço arquivado, cada uma como um dia inteiro. */
export function calendar(db: DatabaseSync, origin: string, now = new Date()): string {
  const compact = (date: string) => date.replaceAll('-', '')
  const stamp = `${now.toISOString().replace(/[-:]|\.\d+/g, '')}`
  const rows = db.prepare(`SELECT t.id, t.title, t.due_date, t.space_id, s.name AS space FROM tasks t
    JOIN statuses st ON st.id = t.status_id JOIN spaces s ON s.id = t.space_id
    WHERE t.due_date IS NOT NULL AND st.done = 0 AND s.archived = 0 ORDER BY t.due_date, t.id`).all() as
    { id: number; title: string; due_date: string; space_id: number; space: string }[]
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Projetos//Prazos//PT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Projetos', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
    ...rows.flatMap((t) => {
      const link = `${origin}/#/e/${t.space_id}/quadro/${t.id}`
      return [
        'BEGIN:VEVENT', `UID:tarefa-${t.id}@projetos`, `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${compact(t.due_date)}`, `DTEND;VALUE=DATE:${compact(addDays(t.due_date, 1))}`,
        `SUMMARY:${escape(t.title)}`, `DESCRIPTION:${escape(`${t.space}\n${link}`)}`, `URL:${link}`, 'TRANSP:TRANSPARENT', 'END:VEVENT',
      ]
    }),
    'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}
