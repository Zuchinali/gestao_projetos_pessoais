import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { tx } from './db.ts'

export class HttpError extends Error {
  status: number
  data?: unknown
  constructor(status: number, message: string, data?: unknown) {
    super(message)
    this.status = status
    this.data = data
  }
}
const bad = (msg: string): never => {
  throw new HttpError(400, msg)
}

type Row = Record<string, SQLInputValue>
type Body = Record<string, unknown>
type Check = (v: unknown) => SQLInputValue

const text =
  (label: string, max: number, required = false): Check =>
  (v) => {
    if (typeof v !== 'string') return bad(`${label}: esperado texto.`)
    const s = required ? v.trim() : v
    if (required && !s) return bad(`${label} não pode ficar vazio.`)
    if (s.length > max) return bad(`${label} passou do limite de ${max} caracteres.`)
    if (s.includes('\0')) return bad(`${label}: o texto tem caracteres inválidos.`) // o SQLite cortaria ali
    return s
  }
const color: Check = (v) =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : bad('Cor inválida.')
const id: Check = (v) => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : bad('Identificador inválido.'))
const flag: Check = (v) => (typeof v === 'boolean' ? Number(v) : bad('Valor inválido.'))
const priority: Check = (v) =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 4 ? (v as number) : bad('Prioridade inválida.')
const date: Check = (v) => {
  if (v === null) return null
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return bad('Data inválida.')
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : bad('Data inválida.')
}
const url: Check = (v) => {
  const s = text('Link', 2000, true)(v) as string
  const u = URL.canParse(s) ? new URL(s) : null
  return u && (u.protocol === 'https:' || u.protocol === 'http:')
    ? u.href
    : bad('Link inválido: use um endereço que comece com http:// ou https://.')
}
const tags: Check = (v) => {
  if (!Array.isArray(v) || v.length > 30) return bad('Etiquetas inválidas.')
  return JSON.stringify([...new Set(v.map((t) => text('Etiqueta', 40, true)(t) as string))])
}
const subtasks: Check = (v) => {
  if (!Array.isArray(v) || v.length > 500) return bad('Subtarefas inválidas.')
  return JSON.stringify(
    v.map((s) => ({
      id: text('Subtarefa', 64, true)(s?.id),
      title: text('Subtarefa', 500, true)(s?.title),
      done: typeof s?.done === 'boolean' ? s.done : bad('Subtarefa inválida.'),
    })),
  )
}

const TABLES = {
  spaces: { name: text('Nome', 80, true), color, icon: text('Ícone', 16) },
  statuses: { space_id: id, name: text('Nome', 60, true), color, done: flag },
  tasks: {
    space_id: id,
    status_id: id,
    title: text('Título', 500, true),
    description: text('Descrição', 200_000),
    priority,
    start_date: date,
    due_date: date,
    tags,
    subtasks,
  },
  docs: { space_id: id, title: text('Título', 300, true), content: text('Conteúdo', 2_000_000) },
  bookmarks: { space_id: id, url, title: text('Título', 300, true), description: text('Descrição', 2000) },
} satisfies Record<string, Record<string, Check>>

/**
 * A tela manda em `base` o que ela tinha antes da mudança. Se outro aparelho mexeu nesse meio-tempo, as duas mudanças
 * são juntadas em vez de a última apagar a outra.
 */
