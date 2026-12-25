import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { createApi, HttpError } from './api.ts'
import { COOKIE, createAuth } from './auth.ts'
import { backupTo } from './backup.ts'
import { MAX_FILE, sendFile, TOO_BIG } from './files.ts'

const MAX_BODY = 9_000_000 // um doc de 2 milhões de caracteres acentuados ainda cabe
const MAX_LOGIN = 10_000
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
export type AppOptions = { db: DatabaseSync; password: string; dist: string; ipHeader?: string }

export function createApp({ db, password, dist, ipHeader = '' }: AppOptions) {
  const auth = createAuth(password)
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

  async function backup(res: ServerResponse) {
    const tmp = join(tmpdir(), `projetos-${randomUUID()}.db`)
    try {
      backupTo(db, tmp)
      const data = await readFile(tmp)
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
      return serveStatic(pathname, req, res)
    }

    const path = url.pathname.slice('/api/'.length)
    // Sem sessão, nada além do login chega a ser lido.
    const isLogin = path === 'login' && method === 'POST'
    if (!isLogin && !auth.valid(readCookie(req, COOKIE))) throw new HttpError(401, 'Entre com a sua senha.')
    // Enviar anexo é o único pedido cujo corpo não é JSON: os bytes do arquivo, com limite próprio.
    const upload = path === 'files' && method === 'POST'
    const body = upload
      ? { data: await readUpload(req) }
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
    if (path === 'backup' && method === 'GET') return backup(res)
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
      if (status >= 500) log(`erro ${status} ${req.method} ${(req.url ?? '/').split('?')[0]}: ${describe(err)}`)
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

function readUpload(req: IncomingMessage): Promise<Buffer> {
  // O mesmo cuidado do "Envie JSON": formulário de outro site só consegue mandar estes três tipos, ou nenhum.
  const type = req.headers['content-type'] ?? ''
  if (!type || /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/i.test(type)) {
    throw new HttpError(415, 'Envie o arquivo com Content-Type application/octet-stream.')
  }
  return readBody(req, MAX_FILE, TOO_BIG)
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
