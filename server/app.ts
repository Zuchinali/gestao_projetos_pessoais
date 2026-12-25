import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { createApi, HttpError } from './api.ts'
import { COOKIE, createAuth } from './auth.ts'
import { addBackup, backupPath, backupTo, listBackups, restoreBackup, type BackupPlace } from './backup.ts'
import { calendar } from './calendar.ts'
import { settings } from './db.ts'
import { MAX_FILE, sendFile, TOO_BIG } from './files.ts'
import { createPush } from './push.ts'

const MAX_BODY = 9_000_000 // um doc de 2 milhões de caracteres acentuados ainda cabe
const MAX_LOGIN = 10_000
const MAX_BACKUP = 300_000_000
const CALENDAR = '/calendario/'
const GZIP_MIN = 1024 // abaixo disso o gzip não paga o próprio cabeçalho

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
}

const HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

/** A mensagem para quem tentou subir o servidor e a porta não abriu. */
export function listenError(err: unknown, port: number): string {
  const { code, message } = err as NodeJS.ErrnoException
  if (code === 'EADDRINUSE') {
    return `A porta ${port} já está em uso por outro programa (talvez este mesmo app, aberto em outra janela). Feche o outro programa ou escolha outra porta com a variável PORT (no arquivo .env, por exemplo PORT=${port + 1}).`
  }
  if (code === 'ERR_SOCKET_BAD_PORT') return 'A variável PORT precisa ser um número de 0 a 65535.'
  return `Não foi possível abrir a porta ${port}: ${message}`
}

/**
 * Em produção a pasta do banco tem de existir antes (um volume montado): criada pelo servidor, ela ficaria dentro do
 * contêiner e os dados sumiriam ao recriá-lo. Devolve a mensagem de recusa, ou null se pode subir.
 */
export function missingVolume(dbPath: string, production: boolean, exists: (dir: string) => boolean = existsSync): string | null {
  const dir = dirname(dbPath)
  if (!production || exists(dir)) return null
  return `A pasta ${dir} não existe. Monte um volume nela para os dados não se perderem ao recriar o contêiner (sem contêiner: crie a pasta e suba de novo).`
}

/** Uma linha no console de erro, com a hora na frente. Quem chama nunca passa corpo de pedido, cookie ou senha. */
const log = (text: string) => console.error(`${new Date().toISOString()} ${text.replace(/\s+/g, ' ').slice(0, 500)}`)

/** A mensagem do erro e o lugar do código em que nasceu, para a linha de registro. */
function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const where = /\n\s+at (.+)/.exec(err.stack ?? '')?.[1]
  return where ? `${err.message} (${where})` : err.message
}

const acceptsGzip = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))

/** `ipHeader`: cabeçalho em que o proxy da hospedagem escreve o endereço do visitante; vazio = conexão direta. */
export type AppOptions = { db: DatabaseSync; password: string; dist: string; ipHeader?: string; backups?: BackupPlace }

