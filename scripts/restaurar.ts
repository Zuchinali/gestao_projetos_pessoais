// Troca o banco por um backup. Uso: npm run restaurar -- caminho/do/backup.db
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { backupTo, localDay } from '../server/backup.ts'
import { SCHEMA_VERSION } from '../server/db.ts'

/** Recusa, dizendo o motivo, o arquivo que não serve de backup. */
function validate(origem: string) {
  if (!existsSync(origem)) throw new Error(`Não encontrei o arquivo ${origem}.`)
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
  if (!integro) throw new Error(`${origem} não é um banco SQLite íntegro. Nada foi alterado.`)
  if (!temEspacos) throw new Error(`${origem} não é um backup do Projetos (falta a tabela de espaços). Nada foi alterado.`)
  if (versao > SCHEMA_VERSION) {
    throw new Error(
      `Este backup é de uma versão mais nova do app (banco v${versao}; este código vai até v${SCHEMA_VERSION}). ` +
        'Atualize o app e rode de novo. Nada foi alterado.',
    )
  }
}

/** Guarda o banco atual ao lado dele e devolve o caminho da cópia. */
function keepCurrent(destino: string): string {
  const now = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${localDay(now)}-${p(now.getHours())}${p(now.getMinutes())}`
  const copia = `${destino.replace(/\.db$/, '')}.antes-de-restaurar-${stamp}.db`
  if (existsSync(copia)) throw new Error(`Já existe ${copia}. Espere um minuto e rode de novo. Nada foi alterado.`)
  let copiado = false
  try {
    const atual = new DatabaseSync(destino)
    try {
      backupTo(atual, copia) // lê também o que ainda está no WAL
      copiado = true
    } finally {
      atual.close()
    }
  } catch {
    // banco atual danificado (talvez o motivo de restaurar): guarda os arquivos como estão
  }
  if (!copiado) {
    copyFileSync(destino, copia)
    if (existsSync(`${destino}-wal`)) copyFileSync(`${destino}-wal`, `${copia}-wal`)
  }
  return copia
}

/** Põe `origem` no lugar de `destino`. Devolve onde ficou a cópia do banco anterior, ou null se não havia. */
export function restore(origem: string, destino: string): string | null {
  if (resolve(origem) === resolve(destino)) throw new Error('O backup e o banco atual são o mesmo arquivo.')
  validate(origem)
  // Tudo o que pode falhar vem antes de mexer no banco atual: primeiro a cópia nova inteira, depois a troca.
  mkdirSync(dirname(destino), { recursive: true })
  const novo = `${destino}.restaurando`
  rmSync(novo, { force: true })
  let copia: string | null = null
  try {
    // VACUUM INTO, e não cópia de arquivo: leva junto o que estiver no WAL da origem (pasta copiada com o app aberto).
    const fonte = new DatabaseSync(origem, { readOnly: true })
    try {
      backupTo(fonte, novo)
    } finally {
      fonte.close()
    }
    if (existsSync(destino)) copia = keepCurrent(destino)
    // WAL do banco antigo aplicado sobre o banco novo estragaria os dois.
    rmSync(`${destino}-wal`, { force: true })
    rmSync(`${destino}-shm`, { force: true })
    renameSync(novo, destino)
  } catch (err) {
    rmSync(novo, { force: true })
    throw err
  }
  return copia
}

if (import.meta.main) {
  const origem = process.argv[2]
  if (!origem) {
    console.error('Uso: npm run restaurar -- caminho/do/backup.db')
    process.exit(1)
  }
  let aberto = false
  try {
    const url = `http://127.0.0.1:${process.env.PORT ?? 3000}/healthz`
    aberto = (await fetch(url, { signal: AbortSignal.timeout(1500) })).ok
  } catch {
    // ninguém respondeu: o app está fechado
  }
  if (aberto) {
    console.error('O app está aberto: feche-o e rode de novo.')
    process.exit(1)
  }
  const destino = resolve(process.env.DB_PATH ?? 'data/projetos.db')
  try {
    const copia = restore(resolve(origem), destino)
    console.log(`Banco restaurado: ${destino} agora é uma cópia de ${resolve(origem)}.`)
    console.log(copia ? `O estado anterior ficou em ${copia}.` : 'Não havia banco anterior.')
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  }
}
