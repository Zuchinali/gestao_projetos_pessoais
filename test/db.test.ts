import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { MIGRATIONS, openDb, SCHEMA_VERSION } from '../server/db.ts'

const TABELAS = ['spaces', 'statuses', 'tasks', 'docs', 'bookmarks']
const UMA_DE_CADA = Object.fromEntries(TABELAS.map((t) => [t, 1]))

// Pasta temporária por teste. No Windows a pasta só some depois de fechar todos os bancos.
function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'projetos-db-'))
  const abertos: DatabaseSync[] = []
  const guardar = (db: DatabaseSync) => (abertos.push(db), db)
  t.after(() => {
    for (const db of abertos) if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'projetos.db')
  return {
    dir,
    path,
    abrir: (migrations?: readonly string[]) => guardar(openDb(path, migrations)),
    cru: (file: string) => guardar(new DatabaseSync(join(dir, file))),
    copias: () => readdirSync(dir).filter((f) => f.includes('.antes-v')).sort(),
  }
}

function semear(db: DatabaseSync) {
  db.exec(`
    INSERT INTO spaces (name, color) VALUES ('Casa', '#2F6FDE');
    INSERT INTO statuses (space_id, name, color) VALUES (1, 'A fazer', '#888888');
    INSERT INTO tasks (space_id, status_id, title) VALUES (1, 1, 'Trocar a lâmpada');
    INSERT INTO docs (space_id, title, content) VALUES (1, 'Notas', 'texto do doc');
    INSERT INTO bookmarks (space_id, url, title) VALUES (1, 'https://example.com', 'Exemplo');
  `)
}
const pragma = (db: DatabaseSync, nome: string) => Object.values(db.prepare(`PRAGMA ${nome}`).get()!)[0]
const contar = (db: DatabaseSync) =>
  Object.fromEntries(TABELAS.map((t) => [t, (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n]))

// Padrão do SQLite para mudar uma tabela: criar a nova, copiar, apagar a antiga, renomear.
const RECRIA_STATUSES = `
  CREATE TABLE statuses_nova (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_id INTEGER NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    limite INTEGER
  ) STRICT;
  INSERT INTO statuses_nova (id, space_id, name, color, done, position)
    SELECT id, space_id, name, color, done, position FROM statuses;
  DROP TABLE statuses;
  ALTER TABLE statuses_nova RENAME TO statuses;
  CREATE INDEX statuses_space ON statuses(space_id, position);
`

/** De `projetos.antes-v<N>-<quando>.db`, o N. */
const versao = (f: string) => parseInt(f.split('.antes-v')[1])

test('migração pendente mantém os dados, sobe a versão e deixa a cópia de antes', (t) => {
  const { abrir, cru, copias } = temp(t)
  const v1 = abrir(MIGRATIONS.slice(0, 1))
  semear(v1)
  v1.close()
  assert.deepEqual(copias(), [], 'banco novo não gera cópia')

  const db = abrir()
  assert.equal(pragma(db, 'user_version'), SCHEMA_VERSION)
  assert.equal(pragma(db, 'foreign_keys'), 1)
  assert.deepEqual(contar(db), UMA_DE_CADA)
  assert.equal((db.prepare('SELECT title FROM tasks').get() as { title: string }).title, 'Trocar a lâmpada')
  assert.equal((db.prepare('SELECT content FROM docs').get() as { content: string }).content, 'texto do doc')

  assert.deepEqual(copias().map(versao), [SCHEMA_VERSION])
  const copia = cru(copias()[0])
  assert.equal(pragma(copia, 'user_version'), 1)
  assert.deepEqual(contar(copia), UMA_DE_CADA)
})

test('migração da data de conclusão preenche quem já estava em coluna concluída', (t) => {
  const { abrir } = temp(t)
  const v2 = abrir(MIGRATIONS.slice(0, 2))
  semear(v2)
  v2.exec(`
    INSERT INTO statuses (space_id, name, color, done) VALUES (1, 'Concluído', '#888888', 1);
    INSERT INTO tasks (space_id, status_id, title, created_at) VALUES (1, 2, 'Pagar a conta', '2025-03-04T05:06:07.000Z');
  `)
  v2.close()

  const db = abrir()
  const datas = db.prepare('SELECT title, done_at FROM tasks ORDER BY id').all()
  assert.deepEqual(datas.map((r) => ({ ...r })), [
    { title: 'Trocar a lâmpada', done_at: null },
    { title: 'Pagar a conta', done_at: '2025-03-04T05:06:07.000Z' },
  ])
})

test('migração da lixeira e do histórico sobre banco v3 com dados: nada muda e as tabelas novas nascem vazias', (t) => {
  const { abrir, cru, copias } = temp(t)
  const v3 = abrir(MIGRATIONS.slice(0, 3))
  semear(v3)
  v3.exec(`
    INSERT INTO statuses (space_id, name, color, done) VALUES (1, 'Concluído', '#888888', 1);
    INSERT INTO tasks (space_id, status_id, title, tags, done_at) VALUES (1, 2, 'Pagar a conta', '["casa"]', '2025-03-04T05:06:07.000Z');
    INSERT INTO writes (key, response) VALUES ('k', 'null');
  `)
  const tudo = (db: DatabaseSync) =>
    [...TABELAS, 'writes'].map((tabela) => db.prepare(`SELECT * FROM ${tabela} ORDER BY id`).all().map((r) => ({ ...r })))
  const antes = tudo(v3)
  v3.close()

  const db = abrir(MIGRATIONS.slice(0, 4))
  assert.equal(pragma(db, 'user_version'), 4)
  assert.deepEqual(tudo(db), antes)
  assert.deepEqual(db.prepare('SELECT * FROM trash').all(), [])
  assert.deepEqual(db.prepare('SELECT * FROM doc_versions').all(), [])
  // Sem chave estrangeira: a lixeira aponta para espaço que já não existe, e versão de doc excluído não é apagada em cascata.
  db.exec(`
    INSERT INTO trash (kind, space_id, title, payload) VALUES ('space', 99, 'Sumiu', '{}');
    INSERT INTO doc_versions (doc_id, title, content, saved_at) VALUES (1, 'Notas', 'antes', '2026-01-01T00:00:00.000Z');
    DELETE FROM docs;
  `)
  assert.equal(db.prepare('SELECT count(*) AS n FROM doc_versions').get()!.n, 1)
  assert.throws(() => db.exec("INSERT INTO trash (kind, space_id, title, payload) VALUES ('outro', 1, 't', '{}')"), /CHECK/)
  assert.deepEqual(copias().map(versao), [4])
  assert.deepEqual(tudo(cru(copias()[0])).slice(0, -1), antes.slice(0, -1), 'a cópia de antes tem os mesmos dados')
})

test('falha na segunda de duas migrações pendentes não deixa o banco numa versão intermediária', (t) => {
  const { abrir } = temp(t)
  const antes = abrir()
  semear(antes)
  antes.close()

  const duas = [...MIGRATIONS, 'CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT', 'DELETE FROM statuses']
  assert.throws(() => abrir(duas), /migração v\d+ deixaria/)
  // O código de antes continua abrindo o banco: a primeira das duas também foi desfeita.
  const db = abrir()
  assert.equal(pragma(db, 'user_version'), SCHEMA_VERSION)
  assert.deepEqual(contar(db), UMA_DE_CADA)
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'extra'").get()!.n, 0)
})

test('migração que recria a tabela statuses mantém as tarefas filhas', (t) => {
  const { abrir } = temp(t)
  const antes = abrir()
  semear(antes)
  antes.close()

  const db = abrir([...MIGRATIONS, RECRIA_STATUSES])
  assert.equal(pragma(db, 'user_version'), SCHEMA_VERSION + 1)
  assert.deepEqual(contar(db), UMA_DE_CADA)
  // As chaves voltaram a valer e a tarefa aponta para a tabela nova.
  assert.equal(pragma(db, 'foreign_keys'), 1)
  assert.throws(() => db.exec("INSERT INTO tasks (space_id, status_id, title) VALUES (1, 99, 'sem coluna')"), /FOREIGN KEY/)
  db.exec('DELETE FROM statuses')
  assert.equal(contar(db).tasks, 0)
})

test('migração que deixa linha órfã é recusada e não altera versão nem dados', (t) => {
  const { abrir, copias } = temp(t)
  const antes = abrir()
  semear(antes)
  antes.close()

  assert.throws(() => abrir([...MIGRATIONS, 'DELETE FROM statuses']), /migração v\d+ deixaria 1 linha\(s\) sem dono em: tasks/)
  // Erro no meio da migração também desfaz o que ela já tinha feito.
  assert.throws(() => abrir([...MIGRATIONS, 'DELETE FROM tasks; ISTO NÃO É SQL;']))

  const db = abrir()
  assert.equal(pragma(db, 'user_version'), SCHEMA_VERSION)
  assert.deepEqual(contar(db), UMA_DE_CADA)
  // Cada tentativa faz a própria cópia: a de uma tentativa antiga pode ser de antes de dados que entraram depois.
  assert.deepEqual(copias().map(versao), [SCHEMA_VERSION + 1, SCHEMA_VERSION + 1])
})

test('banco mais novo que o código é recusado sem ser alterado', (t) => {
  const { path, abrir, cru, copias } = temp(t)
  const futuro = abrir([...MIGRATIONS, 'CREATE TABLE futura (id INTEGER PRIMARY KEY) STRICT'])
  semear(futuro)
  futuro.close()
  const bytes = readFileSync(path)

  assert.throws(
    () => abrir(),
    new RegExp(`versão mais nova do app \\(banco v${SCHEMA_VERSION + 1}, app v${SCHEMA_VERSION}\\)\\. Atualize o app`),
  )
  assert.deepEqual(readFileSync(path), bytes)
  assert.deepEqual(copias(), [])
  const db = cru('projetos.db')
  assert.equal(pragma(db, 'user_version'), SCHEMA_VERSION + 1)
  assert.deepEqual(contar(db), UMA_DE_CADA)
})

test('sobram só as 3 cópias de antes mais recentes', (t) => {
  const { abrir, copias } = temp(t)
  const v1 = abrir(MIGRATIONS.slice(0, 1))
  semear(v1)
  v1.close()

  const migrations = [...MIGRATIONS]
  for (let i = 1; i <= 5; i++) {
    migrations.push(`CREATE TABLE extra${i} (id INTEGER PRIMARY KEY) STRICT`)
    abrir(migrations).close()
  }
  assert.deepEqual(copias().map(versao).sort((a, b) => a - b), [3, 4, 5].map((i) => SCHEMA_VERSION + i))
  const db = abrir(migrations)
  assert.deepEqual(contar(db), UMA_DE_CADA)
})

test('banco em memória abre na versão atual', () => {
  const db = openDb(':memory:')
  assert.equal(pragma(db, 'user_version'), SCHEMA_VERSION)
  assert.equal(pragma(db, 'foreign_keys'), 1)
  db.close()
})

test('migração da repetição e das dependências sobre banco v4 com dados: nada muda e as colunas novas nascem vazias', (t) => {
  const { abrir, cru, copias } = temp(t)
  const v4 = abrir(MIGRATIONS.slice(0, 4))
  semear(v4)
  v4.exec(`
    INSERT INTO statuses (space_id, name, color, done) VALUES (1, 'Concluído', '#888888', 1);
    INSERT INTO tasks (space_id, status_id, title, description, priority, start_date, due_date, tags, subtasks, position, done_at)
      VALUES (1, 2, 'Pagar a conta', 'até sexta', 3, '2025-03-01', '2025-03-04', '["casa"]', '[{"id":"a","title":"boleto","done":true}]', 7, '2025-03-04T05:06:07.000Z');
    INSERT INTO trash (kind, space_id, title, payload) VALUES ('task', 1, 'Na lixeira', '{"row":{"id":99,"space_id":1,"status_id":1,"title":"Na lixeira"}}');
    INSERT INTO doc_versions (doc_id, title, content, saved_at) VALUES (1, 'Notas', 'antes', '2026-01-01T00:00:00.000Z');
    INSERT INTO writes (key, response) VALUES ('k', 'null');
  `)
  const tudo = (db: DatabaseSync) =>
    [...TABELAS, 'trash', 'doc_versions', 'writes'].map((tabela) => db.prepare(`SELECT * FROM ${tabela} ORDER BY id`).all().map((r) => ({ ...r })))
  const antes = tudo(v4)
  v4.close()

  const db = abrir(MIGRATIONS.slice(0, 5))
  assert.equal(pragma(db, 'user_version'), 5)
  const depois = tudo(db)
  const tarefas = depois[TABELAS.indexOf('tasks')]!
  assert.equal(tarefas.length, 2)
  for (const tarefa of tarefas) {
    assert.deepEqual([tarefa.repeat, tarefa.blocked_by], ['', '[]'])
    delete tarefa.repeat
    delete tarefa.blocked_by
  }
  assert.deepEqual(depois, antes, 'fora as duas colunas novas, tudo como estava')
  db.exec(`UPDATE tasks SET repeat = 'week', blocked_by = '[1]' WHERE id = 2`)
  assert.throws(() => db.exec('UPDATE tasks SET repeat = NULL'), /NOT NULL/)
  assert.throws(() => db.exec('UPDATE tasks SET blocked_by = NULL'), /NOT NULL/)
  assert.deepEqual(copias().map(versao), [5])
  assert.deepEqual(tudo(cru(copias()[0])).slice(0, -1), antes.slice(0, -1), 'a cópia de antes tem os mesmos dados')
})

test('migração dos anexos sobre banco v5 com dados: nada muda, a tabela nova nasce vazia e nunca reaproveita id', (t) => {
  const { abrir, cru, copias } = temp(t)
  const v5 = abrir(MIGRATIONS.slice(0, 5))
  semear(v5)
  v5.exec(`
    INSERT INTO tasks (space_id, status_id, title, repeat, blocked_by, due_date) VALUES (1, 1, 'Repete', 'week', '[1]', '2026-03-04');
    INSERT INTO trash (kind, space_id, title, payload) VALUES ('task', 1, 'Na lixeira', '{"row":{"id":99,"space_id":1,"status_id":1,"title":"Na lixeira"}}');
    INSERT INTO doc_versions (doc_id, title, content, saved_at) VALUES (1, 'Notas', 'antes', '2026-01-01T00:00:00.000Z');
    INSERT INTO writes (key, response) VALUES ('k', 'null');
  `)
  const tudo = (db: DatabaseSync) =>
    [...TABELAS, 'trash', 'doc_versions', 'writes'].map((tabela) => db.prepare(`SELECT * FROM ${tabela} ORDER BY id`).all().map((r) => ({ ...r })))
  const antes = tudo(v5)
  v5.close()

  const db = abrir(MIGRATIONS.slice(0, 6))
  assert.equal(pragma(db, 'user_version'), 6)
  assert.deepEqual(tudo(db), antes, 'tudo como estava')
  assert.deepEqual(db.prepare('SELECT * FROM files').all(), [])
  assert.deepEqual(copias().map(versao), [6])
  assert.deepEqual(tudo(cru(copias()[0])).slice(0, -1), antes.slice(0, -1), 'a cópia de antes tem os mesmos dados')

  const anexar = db.prepare("INSERT INTO files (owner_kind, owner_id, name, type, size, data) VALUES (?, 99, 'a.txt', 'application/octet-stream', 1, x'61')")
  // Sem chave estrangeira: o dono 99 está na lixeira, e o anexo espera por ele.
  assert.equal(anexar.run('task').lastInsertRowid, 1)
  assert.equal(anexar.run('doc').lastInsertRowid, 2)
  assert.throws(() => anexar.run('space'), /CHECK/)
  assert.throws(() => db.exec('UPDATE files SET data = NULL'), /NOT NULL/)
  const [primeiro] = db.prepare('SELECT * FROM files ORDER BY id').all()
  assert.deepEqual({ ...primeiro, created_at: '' }, {
    id: 1, owner_kind: 'task', owner_id: 99, name: 'a.txt', type: 'application/octet-stream', size: 1, created_at: '', deleted_at: null, data: new Uint8Array([0x61]),
  })
  // Um texto pode continuar citando /api/files/<id>: um id apagado não pode voltar com outro conteúdo.
  db.exec('DELETE FROM files')
  assert.equal(anexar.run('task').lastInsertRowid, 3)
})