export function createApp({ db, password, dist, ipHeader = '', backups }: AppOptions) {
  const store = settings(db)
  const auth = createAuth(password, Date.now, store)
  const push = createPush(db)
  const api = createApi(db)
  const files = new Map<string, { raw: Buffer; gz: Buffer | null }>()

  const clientIp = (req: IncomingMessage) =>
    (ipHeader && String(req.headers[ipHeader] ?? '').trim()) || req.socket.remoteAddress || '?'

  async function serveStatic(pathname: string, req: IncomingMessage, res: ServerResponse) {
    let file = join(dist, pathname)
    if (!file.startsWith(dist + sep) || !extname(file)) file = join(dist, 'index.html')
    let hit = files.get(file)
    if (!hit) {
      const raw = await readFile(file).catch(() => null)
      if (!raw) throw new HttpError(404, 'Arquivo não encontrado. Rodou "npm run build"?')
      hit = { raw, gz: /\.(html|js|css|svg)$/.test(file) ? gzipSync(raw) : null }
      files.set(file, hit)
    }
    const gzip = hit.gz && acceptsGzip(req)
    res.writeHead(200, {
      ...HEADERS,
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      Vary: 'Accept-Encoding',
      ...(gzip && { 'Content-Encoding': 'gzip' }),
    })
    res.end(gzip ? hit.gz : hit.raw)
  }

  /** Anota de quando é a cópia mais nova que saiu do servidor: é o que o lembrete da barra lateral conta. */
  const SAVED = 'backup-baixado'
  const saved = (at: string) => {
    if (at > (store.get(SAVED) ?? '')) store.set(SAVED, at)
  }

  /** `file`: uma das cópias guardadas; sem ele, uma feita agora. */
  async function backup(res: ServerResponse, at: string, file?: string) {
    const tmp = join(tmpdir(), `projetos-${randomUUID()}.db`)
    try {
      if (!file) backupTo(db, tmp)
      const data = await readFile(file ?? tmp)
      if (at) saved(at)
      res.writeHead(200, {
        ...HEADERS,
        'Content-Type': 'application/vnd.sqlite3',
        'Content-Disposition': 'attachment', // o nome, com a data do aparelho, quem dá é a tela
        'Cache-Control': 'no-store',
      })
      res.end(data)
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /** O endereço deste app como quem pediu o vê. */
  const originOf = (req: IncomingMessage) => `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`

  /** Os prazos para um calendário de fora. O endereço secreto faz o papel da senha: errado ou desligado, é 404. */
  function sendCalendar(req: IncomingMessage, res: ServerResponse, given: string) {
    const hash = (s: string) => createHash('sha256').update(s).digest()
    const token = store.get('calendario')
    if (!token || !timingSafeEqual(hash(given), hash(`${token}.ics`))) throw new HttpError(404, 'Calendário não encontrado.')
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(calendar(db, originOf(req)))
  }

  /** O que é do servidor, e não dos espaços: backups, calendário e aviso da manhã. undefined = não é daqui. */
  async function own(method: string, path: string, body: Record<string, unknown>, req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    const [, file, action] = /^backups(?:\/([^/]+)(?:\/(restore))?)?$/.exec(path) ?? []
    if (method === 'GET' && path === 'backups') return { files: backups ? listBackups(backups) : [], saved: store.get(SAVED) }
    if (path.startsWith('backups') && !backups) throw new HttpError(404, 'Este servidor não guarda backups.')
    if (method === 'POST' && path === 'backups') return { file: addBackup(backups!, body.data as Uint8Array) }
    if (method === 'POST' && file && action) return { before: restoreBackup(db, backups!, file) }
    if (method === 'GET' && file && !action) {
      const copy = backupPath(backups!, file)
      const { kind, at } = listBackups(backups!).find((b) => b.file === file)!
      await backup(res, kind === 'sent' ? '' : at, copy) // a enviada já estava fora do servidor
      return null
    }
    const address = () => {
      const token = store.get('calendario')
      return { path: token && `${CALENDAR}${token}.ics` }
    }
    if (path === 'calendar' && method === 'GET') return address()
    if (path === 'calendar' && method === 'POST') {
      // Ligar de novo troca o endereço: o de antes para de funcionar.
      store.set('calendario', body.on ? randomBytes(24).toString('base64url') : null)
      return address()
    }
    if (path === 'push' && method === 'GET') return { key: push.publicKey() }
    if (path === 'push' && method === 'POST') return push.subscribe(body, originOf(req)) ?? null
    if (path === 'push/off' && method === 'POST') return push.unsubscribe(body.endpoint) ?? null
    if (path === 'push/test' && method === 'POST') return (await push.test(body.endpoint)) ?? null
    return undefined
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      // "GET //" e parecidos: pedido malformado é 400, não 500 (que deixaria uma linha no registro a cada pedido).
      throw new HttpError(400, 'Endereço inválido.')
    }
    const method = req.method ?? 'GET'
    if (url.pathname === '/healthz') {
      // Sem sessão e sem detalhe: o motivo da falha vai para o registro, não para quem pergunta.
      try {
        db.prepare('SELECT 1').get()
      } catch (err) {
        log(`erro 503 ${method} /healthz: ${describe(err)}`)
        return json(req, res, 503, { ok: false })
      }
      return json(req, res, 200, { ok: true })
    }
    if (!url.pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Método não permitido.')
      let pathname: string
      try {
        pathname = decodeURIComponent(url.pathname)
      } catch {
        throw new HttpError(400, 'Endereço inválido.')
      }
      if (pathname.startsWith(CALENDAR)) return sendCalendar(req, res, pathname.slice(CALENDAR.length))
      return serveStatic(pathname, req, res)
    }

    const path = url.pathname.slice('/api/'.length)
    // Sem sessão, nada além do login chega a ser lido.
    const isLogin = path === 'login' && method === 'POST'
    if (!isLogin && !auth.valid(readCookie(req, COOKIE))) throw new HttpError(401, 'Entre com a sua senha.')
    // Enviar anexo é o único pedido cujo corpo não é JSON: os bytes do arquivo, com limite próprio.
    const upload = path === 'files' && method === 'POST'
    const body: Record<string, unknown> = upload
      ? { data: await readUpload(req) }
      : path === 'backups' && method === 'POST'
        ? { data: await readUpload(req, MAX_BACKUP, 'O backup passa de 300 MB. Restaure com o app parado (veja o README).') }
      : method === 'POST' || method === 'PATCH'
        ? await readJson(req, isLogin ? MAX_LOGIN : MAX_BODY)
        : {}
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
    const cookie = (value: string, maxAge: number) =>
      res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`)

    if (isLogin) {
      const ip = clientIp(req)
      const result = auth.login(typeof body.password === 'string' ? body.password.slice(0, 500) : '', ip)
      // 'muted' não deixa linha: o bloqueio é registrado uma vez por visitante a cada janela, não a cada pedido.
      if (result === 'wrong' || result === 'blocked') log(`senha recusada de ${ip}${result === 'blocked' ? ' (bloqueado: tentativas demais)' : ''}`)
      if (result === 'wrong') throw new HttpError(401, 'Senha incorreta.')
      if (typeof result === 'string') throw new HttpError(429, 'Muitas tentativas. Espere 15 minutos.')
      cookie(result.token, result.maxAge)
      return json(req, res, 200, { ok: true })
    }
    if (path === 'logout' && method === 'POST') {
      cookie('', 0)
      return json(req, res, 200, { ok: true })
    }
    if ((path === 'password' || path === 'logout-others') && method === 'POST') {
      if (path === 'password') {
        const { current, next } = body
        if (typeof next !== 'string' || next.length < 12 || next.length > 200) throw new HttpError(400, 'A senha nova precisa ter de 12 a 200 caracteres.')
        const result = auth.login(typeof current === 'string' ? current.slice(0, 500) : '', clientIp(req))
        // 403, e não 401: a sessão continua valendo.
        if (result === 'wrong') throw new HttpError(403, 'A senha atual está incorreta.')
        if (typeof result === 'string') throw new HttpError(429, 'Muitas tentativas. Espere 15 minutos.')
        auth.renew(next)
      } else auth.renew()
      push.clear()
      // Todas as sessões caíram: este aparelho recebe uma nova e continua dentro.
      const { token, maxAge } = auth.session()
      cookie(token, maxAge)
      return json(req, res, 200, { ok: true })
    }
    if (path === 'backup' && method === 'GET') return backup(res, new Date().toISOString())
    const mine = await own(method, path, body, req, res)
    if (mine !== undefined) return res.headersSent ? undefined : json(req, res, 200, mine)
    const header = (name: string) => String(req.headers[name] ?? '')
    const result = api(method, path, url.searchParams, body, header('idempotency-key'), header('x-today'), header('x-made'))
    if (method === 'GET' && /^files\/\d+$/.test(path)) return sendFile(res, result as Parameters<typeof sendFile>[1], header('if-none-match'))
    json(req, res, 200, result)
  }

  return createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      const known = err instanceof HttpError
      const status = known ? err.status : 500
      // Só o caminho: a query pode levar o texto de uma busca.
      if (status >= 500) log(`erro ${status} ${req.method} ${(req.url ?? '/').split('?')[0]!.replace(/(\/calendario\/).+/, '$1…')}: ${describe(err)}`)
      if (res.headersSent) return res.destroy()
      json(req, res, status, {
        error: known ? err.message : 'Erro interno no servidor.',
        ...(known && err.data !== undefined && { data: err.data }),
      })
    })
  })
}

/** Resposta JSON, com gzip quando o cliente aceita e o corpo compensa. Anexos e backup não passam por aqui. */
function json(req: IncomingMessage, res: ServerResponse, status: number, data: unknown) {
  const raw = Buffer.from(JSON.stringify(data) ?? '')
  const gzip = raw.length > GZIP_MIN && acceptsGzip(req)
  // ponytail: gzipSync segura o servidor enquanto comprime (medido: 2 ms num espaço de 600 tarefas, 353 kB que viram 28 kB);
  // se uma lista passar de alguns MB, trocar pelo gzip assíncrono.
  const body = gzip ? gzipSync(raw) : raw
  res.writeHead(status, {
    ...HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    'Content-Length': body.length,
    ...(gzip && { 'Content-Encoding': 'gzip' }),
  })
  res.end(body)
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=')
    if (k === name) return v
  }
}

/**
 * O corpo inteiro, até `max` bytes. Tamanho declarado acima do limite é recusado antes de ler; o que chega é contado, e
 * corpo que passa do limite (ou do tamanho que declarou) deixa de ser guardado na hora. A conexão não é derrubada, porque
 * o navegador só mostra a resposta 413 se conseguir terminar o envio: o resto que ainda chegar é jogado fora.
 */
function readBody(req: IncomingMessage, max: number, tooBig: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? max)
    let room = declared <= max ? declared : max
    const chunks: Buffer[] = []
    const over = () => {
      chunks.length = 0
      reject(new HttpError(413, tooBig))
    }
    if (declared > max) return over()
    req.on('data', (chunk: Buffer) => ((room -= chunk.length) < 0 ? over() : chunks.push(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    // Envio cortado no meio (aba fechada, rede caiu): quem errou foi o pedido, e 400 não deixa linha no registro.
    req.on('error', () => reject(new HttpError(400, 'Envio interrompido.')))
  })
}

function readUpload(req: IncomingMessage, max = MAX_FILE, tooBig = TOO_BIG): Promise<Buffer> {
  // O mesmo cuidado do "Envie JSON": formulário de outro site só consegue mandar estes três tipos, ou nenhum.
  const type = req.headers['content-type'] ?? ''
  if (!type || /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/i.test(type)) {
    throw new HttpError(415, 'Envie o arquivo com Content-Type application/octet-stream.')
  }
  return readBody(req, max, tooBig)
}

async function readJson(req: IncomingMessage, max: number): Promise<Record<string, unknown>> {
  // Exigir JSON também barra formulários de outros sites (CSRF), além do cookie SameSite=Strict.
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Envie JSON.')
  const raw = await readBody(req, max, 'Conteúdo grande demais.')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8') || '{}')
  } catch {
    throw new HttpError(400, 'JSON inválido.')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new HttpError(400, 'JSON inválido.')
  return parsed as Record<string, unknown>
}
