// O aviso da manhã com o app fechado (Web Push): cifra, assinatura e a hora de enviar. Só módulos do próprio Node.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type JsonWebKey } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { reminderText } from '../shared/text.ts'
import { HttpError } from './api.ts'
import { settings } from './db.ts'

type Sub = { endpoint: string; p256dh: string; auth: string; hour: number; tz: string; origin: string; sent_day: string }

/** Quantas horas depois da pedida o aviso ainda vale: o servidor podia estar reiniciando na hora certa. */
const WINDOW = 3
const EVERY = 5 * 60_000
/** Os serviços de aviso dos navegadores. O endereço vem da tela, e o servidor não faz pedido a mais ninguém. */
const SERVICES = /^(fcm\.googleapis\.com|jmt\d+\.google\.com|[\w-]+\.push\.services\.mozilla\.com|[\w-]+\.push\.apple\.com|[\w.-]+\.notify\.windows\.com)$/

const b64 = (data: string | Uint8Array) => Buffer.from(data as string).toString('base64url')

/** A mensagem cifrada para um aparelho (RFC 8291, aes128gcm): nem o serviço de avisos lê. `fixed` é só para o teste. */
export function encrypt(text: string, p256dh: string, auth: string, fixed?: { salt: Buffer; key: Buffer }): Buffer {
  const theirs = Buffer.from(p256dh, 'base64url')
  const ours = createECDH('prime256v1')
  if (fixed) ours.setPrivateKey(fixed.key)
  else ours.generateKeys()
  const salt = fixed?.salt ?? randomBytes(16)
  const hkdf = (secret: Buffer, s: Buffer, info: Buffer | string, size: number) => Buffer.from(hkdfSync('sha256', secret, s, info, size))
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours.getPublicKey()])
  const secret = hkdf(ours.computeSecret(theirs), Buffer.from(auth, 'base64url'), info, 32)
  const cipher = createCipheriv('aes-128-gcm', hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(secret, salt, 'Content-Encoding: nonce\0', 12))
  const head = Buffer.from([0, 0, 16, 0, 65]) // registro de 4096 bytes; chave pública de 65
  // O 2 no fim do texto marca o último (e único) registro.
  return Buffer.concat([salt, head, ours.getPublicKey(), cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
}

/** Dia e hora em `tz`: ['2026-12-25', 8]. Fuso desconhecido lança erro. */
function clock(now: Date, tz: string): [day: string, hour: number] {
  const s = new Intl.DateTimeFormat('sv', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(now)
  return [s.slice(0, 10), Number(s.slice(11, 13))]
}

export function createPush(db: DatabaseSync, send: typeof fetch = fetch) {
  const store = settings(db)
  /** A identidade deste servidor nos serviços de aviso: nasce no primeiro uso e fica no banco. */
  function identity() {
    let saved = store.get('vapid')
    if (!saved) {
      saved = JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' }))
      store.set('vapid', saved)
    }
    const jwk = JSON.parse(saved) as JsonWebKey
    const publicKey = b64(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]))
    return { publicKey, key: createPrivateKey({ key: jwk, format: 'jwk' }) }
  }
  const drop = (endpoint: string) => db.prepare('DELETE FROM push WHERE endpoint = ?').run(endpoint)

  /** Entrega um aviso. false = não chegou ao serviço agora. Aparelho que não existe mais lá sai da lista. */
  async function deliver(sub: Sub, body: string, count: number): Promise<boolean> {
    const { publicKey, key } = identity()
    const claims = { aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: sub.origin }
    const unsigned = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify(claims))}`
    const token = `${unsigned}.${b64(sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }))}`
    try {
      const res = await send(sub.endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `vapid t=${token}, k=${publicKey}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
          TTL: String(WINDOW * 3600), Urgency: 'high', Topic: 'hoje',
        },
        body: new Uint8Array(encrypt(JSON.stringify({ body, count }), sub.p256dh, sub.auth)),
      })
      await res.body?.cancel()
      if (res.status === 404 || res.status === 410) drop(sub.endpoint)
      // Só o serviço e o número: o endereço inteiro identifica o aparelho.
      else if (!res.ok) console.error(`Aviso da manhã recusado por ${new URL(sub.endpoint).host}: ${res.status}`)
      return res.ok
    } catch (err) {
      console.error(`Aviso da manhã não saiu: ${(err as Error).message}`)
      return false
    }
  }

  let running = false
  return {
    publicKey: () => identity().publicKey,
    /** Liga (ou acerta a hora de) um aparelho. `origin`: o endereço deste app, que o serviço de avisos pede como contato. */
    subscribe(body: Record<string, unknown>, origin: string, now = new Date()) {
      const bad = (): never => {
        throw new HttpError(400, 'Este navegador mandou um endereço de aviso que o servidor não reconhece.')
      }
      const { endpoint, keys, hour, tz } = body as { endpoint: string; keys?: { p256dh?: unknown; auth?: unknown }; hour: number; tz: string }
      const url = typeof endpoint === 'string' && endpoint.length < 1000 && URL.canParse(endpoint) ? new URL(endpoint) : bad()
      if (url.protocol !== 'https:' || url.port || !SERVICES.test(url.hostname)) bad()
      const size = (v: unknown) => (typeof v === 'string' ? Buffer.from(v, 'base64url').length : 0)
      if (size(keys?.p256dh) !== 65 || size(keys?.auth) !== 16) bad()
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new HttpError(400, 'Hora inválida.')
      let local: [string, number]
      try {
        local = clock(now, String(tz))
      } catch {
        throw new HttpError(400, 'Fuso horário inválido.')
      }
      // Ligado depois da hora: o primeiro aviso é o de amanhã.
      db.prepare(`INSERT INTO push (endpoint, p256dh, auth, hour, tz, origin, sent_day) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, hour = excluded.hour, tz = excluded.tz, origin = excluded.origin`)
        .run(endpoint, keys!.p256dh as string, keys!.auth as string, hour, tz, origin, local[1] >= hour ? local[0] : '')
    },
    unsubscribe: (endpoint: unknown) => void drop(String(endpoint)),
    /** Os outros aparelhos saíram: os avisos deles também. Quem entrar de novo religa sozinho. */
    clear: () => void db.exec('DELETE FROM push'),
    async test(endpoint: unknown) {
      const sub = db.prepare('SELECT * FROM push WHERE endpoint = ?').get(String(endpoint)) as Sub | undefined
      if (!sub || !(await deliver(sub, 'É assim que o aviso da manhã chega.', 0))) throw new HttpError(502, 'O aviso de teste não saiu. Desligue e ligue o aviso de novo.')
    },
    /** Manda o aviso do dia a cada aparelho cuja hora chegou. Sem nada atrasado nem para hoje, não manda. */
    async run(now = new Date()) {
      if (running) return
      running = true
      try {
        for (const sub of db.prepare('SELECT * FROM push').all() as Sub[]) {
          const [day, hour] = clock(now, sub.tz)
          if (sub.sent_day === day || hour < sub.hour || hour >= sub.hour + WINDOW) continue
          const { late, due } = db.prepare(`SELECT count(*) FILTER (WHERE t.due_date < ?1) AS late, count(*) FILTER (WHERE t.due_date = ?1) AS due
            FROM tasks t JOIN statuses st ON st.id = t.status_id JOIN spaces s ON s.id = t.space_id WHERE st.done = 0 AND s.archived = 0`)
            .get(day) as { late: number; due: number }
          const text = reminderText(late, due)
          if (!text || (await deliver(sub, text, late + due))) db.prepare('UPDATE push SET sent_day = ? WHERE endpoint = ?').run(day, sub.endpoint)
        }
      } finally {
        running = false
      }
    },
  }
}

/** Olha a cada 5 minutos se chegou a hora de algum aparelho. */
export function startPush(db: DatabaseSync) {
  const push = createPush(db)
  setInterval(() => void push.run().catch((err) => console.error('Aviso da manhã falhou:', err)), EVERY).unref()
}
