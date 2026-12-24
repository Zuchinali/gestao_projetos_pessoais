import { resolve } from 'node:path'
import { createApp } from './app.ts'
import { startBackups } from './backup.ts'
import { openDb } from './db.ts'

const password = process.env.APP_PASSWORD ?? ''
if (password.length < 8) {
  console.error('Defina APP_PASSWORD com pelo menos 8 caracteres (copie .env.example para .env).')
  process.exit(1)
}

// Fly e Railway avisam o endereço do visitante em cabeçalhos próprios, que ele não consegue forjar.
const ipHeader =
  process.env.CLIENT_IP_HEADER ??
  (process.env.FLY_APP_NAME ? 'fly-client-ip' : process.env.RAILWAY_ENVIRONMENT_NAME ? 'x-real-ip' : '')

const port = Number(process.env.PORT ?? 3000)
const dbPath = resolve(process.env.DB_PATH ?? 'data/projetos.db')
const db = openDb(dbPath)
startBackups(db, dbPath)
const server = createApp({
  db,
  password,
  dist: resolve(import.meta.dirname, '../dist'),
  ipHeader: ipHeader.toLowerCase(),
})
server.listen(port, () => console.log(`Projetos em http://localhost:${port}`))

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