type Item = { id: string }
export function mergeList<T extends Item>(base: T[], mine: T[], theirs: T[]): T[] {
  const find = (list: T[], x: T) => list.find((y) => y.id === x.id)
  const kept = theirs.flatMap((now) => {
    const was = find(base, now)
    const my = find(mine, now)
    if (!my) return was ? [] : [now]
    const changes = Object.entries(my).filter(([k, v]) => v !== (was as Record<string, unknown> | undefined)?.[k])
    return [{ ...now, ...Object.fromEntries(changes) }]
  })
  return [...kept, ...mine.filter((x) => !find(theirs, x) && !find(base, x))]
}
/** O resultado sempre começa com `mine`: a tela conta com isso para não atrapalhar quem continua digitando. */
export function mergeText(base: string, mine: string, theirs: string): string {
  if (theirs === base || theirs === mine) return mine
  // ponytail: guarda as duas versões, uma depois da outra; juntar linha a linha se isso incomodar.
  const extra = theirs.startsWith(base) ? theirs.slice(base.length) : theirs
  return mine + (extra.startsWith('\n') ? extra : `\n\n---\n\n${extra}`)
}
function mergeTask(current: Row, row: Row, base: Body) {
  const list = (s: unknown) => JSON.parse(s as string)
  if (row.description !== undefined && base.description !== undefined) {
    const was = TABLES.tasks.description(base.description) as string
    row.description = TABLES.tasks.description(mergeText(was, row.description as string, current.description as string))
  }
  if (row.subtasks !== undefined && base.subtasks !== undefined) {
    row.subtasks = subtasks(mergeList(list(subtasks(base.subtasks)), list(row.subtasks), list(current.subtasks)))
  }
  if (row.tags !== undefined && base.tags !== undefined) {
    const items = (json: unknown) => (list(json) as string[]).map((t) => ({ id: t }))
    row.tags = tags(mergeList(items(tags(base.tags)), items(row.tags), items(current.tags)).map((t) => t.id))
  }
}

type Table = keyof typeof TABLES
const isTable = (s: string | undefined): s is Table => s !== undefined && Object.hasOwn(TABLES, s)

/** Coluna que delimita a ordenação de cada tabela ordenável. */
const SCOPE: Partial<Record<Table, string>> = { spaces: '1', statuses: 'space_id', tasks: 'status_id' }

const DEFAULT_STATUSES: [string, string, number][] = [
  ['A fazer', '#64748b', 0],
  ['Em andamento', '#a35f00', 0],
  ['Concluído', '#2c7d4f', 1],
]

function pick(table: Table, body: Body): Row {
  const out: Row = {}
  for (const [col, check] of Object.entries(TABLES[table])) {
    if (body[col] !== undefined) out[col] = (check as Check)(body[col])
  }
  return out
}

function present(table: Table, row: Row): Row {
  const r: Record<string, unknown> = { ...row }
  if (table === 'statuses') r.done = Boolean(r.done)
  if (table === 'tasks') {
    r.tags = JSON.parse(r.tags as string)
    r.subtasks = JSON.parse(r.subtasks as string)
  }
  // O texto do doc só vai em GET docs/<id>; quem acabou de gravar já o tem.
  if (table === 'docs') delete r.content
  return r as Row
}

