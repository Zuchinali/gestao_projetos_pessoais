import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { Settings } from './db.ts'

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

const slow = (password: string, salt: string) => scryptSync(password.normalize('NFC'), salt, 32)
const memory = (): Settings => {
  const m = new Map<string, string>()
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void (v === null ? m.delete(k) : m.set(k, v)) }
}

/**
 * O que a tela mudou no acesso. `env`: de qual APP_PASSWORD isto vale (o hash dela); trocada na hospedagem, tudo aqui é
 * esquecido e vale a de lá, que é a saída para quem esqueceu a senha. `secret` entra na chave das sessões: um novo
 * encerra todas. `hash`: a senha escolhida na tela; '' = ainda é a APP_PASSWORD.
 */
type Access = { env: string; salt: string; secret: string; hash: string }

export function createAuth(password: string, now: () => number = Date.now, store: Settings = memory()) {
  let access = JSON.parse(store.get('acesso') ?? 'null') as Access | null
  if (access && slow(password, access.salt).toString('base64url') !== access.env) {
    store.set('acesso', null)
    access = null
  }
  // A chave nasce da senha: trocar a senha invalida todas as sessões abertas.
  const makeKey = () => slow(password, `plat-projetos/v1${access?.secret ?? ''}`)
  let key = makeKey()
  // A tentativa é comparada com um hash rápido: scrypt a cada erro deixaria qualquer um travar o servidor. Quem freia
  // a adivinhação é o limite de tentativas. Da senha trocada pela tela o banco só tem o hash lento: o rápido é
  // guardado na memória na primeira vez que alguém acerta depois de o servidor subir.
  let expected = access?.hash ? null : sha256(password)
  const matches = (input: string) => {
    if (expected) return timingSafeEqual(sha256(input), expected)
    if (!timingSafeEqual(slow(input, access!.salt), Buffer.from(access!.hash, 'base64url'))) return false
    expected = sha256(input)
    return true
  }
  /** Chave nova: todas as sessões abertas deixam de valer. */
  function renew(next?: string) {
    const salt = randomBytes(16).toString('base64url')
    if (next === undefined && access?.hash) access = { ...access, secret: randomBytes(16).toString('base64url') }
    else {
      access = {
        env: slow(password, salt).toString('base64url'), salt, secret: randomBytes(16).toString('base64url'),
        hash: next === undefined ? '' : slow(next, salt).toString('base64url'),
      }
      expected = sha256(next ?? password)
    }
    store.set('acesso', JSON.stringify(access))
    key = makeKey()
  }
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
      if (!matches(input)) {
        fails.set(ip, { count: (f?.count ?? 0) + 1, until: t + WINDOW_MS })
        return 'wrong'
      }
      fails.delete(ip)
      return this.session()
    },
    session() {
      const exp = String(now() + SESSION_MS)
      return { token: `${exp}.${sign(exp).toString('base64url')}`, maxAge: SESSION_MS / 1000 }
    },
    renew,
    valid(token: string | undefined): boolean {
      const [exp, mac, extra] = (token ?? '').split('.')
      if (!exp || !mac || extra !== undefined || !(Number(exp) > now())) return false
      const given = Buffer.from(mac, 'base64url')
      const real = sign(exp)
      return given.length === real.length && timingSafeEqual(given, real)
    },
  }
}
