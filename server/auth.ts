import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto'

const SESSION_MS = 180 * 24 * 60 * 60 * 1000
const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILS = 10

export const COOKIE = 'sessao'

/**
 * O que há de errado com a senha configurada (APP_PASSWORD), ou null. `fatal`: o servidor não sobe.
 * Em produção o app fica na internet e o mínimo é 12; em casa 8 bastam, com um aviso. A mensagem nunca cita a senha.
 */
export function passwordProblem(password: string, production: boolean): { fatal: boolean; message: string } | null {
  if (password.length >= 12) return null
  if (production) {
    return {
      fatal: true,
      message:
        'Em produção (NODE_ENV=production) a senha precisa ter pelo menos 12 caracteres. Defina APP_PASSWORD nas variáveis de ambiente da hospedagem ou do contêiner e suba de novo.',
    }
  }
  if (password.length < 8) return { fatal: true, message: 'Defina APP_PASSWORD com pelo menos 8 caracteres (copie .env.example para .env).' }
  return { fatal: false, message: 'Aviso: APP_PASSWORD tem menos de 12 caracteres. Serve para uso local; em produção (NODE_ENV=production) o servidor não sobe com ela.' }
}

const sha256 = (s: string) => createHash('sha256').update(s.normalize('NFC')).digest()

/** Quem tem IPv6 recebe um bloco /64 inteiro: conta como um visitante só. */
export function visitor(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  if (v4 || !ip.includes(':')) return v4 ?? ip
  const [head = '', tail] = ip.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0')
  return [...left, ...zeros, ...right].slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')
}

export function createAuth(password: string, now: () => number = Date.now) {
  // A chave nasce da senha: trocar a senha invalida todas as sessões abertas.
  const key = scryptSync(password.normalize('NFC'), 'plat-projetos/v1', 32)
  // A tentativa é comparada com um hash rápido: scrypt a cada erro deixaria qualquer um travar o servidor. Quem freia
  // a adivinhação é o limite de tentativas.
  const expected = sha256(password)
  const sign = (exp: string) => createHmac('sha256', key).update(`sessao:${exp}`).digest()
  const fails = new Map<string, { count: number; until: number; told?: true }>()

  return {
    /**
     * Token de sessão, 'wrong' (senha errada), 'blocked' (tentativas demais) ou 'muted' (bloqueado e já avisado nesta
     * janela). Só a primeira recusa de cada bloqueio é 'blocked': é a única que quem chama registra, senão qualquer
     * visitante sem sessão faria o registro crescer sem teto, uma linha por pedido.
     */
    login(input: string, address: string): { token: string; maxAge: number } | 'wrong' | 'blocked' | 'muted' {
      const t = now()
      const ip = visitor(address)
      for (const [k, f] of fails) if (f.until <= t) fails.delete(k)
      const f = fails.get(ip)
      if (f && f.count >= MAX_FAILS) {
        if (f.told) return 'muted'
        f.told = true
        return 'blocked'
      }
      if (!timingSafeEqual(sha256(input), expected)) {
        fails.set(ip, { count: (f?.count ?? 0) + 1, until: t + WINDOW_MS })
        return 'wrong'
      }
      fails.delete(ip)
      const exp = String(t + SESSION_MS)
      return { token: `${exp}.${sign(exp).toString('base64url')}`, maxAge: SESSION_MS / 1000 }
    },
    valid(token: string | undefined): boolean {
      const [exp, mac, extra] = (token ?? '').split('.')
      if (!exp || !mac || extra !== undefined || !(Number(exp) > now())) return false
      const given = Buffer.from(mac, 'base64url')
      const real = sign(exp)
      return given.length === real.length && timingSafeEqual(given, real)
    },
  }
}
