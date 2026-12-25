import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { BackupFile } from '../shared/types.ts'
import { HttpError, purgeTrash } from './api.ts'
import { openDb, SCHEMA_VERSION, tx } from './db.ts'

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

/** Onde ficam as cópias e com que nome elas começam. */
export type BackupPlace = { dir: string; name: string }
export const backupPlace = (dbPath: string): BackupPlace =>
  ({ dir: process.env.BACKUP_DIR || join(dirname(dbPath), 'backups'), name: basename(dbPath, '.db') })

const EXTRA = { 'antes-de-restaurar': 'before', enviada: 'sent' } as const
/** Quantas ficam de cada tipo fora as diárias. As de antes de voltar ficam todas por 14 dias: uma delas é o trabalho de hoje. */
const EXTRAS_KEPT = 3
const BEFORE_MS = 14 * 86_400_000
const stamp = (now: Date) => now.toISOString().replace(/\D/g, '')

/** As cópias da pasta, da mais nova para a mais antiga. Só entra o que tem o nome exato de uma cópia deste banco. */
export function listBackups({ dir, name }: BackupPlace): BackupFile[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((file): BackupFile[] => {
    if (!file.startsWith(name)) return []
    const [, day, extra, digits] = /^(?:-(\d{4}-\d{2}-\d{2})|\.(antes-de-restaurar|enviada)-(\d{17}))\.db$/.exec(file.slice(name.length)) ?? []
    if (!day && !extra) return []
    const at = day ?? digits!.replace(/(....)(..)(..)(..)(..)(..)(...)/, '$1-$2-$3T$4:$5:$6.$7Z')
    return [{ file, kind: extra ? EXTRA[extra as keyof typeof EXTRA] : 'daily', at, size: statSync(join(dir, file)).size }]
  }).sort((a, b) => b.at.localeCompare(a.at))
}
/** O caminho de uma cópia da lista. O nome vem da tela: só vale se está na lista, então nunca sai da pasta. */
export function backupPath(place: BackupPlace, file: string): string {
  if (!listBackups(place).some((b) => b.file === file)) throw new HttpError(404, 'Esta cópia não existe mais.')
  return join(place.dir, file)
}
function prune(place: BackupPlace, kind: BackupFile['kind'], now: Date) {
  const extras = listBackups(place).filter((b) => b.kind === kind).slice(EXTRAS_KEPT)
  for (const old of extras) if (kind === 'sent' || now.getTime() - Date.parse(old.at) > BEFORE_MS) rmSync(join(place.dir, old.file), { force: true })
}

/** Guarda na lista uma cópia que estava no aparelho da pessoa, depois de conferir que é um backup deste app. */
export function addBackup(place: BackupPlace, data: Uint8Array, now = new Date()): string {
  mkdirSync(place.dir, { recursive: true })
  const file = `${place.name}.enviada-${stamp(now)}.db`
  const tmp = join(place.dir, `${file}.tmp`)
  try {
    writeFileSync(tmp, data)
    try {
      checkBackup(tmp, 'O arquivo')
    } catch (err) {
      throw new HttpError(400, (err as Error).message)
    }
    renameSync(tmp, join(place.dir, file))
  } finally {
    rmSync(tmp, { force: true })
  }
  prune(place, 'sent', now)
  return file
}

/** O que voltar a um backup não troca: a senha, o calendário, os aparelhos com aviso e as respostas já dadas. */
const KEPT = ['settings', 'push', 'writes']

/**
 * Volta o conteúdo do banco ao de uma cópia, com o servidor no ar, e devolve o nome da cópia feita antes, do estado
 * atual. As linhas são trocadas numa transação só, em vez de trocar o arquivo: se algo falhar, fica tudo como estava.
 * ponytail: síncrono, segura o servidor enquanto copia; com centenas de MB de anexos, fazer com o app parado (npm run restaurar).
 */
