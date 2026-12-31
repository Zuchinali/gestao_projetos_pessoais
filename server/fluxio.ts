import type { DatabaseSync } from 'node:sqlite'
import { addDays } from '../shared/repeat.ts'
import { createApi } from './api.ts'
import { settings } from './db.ts'

const EVERY = 5 * 60_000
const LABEL: Record<string, string> = { bug: 'Bug', sugestao: 'Sugestão', duvida: 'Dúvida', elogio: 'Elogio' }

type Config = { url: string; token: string; spaceId: number }
/** O que se aproveita de cada feedback. Quem enviou também vem na resposta, mas não sai de `read`. */
type Feedback = { id: string; at: Date; category: string; message: string; page: string }
/** `since`: o dia a partir do qual perguntar; `ids`: os que já viraram card desse dia em diante. */
type Seen = { since: string; ids: string[] }

/** A configuração, null se o recurso está desligado, ou a mensagem do que está errado (nunca cita o token). */
export function fluxioConfig(env: NodeJS.ProcessEnv): Config | string | null {
  const { FLUXIO_URL: url, FLUXIO_TOKEN: token, FLUXIO_SPACE_ID: space } = env
  if (!url && !token && !space) return null
  if (!url || !token || !space) return 'defina FLUXIO_URL, FLUXIO_TOKEN e FLUXIO_SPACE_ID (falta alguma).'
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) return 'FLUXIO_URL precisa ser um endereço que comece com https://.'
  if (!/^[1-9]\d{0,14}$/.test(space)) return 'FLUXIO_SPACE_ID precisa ser o número que aparece no endereço do espaço (#/e/<número>/quadro).'
  return { url: url.replace(/\/+$/, ''), token, spaceId: Number(space) }
}

/** Confere a resposta inteira antes de criar qualquer card. As mensagens de erro vão para o registro: sem o conteúdo. */
function read(data: unknown): Feedback[] {
  const items = (data as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) throw new Error('o Fluxio respondeu num formato inesperado.')
  return items.map((f) => {
    const at = new Date(f?.created_at)
    const texts = [f?.feedback_id, f?.category, f?.message, f?.page]
    if (Number.isNaN(at.getTime()) || !texts.every((t) => typeof t === 'string')) throw new Error('o Fluxio mandou um feedback num formato inesperado.')
    return { id: f.feedback_id, at, category: f.category, message: f.message, page: f.page }
  })
}

function cardText(f: Feedback): string {
  const when = f.at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })
  return `${LABEL[f.category] ?? 'Outro'}: ${f.message.trim()}\n\n${f.page ? `Página: \`${f.page}\`\n` : ''}Enviado em ${when}`
}

/** Busca o feedback novo do Fluxio e cria um card para cada um no espaço escolhido. */
export function createFluxio(db: DatabaseSync, { url, token, spaceId }: Config) {
  const store = settings(db)
  const api = createApi(db)
  return {
    /** Diz quantos cards criou. Se algo falha, lança; o que faltou entra na próxima vez. */
    async run(): Promise<number> {
      const seen = JSON.parse(store.get('fluxio') ?? '{"since":"","ids":[]}') as Seen
      const res = await fetch(`${url}/v1/admin/feedback${seen.since && `?since=${seen.since}`}`, {
        headers: { 'X-Admin-Token': token },
        redirect: 'error', // o token não segue para outro endereço
        signal: AbortSignal.timeout(30_000),
      })
      if (!res.ok) throw new Error(`o Fluxio respondeu ${res.status}${res.status === 404 ? ' (confira FLUXIO_URL e FLUXIO_TOKEN)' : ''}.`)
      // O erro do JSON.parse citaria um pedaço da resposta.
      const items = read(await res.json().catch(() => null)).sort((a, b) => a.at.getTime() - b.at.getTime())
      // ponytail: o Fluxio devolve no máximo 500 por pedido, os mais novos; paginar se chegarem mais que isso em dois dias.
      const done = new Set(seen.ids)
      let made = 0
      for (const f of items) {
        if (done.has(f.id)) continue
        // A chave cobre uma queda entre criar o card e anotar que ele foi visto.
        api('POST', 'inbox', new URLSearchParams(), { text: cardText(f), kind: 'task', space_id: spaceId }, `fluxio:${f.id}`)
        done.add(f.id)
        store.set('fluxio', JSON.stringify({ since: seen.since, ids: [...done] }))
        made++
      }
      // Um dia de folga: `since` é só a data, no fuso do banco do Fluxio.
      const newest = items.at(-1)
      if (made && newest) store.set('fluxio', JSON.stringify({ since: addDays(newest.at.toISOString().slice(0, 10), -1), ids: items.map((f) => f.id) }))
      return made
    },
  }
}

/** Ao subir e a cada 5 minutos, se configurado. Falhar aqui nunca derruba o servidor. */
export function startFluxio(db: DatabaseSync, env: NodeJS.ProcessEnv) {
  const config = fluxioConfig(env)
  if (typeof config === 'string') console.warn(`Feedback do Fluxio desligado: ${config}`)
  if (!config || typeof config === 'string') return
  const fluxio = createFluxio(db, config)
  const run = () =>
    void fluxio.run().then(
      (n) => n && console.log(`Feedback do Fluxio: ${n} card(s) criado(s).`),
      (err: unknown) => console.error(`${new Date().toISOString()} Feedback do Fluxio falhou: ${err instanceof Error ? err.message : err}`),
    )
  run()
  setInterval(run, EVERY).unref()
}
