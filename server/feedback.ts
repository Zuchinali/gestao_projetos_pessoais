import type { DatabaseSync } from 'node:sqlite'
import { addDays } from '../shared/repeat.ts'
import { createApi } from './api.ts'
import { settings } from './db.ts'

const EVERY = 5 * 60_000
const LABEL: Record<string, string> = { bug: 'Bug', dificuldade: 'Dificuldade', sugestao: 'Sugestão', duvida: 'Dúvida', elogio: 'Elogio' }

/**
 * De onde vem o feedback. As duas respondem no mesmo endereço e formato.
 * `key` marca o que já virou card: trocar recriaria todos. `email`: o card diz quem enviou.
 */
export const SOURCES = {
  fluxio: { key: 'fluxio', env: 'FLUXIO', name: 'Fluxio', page: 'Página', email: false },
  aiplanner: { key: 'aiplanner', env: 'AIPLANNER', name: 'Ai Planner', page: 'Tela', email: true },
}
type Source = (typeof SOURCES)[keyof typeof SOURCES]
type Config = { url: string; token: string; spaceId: number }
/** O que se aproveita de cada feedback. `email` só é preenchido se a origem pede: sem isso, não sai de `read`. */
type Feedback = { id: string; at: Date; category: string; message: string; page: string; email?: string }
/** `since`: o dia a partir do qual perguntar; `ids`: os que já viraram card desse dia em diante. */
type Seen = { since: string; ids: string[] }

/** A configuração, null se o recurso está desligado, ou a mensagem do que está errado (nunca cita o token). */
export function feedbackConfig({ env: prefix }: Source, env: NodeJS.ProcessEnv): Config | string | null {
  const [url, token, space] = [env[`${prefix}_URL`], env[`${prefix}_TOKEN`], env[`${prefix}_SPACE_ID`]]
  if (!url && !token && !space) return null
  if (!url || !token || !space) return `defina ${prefix}_URL, ${prefix}_TOKEN e ${prefix}_SPACE_ID (falta alguma).`
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) return `${prefix}_URL precisa ser um endereço que comece com https://.`
  if (!/^[1-9]\d{0,14}$/.test(space)) return `${prefix}_SPACE_ID precisa ser o número que aparece no endereço do espaço (#/e/<número>/quadro).`
  return { url: url.replace(/\/+$/, ''), token, spaceId: Number(space) }
}

/** Confere a resposta inteira antes de criar qualquer card. As mensagens de erro vão para o registro: sem o conteúdo. */
function read({ name, email }: Source, data: unknown): Feedback[] {
  const items = (data as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) throw new Error(`o ${name} respondeu num formato inesperado.`)
  return items.map((f) => {
    const at = new Date(f?.created_at)
    const texts = [f?.feedback_id, f?.category, f?.message, f?.page, ...(email ? [f?.user_email] : [])]
    if (Number.isNaN(at.getTime()) || !texts.every((t) => typeof t === 'string')) throw new Error(`o ${name} mandou um feedback num formato inesperado.`)
    return { id: f.feedback_id, at, category: f.category, message: f.message, page: f.page, ...(email && { email: f.user_email }) }
  })
}

function cardText({ page }: Source, f: Feedback): string {
  const when = f.at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })
  // O card aceita 10.000 unidades (um emoji são duas); passar disso falharia em toda rodada e travaria os seguintes.
  const full = f.message.trim() || '(sem texto)'
  const message = full.length > 9000 ? `${full.slice(0, 9000).toWellFormed()}…` : full
  return `${LABEL[f.category] ?? 'Outro'}: ${message}\n\n${f.page ? `${page}: \`${f.page}\`\n` : ''}Enviado ${f.email ? `por ${f.email} ` : ''}em ${when}`
}

/** Busca o feedback novo de uma origem e cria um card para cada um no espaço escolhido. */
export function createFeedback(db: DatabaseSync, source: Source, { url, token, spaceId }: Config) {
  const { key, env, name } = source
  const store = settings(db)
  const api = createApi(db)
  return {
    /** Diz quantos cards criou. Se algo falha, lança; o que faltou entra na próxima vez. */
    async run(): Promise<number> {
      const seen = JSON.parse(store.get(key) ?? '{"since":"","ids":[]}') as Seen
      const res = await fetch(`${url}/v1/admin/feedback${seen.since && `?since=${seen.since}`}`, {
        headers: { 'X-Admin-Token': token },
        redirect: 'error', // o token não segue para outro endereço
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) throw new Error(`o ${name} respondeu ${res.status}${res.status === 404 ? ` (confira ${env}_URL e ${env}_TOKEN)` : ''}.`)
      // O erro do JSON.parse citaria um pedaço da resposta.
      const items = read(source, await res.json().catch(() => null)).sort((a, b) => a.at.getTime() - b.at.getTime())
      // ponytail: a origem devolve no máximo 500 por pedido, os mais novos; paginar se chegarem mais que isso em dois dias.
      const done = new Set(seen.ids)
      let made = 0
      for (const f of items) {
        if (done.has(f.id)) continue
        // A chave cobre uma queda entre criar o card e anotar que ele foi visto.
        api('POST', 'inbox', new URLSearchParams(), { text: cardText(source, f), kind: 'task', space_id: spaceId }, `${key}:${f.id}`)
        done.add(f.id)
        store.set(key, JSON.stringify({ since: seen.since, ids: [...done] }))
        made++
      }
      // Um dia de folga: `since` é só a data, no fuso do banco da origem.
      const newest = items.at(-1)
      if (made && newest) store.set(key, JSON.stringify({ since: addDays(newest.at.toISOString().slice(0, 10), -1), ids: items.map((f) => f.id) }))
      return made
    },
  }
}

/** Ao subir e a cada 5 minutos, cada origem configurada por conta própria. Falhar aqui nunca derruba o servidor. */
export function startFeedback(db: DatabaseSync, env: NodeJS.ProcessEnv) {
  for (const source of Object.values(SOURCES)) {
    const config = feedbackConfig(source, env)
    if (typeof config === 'string') console.warn(`Feedback do ${source.name} desligado: ${config}`)
    if (!config || typeof config === 'string') continue
    const feedback = createFeedback(db, source, config)
    const run = () =>
      void feedback.run().then(
        (n) => n && console.log(`Feedback do ${source.name}: ${n} card(s) criado(s).`),
        (err: unknown) => console.error(`${new Date().toISOString()} Feedback do ${source.name} falhou: ${err instanceof Error ? err.message : err}`),
      )
    run()
    setInterval(run, EVERY).unref()
  }
}