export function restoreBackup(db: DatabaseSync, place: BackupPlace, file: string, now = new Date()): string {
  const source = backupPath(place, file)
  const tmp = mkdtempSync(join(tmpdir(), 'projetos-voltar-'))
  try {
    const copy = join(tmp, 'copia.db')
    copyFileSync(source, copy)
    try {
      checkBackup(copy, 'A cópia')
    } catch (err) {
      throw new HttpError(400, (err as Error).message)
    }
    openDb(copy).close() // cópia de uma versão antiga do app: as migrações rodam nela, não no original
    const before = `${place.name}.antes-de-restaurar-${stamp(now)}.db`
    const kept = join(place.dir, before)
    // Como na diária: só entra na lista inteira e conferida. Sem ela, nada é trocado.
    try {
      backupTo(db, `${kept}.tmp`)
      if (!intact(`${kept}.tmp`)) throw new Error('A cópia do estado atual não passou na conferência. Nada foi alterado.')
      renameSync(`${kept}.tmp`, kept)
    } finally {
      rmSync(`${kept}.tmp`, { force: true })
    }
    const all = (sql: string) => db.prepare(sql).all() as Record<string, string>[]
    db.prepare('ATTACH ? AS copia').run(copy)
    db.exec('PRAGMA foreign_keys = OFF')
    try {
      tx(db, () => {
        const { top } = db.prepare('SELECT coalesce(max(rev), 0) AS top FROM docs').get() as { top: number }
        const tables = all("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name!)
        for (const t of tables.filter((t) => !KEPT.includes(t))) {
          const cols = all(`PRAGMA main.table_info(${t})`).map((c) => c.name).join(', ')
          db.exec(`DELETE FROM main.${t}; INSERT INTO main.${t} (${cols}) SELECT ${cols} FROM copia.${t}`)
        }
        // Versão que ninguém tem: um aparelho com o doc aberto de antes recebe o conflito, em vez de gravar por cima.
        db.prepare('UPDATE docs SET rev = rev + ?').run(top)
        if (all('PRAGMA main.foreign_key_check').length) throw new HttpError(400, 'A cópia tem itens sem dono. Nada foi alterado.')
      })
    } catch (err) {
      rmSync(kept, { force: true }) // o banco não mudou: a cópia de antes não serve para nada
      throw err
    } finally {
      db.exec('PRAGMA foreign_keys = ON')
      db.exec('DETACH copia')
    }
    prune(place, 'before', now)
    return before
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/**
 * Uma cópia por dia em BACKUP_DIR ou `<pasta do banco>/backups` e, junto, a limpeza da lixeira (30 dias).
 * Falha aqui nunca derruba o servidor.
 */
export function startBackups(db: DatabaseSync, dbPath: string) {
  if (dbPath === ':memory:') return
  const { dir, name } = backupPlace(dbPath)
  const run = () => {
    try {
      const file = dailyBackup(db, dir, 14, new Date(), name)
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

/** Recusa, dizendo o motivo, o arquivo que não serve de backup. */
export function checkBackup(origem: string, nome = origem) {
  if (!existsSync(origem)) throw new Error(`Não encontrei o arquivo ${nome}.`)
  let integro = false
  let temEspacos = false
  let versao = 0
  try {
    const db = new DatabaseSync(origem, { readOnly: true })
    try {
      integro = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check === 'ok'
      temEspacos = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'spaces'").get() !== undefined
      versao = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    } finally {
      db.close()
    }
  } catch {
    // não é SQLite ou não dá para ler: `integro` fica falso
  }
  if (!integro) throw new Error(`${nome} não é um banco SQLite íntegro. Nada foi alterado.`)
  if (!temEspacos) throw new Error(`${nome} não é um backup do Projetos (falta a tabela de espaços). Nada foi alterado.`)
  if (versao > SCHEMA_VERSION) {
    throw new Error(
      `Este backup é de uma versão mais nova do app (banco v${versao}; este código vai até v${SCHEMA_VERSION}). ` +
        'Atualize o app e rode de novo. Nada foi alterado.',
    )
  }
}
