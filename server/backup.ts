import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { purgeTrash } from './api.ts'

const HORA = 3_600_000

/** AAAA-MM-DD no fuso do aparelho. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Cópia íntegra do banco em `file`, que não pode existir. Inclui o que ainda está no WAL. */
export function backupTo(db: DatabaseSync, file: string) {
  // ponytail: síncrono, segura o servidor enquanto copia; passando de centenas de MB, trocar por backup() do node:sqlite.
  db.prepare('VACUUM INTO ?').run(file)
}

function intact(file: string): boolean {
  const copy = new DatabaseSync(file, { readOnly: true })
  try {
    return (copy.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check === 'ok'
  } catch {
    return false
  } finally {
    copy.close()
  }
}

/** Cria a cópia do dia, se ainda não existe, e mantém só as `keep` mais novas. Devolve o caminho criado ou null. */
export function dailyBackup(db: DatabaseSync, dir: string, keep = 14, now = new Date(), name = 'projetos'): string | null {
  // O nome do banco entra no arquivo: dois bancos com a mesma pasta de backups não disputam a cópia do dia.
  const file = join(dir, `${name}-${localDay(now)}.db`)
  if (existsSync(file)) return null
  mkdirSync(dir, { recursive: true })
  // Grava com outro nome e só renomeia depois de conferir: uma cópia pela metade nunca passa por backup do dia.
  const tmp = `${file}.tmp`
  rmSync(tmp, { force: true })
  backupTo(db, tmp)
  if (!intact(tmp)) {
    rmSync(tmp, { force: true })
    console.error(`Backup automático descartado: a cópia ${file} não passou na conferência.`)
    return null
  }
  renameSync(tmp, file)
  // Só apaga o que tem o nome exato das cópias diárias; qualquer outro arquivo da pasta fica.
  const diario = (f: string) => f.startsWith(`${name}-`) && /^\d{4}-\d{2}-\d{2}\.db$/.test(f.slice(name.length + 1))
  const dailies = readdirSync(dir).filter(diario).sort()
  for (const old of dailies.slice(0, Math.max(0, dailies.length - keep))) rmSync(join(dir, old), { force: true })
  return file
}

/**
 * Uma cópia por dia em BACKUP_DIR ou `<pasta do banco>/backups` e, junto, a limpeza da lixeira (30 dias).
 * Falha aqui nunca derruba o servidor.
 */
export function startBackups(db: DatabaseSync, dbPath: string) {
  if (dbPath === ':memory:') return
  const dir = process.env.BACKUP_DIR || join(dirname(dbPath), 'backups')
  const run = () => {
    try {
      const file = dailyBackup(db, dir, 14, new Date(), basename(dbPath, '.db'))
      if (file) console.log(`Backup do dia em ${file}`)
      // Só depois da cópia: o backup do dia ainda leva o que a limpeza apaga, e se ele falhou nada some de vez nesta hora.
      const n = purgeTrash(db)
      if (n) console.log(`Lixeira: ${n} item(ns) com mais de 30 dias apagado(s) de vez.`)
    } catch (err) {
      console.error('Backup automático ou limpeza da lixeira falhou:', err)
    }
  }
  run()
  // De hora em hora: como nada acontece se a cópia do dia já existe, dá uma por dia mesmo com o servidor sempre ligado.
  // A limpeza da lixeira roda toda hora.
  setInterval(run, HORA).unref()
}