export function createApi(db: DatabaseSync) {
  const all = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args) as Row[]
  const get = (table: Table, rowId: number): Row =>
    (db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(rowId) as Row | undefined) ??
    (() => {
      throw new HttpError(404, 'Este item não existe mais.')
    })()

  function insert(table: Table, row: Row): number {
    const cols = Object.keys(row)
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
    return Number(db.prepare(sql).run(...Object.values(row)).lastInsertRowid)
  }

  function nextPosition(table: Table, scope: SQLInputValue): number {
    const row = db
      .prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM ${table} WHERE ${SCOPE[table]} = ?`)
      .get(scope) as { p: number }
    return row.p
  }

  // Uma instrução só acerta a data de conclusão: quem está em coluna concluída sem data ganha agora, quem saiu perde.
  // Quem já tinha data e continua concluída não entra no WHERE, então não muda.
  // ponytail: olha todas as tarefas do banco a cada mudança de coluna; restringir ao espaço se a medida com 1.000 pedir.
  const syncDone = db.prepare(`
    UPDATE tasks SET done_at = CASE WHEN done_at IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END
    WHERE (done_at IS NULL) = (SELECT done FROM statuses WHERE id = tasks.status_id)`)

  /** Regras que cruzam campos de uma tarefa. */
  function checkTask(t: Row) {
    if (t.start_date && t.due_date && t.start_date > t.due_date) bad('O início precisa ser antes do prazo.')
    if (get('statuses', t.status_id as number).space_id !== t.space_id) bad('A coluna é de outro espaço.')
  }

  /** Põe o item antes de `before` (ou no fim) dentro de `scope` e renumera. */
  function place(table: Table, rowId: number, scope: SQLInputValue, before: number | null) {
    const ids = all(`SELECT id FROM ${table} WHERE ${SCOPE[table]} = ? AND id <> ? ORDER BY position, id`, scope, rowId)
      .map((r) => r.id as number)
    const at = before === null ? -1 : ids.indexOf(before)
    ids.splice(at < 0 ? ids.length : at, 0, rowId)
    // ponytail: renumera a coluna inteira a cada arraste; trocar por posições fracionárias se passar de milhares.
    const upd = db.prepare(`UPDATE ${table} SET position = ? WHERE id = ?`)
    ids.forEach((x, i) => upd.run(i, x))
  }

  function create(table: Table, body: Body) {
    const row = pick(table, body)
    if (table !== 'spaces') get('spaces', (row.space_id ?? bad('Falta o espaço.')) as number)
    const required = { spaces: ['name', 'color'], statuses: ['name', 'color'], tasks: ['status_id', 'title'], docs: ['title'], bookmarks: ['url', 'title'] }
    for (const col of required[table]) if (row[col] === undefined) bad(`Falta o campo ${col}.`)
    if (table === 'tasks') checkTask(row)
    if (SCOPE[table]) row.position = nextPosition(table, table === 'spaces' ? 1 : row[SCOPE[table]]!)
    const newId = insert(table, row)
    if (table === 'spaces') {
      DEFAULT_STATUSES.forEach(([name, c, done], position) =>
        insert('statuses', { space_id: newId, name, color: c, done, position }),
      )
    }
    if (table === 'tasks') syncDone.run()
    return present(table, get(table, newId))
  }

  function update(table: Table, rowId: number, body: Body) {
    const current = get(table, rowId)
    const row = pick(table, body)
    delete row.space_id
    if (table === 'docs') {
      if (body.rev !== current.rev) throw new HttpError(409, 'Este doc foi alterado em outro lugar.', current)
      row.rev = (current.rev as number) + 1
      row.updated_at = new Date().toISOString()
    }
    if (table === 'tasks') {
      if (body.base && typeof body.base === 'object') mergeTask(current, row, body.base as Body)
      checkTask({ ...current, ...row })
      if (row.status_id !== undefined && row.status_id !== current.status_id) {
        row.position = nextPosition('tasks', row.status_id)
      }
    }
    const cols = Object.keys(row)
    if (cols.length) {
      const sql = `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`
      db.prepare(sql).run(...Object.values(row), rowId)
    }
    if (row.status_id !== undefined || row.done !== undefined) syncDone.run()
    return present(table, get(table, rowId))
  }

  function move(table: Table, rowId: number, body: Body) {
    const current = get(table, rowId)
    const before = body.before_id == null ? null : (id(body.before_id) as number)
    let scope: SQLInputValue = 1
    if (table === 'statuses') scope = current.space_id!
    if (table === 'tasks') {
      scope = body.status_id === undefined ? current.status_id! : id(body.status_id)
      checkTask({ ...current, status_id: scope })
      db.prepare('UPDATE tasks SET status_id = ? WHERE id = ?').run(scope, rowId)
    }
    place(table, rowId, scope, before)
    if (table === 'tasks') syncDone.run()
    return present(table, get(table, rowId))
  }

  /** Leva a tarefa para o fim de uma coluna de outro espaço: a pedida ou a primeira não concluída. */
  function moveSpace(rowId: number, body: Body) {
    const current = get('tasks', rowId)
    const spaceId = id(body.space_id) as number
    if (!db.prepare('SELECT 1 FROM spaces WHERE id = ?').get(spaceId)) throw new HttpError(404, 'O espaço de destino não existe mais.')
    let statusId = current.status_id as number
    if (body.status_id !== undefined) {
      statusId = id(body.status_id) as number
      if (get('statuses', statusId).space_id !== spaceId) bad('A coluna é de outro espaço.')
    } else if (spaceId !== current.space_id) {
      const first = db.prepare('SELECT id FROM statuses WHERE space_id = ? ORDER BY done, position, id LIMIT 1').get(spaceId)
      statusId = (first ?? bad('O espaço de destino não tem colunas.')).id as number
    }
    if (statusId !== current.status_id) {
      db.prepare('UPDATE tasks SET space_id = ?, status_id = ?, position = ? WHERE id = ?')
        .run(spaceId, statusId, nextPosition('tasks', statusId), rowId)
      syncDone.run()
    }
    return present('tasks', get('tasks', rowId))
  }

  function remove(table: Table, rowId: number, query: URLSearchParams) {
    const current = get(table, rowId)
    if (table === 'statuses') {
      const others = all('SELECT id FROM statuses WHERE space_id = ? AND id <> ?', current.space_id!, rowId)
      if (!others.length) bad('O quadro precisa de pelo menos uma coluna.')
      const tasks = all('SELECT id FROM tasks WHERE status_id = ? ORDER BY position, id', rowId)
      if (tasks.length) {
        const target = Number(query.get('move_to'))
        if (!others.some((s) => s.id === target)) bad('Escolha para qual coluna mover as tarefas.')
        let position = nextPosition('tasks', target)
        const upd = db.prepare('UPDATE tasks SET status_id = ?, position = ? WHERE id = ?')
        for (const t of tasks) upd.run(target, position++, t.id!)
        syncDone.run()
      }
    }
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(rowId)
    return null
  }

  function spaceData(spaceId: number) {
    get('spaces', spaceId)
    return {
      statuses: all('SELECT * FROM statuses WHERE space_id = ? ORDER BY position, id', spaceId).map((r) => present('statuses', r)),
      tasks: all('SELECT * FROM tasks WHERE space_id = ? ORDER BY position, id', spaceId).map((r) => present('tasks', r)),
      docs: all('SELECT id, space_id, title, updated_at, rev FROM docs WHERE space_id = ? ORDER BY updated_at DESC, id DESC', spaceId),
      bookmarks: all('SELECT * FROM bookmarks WHERE space_id = ? ORDER BY id DESC', spaceId),
    }
  }

  function route(method: string, path: string, query: URLSearchParams, body: Body): unknown {
    const [table, rawId, action, extra] = path.split('/')
    if (!isTable(table) || extra !== undefined) throw new HttpError(404, 'Rota não encontrada.')
    if (rawId === undefined) {
      if (method === 'GET' && table === 'spaces') return all('SELECT * FROM spaces ORDER BY position, id')
      if (method === 'POST') return create(table, body)
      throw new HttpError(405, 'Método não permitido.')
    }
    if (!/^\d{1,15}$/.test(rawId)) throw new HttpError(404, 'Rota não encontrada.')
    const rowId = Number(rawId)
    if (action === 'move' && method === 'POST' && SCOPE[table]) return move(table, rowId, body)
    if (action === 'move-space' && method === 'POST' && table === 'tasks') return moveSpace(rowId, body)
    if (action !== undefined) throw new HttpError(404, 'Rota não encontrada.')
    if (method === 'GET' && table === 'spaces') return spaceData(rowId)
    if (method === 'GET' && table === 'docs') return get('docs', rowId)
    if (method === 'PATCH') return update(table, rowId, body)
    if (method === 'DELETE') return remove(table, rowId, query)
    throw new HttpError(405, 'Método não permitido.')
  }

  const known = db.prepare('SELECT response FROM writes WHERE key = ?')
  const remember = db.prepare('INSERT INTO writes (key, response) VALUES (?, ?)')
  const forget = db.prepare('DELETE FROM writes WHERE id <= ?')

  /** `path` já vem sem o prefixo /api/. `key` identifica a gravação: repetir com a mesma chave não grava de novo. */
  return function handle(method: string, path: string, query: URLSearchParams, body: Body, key = ''): unknown {
    if (method === 'GET') return route(method, path, query, body)
    if (key.length > 100) bad('Chave inválida.')
    return tx(db, () => {
      const before = key && (known.get(key) as { response: string } | undefined)
      if (before) return JSON.parse(before.response)
      const result = route(method, path, query, body)
      if (key) forget.run(Number(remember.run(key, JSON.stringify(result)).lastInsertRowid) - 1000)
      return result
    })
  }
}
