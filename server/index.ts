import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { createApp, listenError, missingVolume } from './app.ts'
import { passwordProblem } from './auth.ts'
import { backupPlace, startBackups } from './backup.ts'
import { openDb } from './db.ts'
import { startFeedback } from './feedback.ts'
import { startPush } from './push.ts'

/** Recusa subir: uma mensagem curta, sem pilha de erro, e código de saída 1. */
function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

const production = process.env.NODE_ENV === 'production'
const password = process.env.APP_PASSWORD ?? ''
const weak = passwordProblem(password, production)
if (weak?.fatal) stop(weak.message)
if (weak) console.warn(weak.message)

// Fly e Railway avisam o endereço do visitante em cabeçalhos próprios, que ele não consegue forjar.
const ipHeader =
  process.env.CLIENT_IP_HEADER ??
  (process.env.FLY_APP_NAME ? 'fly-client-ip' : process.env.RAILWAY_ENVIRONMENT_NAME ? 'x-real-ip' : '')

const port = Number(process.env.PORT || 3000)
const dbPath = resolve(process.env.DB_PATH ?? 'data/projetos.db')
const noVolume = missingVolume(dbPath, production)
if (noVolume) stop(noVolume)
const db = openDb(dbPath)
startBackups(db, dbPath)
startPush(db)
startFeedback(db, process.env)
const server = createApp({
  db,
  password,
  dist: resolve(import.meta.dirname, '../dist'),
  ipHeader: ipHeader.toLowerCase(),
  backups: backupPlace(dbPath),
})
// Porta ocupada chega pelo evento; porta inválida, pela exceção do listen.
const noPort = (err: unknown) => stop(listenError(err, port))
server.once('error', noPort)
try {
  server.listen(port, () => {
    const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    const { n } = db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }
    // Só números e caminhos: nada do conteúdo do banco vai para o registro.
    console.log(`Projetos em http://localhost:${(server.address() as AddressInfo).port} | banco ${dbPath} (esquema v${user_version}) | ${n} tarefa(s)`)
  })
} catch (err) {
  noPort(err)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      db.close()
      process.exit(0)
    })
    server.closeIdleConnections()
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
