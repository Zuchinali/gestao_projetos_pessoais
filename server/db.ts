import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Cada item é uma migração; nunca edite uma já publicada, acrescente outra no fim.
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE spaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE statuses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    status_id INTEGER NOT NULL REFERENCES statuses(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 0,
    start_date TEXT,
    due_date TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    subtasks TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (start_date IS NULL OR due_date IS NULL OR start_date <= due_date)
  ) STRICT;
  CREATE TABLE docs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    rev INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  CREATE TABLE bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  CREATE INDEX statuses_space ON statuses(space_id, position);
  CREATE INDEX tasks_space ON tasks(space_id);
  CREATE INDEX tasks_status ON tasks(status_id, position);
  CREATE INDEX docs_space ON docs(space_id);
  CREATE INDEX bookmarks_space ON bookmarks(space_id);
  `,
  // Respostas das últimas gravações: se a tela repetir uma cuja resposta se perdeu, recebe a mesma, sem gravar de novo.
  `
  CREATE TABLE writes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    response TEXT NOT NULL
  ) STRICT;
  `,
  // Data de conclusão. As que já estavam concluídas ficam com a melhor data que existe: a de criação.
  `
  ALTER TABLE tasks ADD COLUMN done_at TEXT;
  UPDATE tasks SET done_at = created_at WHERE status_id IN (SELECT id FROM statuses WHERE done);
  `,
  // Lixeira e histórico dos docs. Nenhuma das duas tem chave estrangeira: a lixeira guarda o que já não existe, e as
  // versões de um doc excluído vão para dentro da entrada dele na lixeira (payload), de onde voltam ao restaurar.
  `
  CREATE TABLE trash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('space', 'status', 'task', 'doc', 'bookmark')),
    space_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    payload TEXT NOT NULL,
    deleted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  CREATE TABLE doc_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    saved_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX doc_versions_doc ON doc_versions(doc_id, id);
  `,
  // Repetição (o formato está em shared/repeat.ts) e dependências (lista JSON de ids de tarefas do mesmo espaço).
  `
  ALTER TABLE tasks ADD COLUMN repeat TEXT NOT NULL DEFAULT '';
  ALTER TABLE tasks ADD COLUMN blocked_by TEXT NOT NULL DEFAULT '[]';
  `,
  // Anexos de tarefas e docs. Sem chave estrangeira: o dono pode estar na lixeira, e o anexo espera por ele lá.
  // AUTOINCREMENT: o id nunca é reaproveitado, porque o texto de uma tarefa ou de um doc pode continuar citando
  // /api/files/<id> depois de o anexo ser apagado, e não pode passar a mostrar outro arquivo.
  // O conteúdo é a última coluna: assim o SQLite lê as outras sem percorrer o arquivo inteiro.
  // O índice leva deleted_at para a contagem por tarefa sair só dele.
  `
  CREATE TABLE files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_kind TEXT NOT NULL CHECK (owner_kind IN ('task', 'doc')),
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    deleted_at TEXT,
    data BLOB NOT NULL
  ) STRICT;
  CREATE INDEX files_owner ON files(owner_kind, owner_id, deleted_at);
  `,
  // Doc fixado no topo da lista e espaço arquivado (sai da barra lateral e da tela Hoje, sem perder nada).
  `
  ALTER TABLE docs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE spaces ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
  `,
  // Caixa de entrada; ajustes do servidor (senha trocada pela tela, endereço do calendário…); aparelhos que recebem o
  // aviso da manhã. As duas últimas não são conteúdo: voltar a um backup não mexe nelas (KEPT, em backup.ts).
  `
  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    deleted_at TEXT
  ) STRICT;
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE push (
    endpoint TEXT PRIMARY KEY,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    hour INTEGER NOT NULL,
    tz TEXT NOT NULL,
    origin TEXT NOT NULL,
    sent_day TEXT NOT NULL DEFAULT ''
  ) STRICT;
  `,
]

export const SCHEMA_VERSION = MIGRATIONS.length

export function openDb(path: string, migrations: readonly string[] = MIGRATIONS): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    const { user_version: atual } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    const destino = migrations.length
    // Antes de qualquer escrita: um app antigo não mexe em banco que não entende.
    if (atual > destino) {
      throw new Error(
        `Este banco é de uma versão mais nova do app (banco v${atual}, app v${destino}). Atualize o app antes de abrir.`,
      )
    }
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
    if (atual > 0 && atual < destino && path !== ':memory:') copiarAntes(db, path, destino)
    // Com as chaves ligadas, recriar uma tabela pai apaga as filhas em cascata, sem erro.
    // Este PRAGMA não tem efeito dentro de transação, por isso fica fora dela.
    db.exec('PRAGMA foreign_keys = OFF')
    try {
      // Uma transação só para todas as pendentes: se qualquer uma falha, o banco fica na versão em que estava.
      tx(db, () => {
        // Relida já com a trava: outro processo pode ter migrado entre a primeira leitura e o BEGIN.
        const { user_version: travada } = db.prepare('PRAGMA user_version').get() as { user_version: number }
        for (let v = travada; v < destino; v++) {
          db.exec(migrations[v])
          const orfas = db.prepare('PRAGMA foreign_key_check').all() as { table: string }[]
          if (orfas.length) {
            const tabelas = [...new Set(orfas.map((o) => o.table))].join(', ')
            throw new Error(`A migração v${v + 1} deixaria ${orfas.length} linha(s) sem dono em: ${tabelas}. Nada foi alterado.`)
          }
          db.exec(`PRAGMA user_version = ${v + 1}`)
        }
      })
    } finally {
      db.exec('PRAGMA foreign_keys = ON')
    }
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

// Cópia inteira do banco antes de migrar, ao lado dele: <nome>.antes-v<destino>-<quando>.db. Ficam as 3 mais novas.
// Cada tentativa faz a sua: uma cópia de tentativa anterior pode ser de antes de dados que entraram depois.
function copiarAntes(db: DatabaseSync, path: string, destino: number, agora = new Date()) {
  const dir = dirname(path)
  const prefixo = `${basename(path, '.db')}.antes-v`
  const quando = agora.toISOString().replace(/\D/g, '') // AAAAMMDDHHMMSSmmm: em ordem alfabética, é ordem de tempo
  const copia = `${prefixo}${destino}-${quando}.db`
  // Grava com outro nome e renomeia: uma queda no meio não deixa cópia pela metade com cara de boa.
  const tmp = join(dir, `${copia}.tmp`)
  rmSync(tmp, { force: true })
  db.prepare('VACUUM INTO ?').run(tmp)
  renameSync(tmp, join(dir, copia))
  const momento = (f: string) => f.slice(f.lastIndexOf('-'))
  readdirSync(dir)
    .filter((f) => f.startsWith(prefixo) && /^\d+-\d{17}\.db$/.test(f.slice(prefixo.length)))
    .sort((a, b) => momento(b).localeCompare(momento(a)))
    .slice(3)
    .forEach((f) => rmSync(join(dir, f), { force: true }))
}

/** Os ajustes do servidor, guardados no banco. */
export type Settings = { get: (key: string) => string | null; set: (key: string, value: string | null) => void }
export const settings = (db: DatabaseSync): Settings => ({
  get: (key) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null,
  set: (key, value) => {
    if (value === null) db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    else db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  },
})

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
