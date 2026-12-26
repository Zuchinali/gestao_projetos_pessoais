import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { addDays, fromDay, nextDate, parseRepeat, toDay } from '../shared/repeat.ts'
import { plain } from '../shared/text.ts'
import type { Agenda, AgendaItem, Restored, SearchHit, TrashKind } from '../shared/types.ts'
import { tx } from './db.ts'
import { fileName, MAX_FILE, MAX_FILES, sniff, TOO_BIG } from './files.ts'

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
const isDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v)
}
const date: Check = (v) => (v === null || isDate(v) ? v : bad('Data inválida.'))
const repeat: Check = (v) =>
  typeof v === 'string' && (v === '' || parseRepeat(v)) ? v : bad('Repetição inválida.')
const MAX_BLOCKERS = 20
const TOO_MANY_BLOCKERS = `Uma tarefa pode ser bloqueada por no máximo ${MAX_BLOCKERS} outras.`
const blockedBy: Check = (v) => {
  if (!Array.isArray(v)) return bad('Dependências inválidas.')
  if (v.length > MAX_BLOCKERS) return bad(TOO_MANY_BLOCKERS)
  return JSON.stringify([...new Set(v.map(id))])
}

/**
 * O "hoje" de quem está usando: a data do aparelho (cabeçalho X-Today), aceita só se estiver a no máximo 1 dia da data
 * local do servidor, que é o quanto dois fusos podem diferir. Fora disso, ou malformada, vale a do servidor.
 */
export function deviceToday(header: string, now = new Date()): string {
  const server = fromDay(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000)
  return isDate(header) && Math.abs(toDay(header) - toDay(server)) <= 1 ? header : server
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
  spaces: { name: text('Nome', 80, true), color, icon: text('Ícone', 16), archived: flag },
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
    repeat,
    blocked_by: blockedBy,
  },
  docs: { space_id: id, title: text('Título', 300, true), content: text('Conteúdo', 2_000_000) },
  bookmarks: { space_id: id, url, title: text('Título', 300, true), description: text('Descrição', 2000) },
} satisfies Record<string, Record<string, Check>>

/**
 * A tela manda em `base` o que ela tinha antes da mudança. Se outro aparelho mexeu nesse meio-tempo, as duas mudanças
 * são juntadas em vez de a última apagar a outra.
 */
type Item = { id: string | number }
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

const KIND: Record<Table, TrashKind> = { spaces: 'space', statuses: 'status', tasks: 'task', docs: 'doc', bookmarks: 'bookmark' }
/** O que cada entrada da lixeira guarda: a linha e, conforme o tipo, o que saiu junto com ela. */
type Trashed = { row: Row; versions?: Row[]; statuses?: Row[]; tasks?: Row[]; docs?: Row[]; bookmarks?: Row[] }

const TRASH_DAYS = 30
const VERSION_GAP = 10 * 60_000
const VERSIONS_KEPT = 50
const MAX_HITS = 50

/** As tabelas que podem ter anexos, pelo owner_kind. */
const OWNERS = { task: 'tasks', doc: 'docs' } as const
const FILE_COLS = 'id, owner_kind, owner_id, name, type, size, created_at'
const NO_FILE = 'Este anexo não existe mais.'
/** SQL: o texto da coluna cita o anexo da linha de `files`? O espaço no fim faz valer o endereço que encerra o texto; 1 não casa com 12. */
const cites = (column: string) => `${column} || ' ' GLOB '*/api/files/' || files.id || '[^0-9]*'`

/**
 * Tira de vez da lixeira as entradas que casam com `where` (escrito sobre a tabela trash, com ?1) e diz quantas foram.
 * As versões dos docs moram dentro da entrada e vão junto. Os anexos ficaram na tabela deles esperando o dono voltar:
 * saem agora os da tarefa ou do doc da entrada e os de todas as tarefas e docs de dentro de um espaço.
 * Fica o anexo que uma tarefa ou um doc vivo ainda cita no texto: a próxima de uma tarefa que repete, a duplicada e a
 * cópia "(minha versão)" de um doc nascem com os mesmos endereços /api/files/<id> do original.
 * Quem chama abre a transação.
 * ponytail: o anexo poupado fica sem dono para sempre (não conta no limite nem aparece em lista; só é servido pelo id),
 * e só o texto de itens vivos é olhado, não o de outros itens da lixeira. Se o disco pesar ou isso incomodar, passar o
 * anexo para quem o cita.
 * ponytail: lê as entradas que casam mais de uma vez (o JSON de cada uma é aberto pelo SQLite); juntar numa leitura só
 * se a lixeira passar de centenas de itens grandes.
 */
function dropTrash(db: DatabaseSync, where: string, arg: SQLInputValue): number {
  db.prepare(`
    DELETE FROM files WHERE (owner_kind, owner_id) IN (
      SELECT kind, json_extract(payload, '$.row.id') FROM trash WHERE kind IN ('task', 'doc') AND ${where}
      UNION ALL
      SELECT 'task', json_extract(j.value, '$.id') FROM trash, json_each(trash.payload, '$.tasks') j WHERE kind = 'space' AND ${where}
      UNION ALL
      SELECT 'doc', json_extract(j.value, '$.id') FROM trash, json_each(trash.payload, '$.docs') j WHERE kind = 'space' AND ${where})
    AND NOT EXISTS (SELECT 1 FROM tasks WHERE ${cites('description')})
    AND NOT EXISTS (SELECT 1 FROM docs WHERE ${cites('content')})`).run(arg)
  return Number(db.prepare(`DELETE FROM trash WHERE ${where}`).run(arg).changes)
}

/**
 * Apaga de vez o que está na lixeira há mais de 30 dias, com os anexos de cada item, e diz quantos itens foram.
 * Anexo removido sozinho (o dono continua) também some depois de 30 dias.
 */
export function purgeTrash(db: DatabaseSync, now = new Date()): number {
  const limit = new Date(now.getTime() - TRASH_DAYS * 86_400_000).toISOString()
  return tx(db, () => {
    db.prepare('DELETE FROM files WHERE deleted_at < ?').run(limit)
    db.prepare('DELETE FROM inbox WHERE deleted_at < ?').run(limit)
    return dropTrash(db, 'trash.deleted_at < ?1', limit)
  })
}

/** Texto corrido para o trecho da busca: sem a marcação do Markdown. */
const unmark = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // link e imagem: fica o texto
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+(\[[ xX]\]\s+)?/gm, '') // título, citação, item de lista e caixa de marcar
    .replace(/[*`~|]+|[-=_]{3,}/g, '') // ênfase, código, riscado, tabela e linha divisória
    .replace(/\s+/g, ' ')
    .trim()

/** Rodízio entre os tipos: a primeira linha de cada `kind`, depois a segunda de cada, e assim por diante. */
function takeTurns<T extends { kind?: unknown }>(rows: T[]): T[] {
  const seen = new Map<unknown, number>()
  const turn = new Map(rows.map((r) => [r, seen.set(r.kind, (seen.get(r.kind) ?? 0) + 1).get(r.kind)!]))
  return rows.toSorted((a, b) => turn.get(a)! - turn.get(b)!)
}

/** Até ~120 caracteres do texto em volta da primeira palavra achada; o começo dele se nenhuma está lá (achou só no título). */
function snippet(body: string, words: string[]): string {
  // NFC: letra acentuada é um caractere só, então a posição achada no texto sem acento vale para o texto com acento.
  // ponytail: cada letra sem forma composta (rara em português) desloca o trecho em um caractere; mapear posição a posição se aparecer.
  const text = unmark(body).normalize('NFC')
  const flat = plain(text)
  const found = words.map((w) => flat.indexOf(w)).filter((i) => i >= 0)
  const at = found.length ? Math.min(...found) : 0
  let start = Math.max(0, at - 40)
  const space = text.indexOf(' ', start)
  if (start > 0 && space >= 0 && space < at) start = space + 1 // começa em palavra inteira
  return (start > 0 ? '…' : '') + text.slice(start, start + 120).trim() + (start + 120 < text.length ? '…' : '')
}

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
  if (table === 'spaces') r.archived = Boolean(r.archived)
  if (table === 'docs') r.pinned = Boolean(r.pinned)
  if (table === 'tasks') {
    r.tags = JSON.parse(r.tags as string)
    r.subtasks = JSON.parse(r.subtasks as string)
    r.blocked_by = JSON.parse(r.blocked_by as string)
  }
  // O texto do doc só vai em GET docs/<id>; quem acabou de gravar já o tem.
  if (table === 'docs') delete r.content
  return r as Row
}

export function createApi(db: DatabaseSync) {
  const all = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args) as Row[]
  const one = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args) as Row | undefined
  const fail = (status: number, msg: string): never => {
    throw new HttpError(status, msg)
  }
  const get = (table: Table, rowId: number): Row =>
    one(`SELECT * FROM ${table} WHERE id = ?`, rowId) ?? fail(404, 'Este item não existe mais.')

  function insert(table: Table | 'trash' | 'doc_versions' | 'files', row: Row): number {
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
    WHERE (done_at IS NULL) = (SELECT done FROM statuses WHERE id = tasks.status_id)
    RETURNING *`)

  // O "hoje" de quem fez o pedido em andamento. `handle` preenche antes de cada um; tudo aqui é síncrono, não há dois ao mesmo tempo.
  let today = ''
  /** O dia em que a gravação foi feita no aparelho (cabeçalho X-Made): sem conexão, pode ser antes do dia em que chega. */
  let made = today

  const existsIn = db.prepare('SELECT 1 FROM tasks WHERE id = ? AND space_id = ?')
  const liveFiles = db.prepare('SELECT count(*) AS n FROM files WHERE owner_kind = ? AND owner_id = ? AND deleted_at IS NULL')
  const countFiles = (kind: SQLInputValue, ownerId: SQLInputValue) => (liveFiles.get(kind, ownerId) as { n: number }).n
  /**
   * Os anexos de um doc que o texto dele ainda cita: só esses contam para o limite. O doc não tem lista de anexos nem
   * botão de remover, então a imagem tirada do texto ocuparia a vaga para sempre.
   * ponytail: o que saiu do texto continua guardado (o histórico de versões e as cópias ainda podem citar) e deixa de
   * ter teto por doc; se o disco pesar, apagar os anexos de doc que nenhum texto vivo nem versão cita.
   */
  const citedFiles = db.prepare(
    `SELECT count(*) AS n FROM files, docs WHERE docs.id = ?1 AND owner_kind = 'doc' AND owner_id = ?1 AND files.deleted_at IS NULL AND ${cites('content')}`,
  )
  /**
   * A tarefa como a tela vê. Em blocked_by só vai quem existe no mesmo espaço: quem está na lixeira continua guardado e
   * volta ao restaurar. `files` é contado aqui, a não ser que a consulta já tenha trazido (a leitura do espaço traz).
   */
  function showTask(row: Row): Row {
    const t = present('tasks', row) as Record<string, unknown>
    t.blocked_by = (t.blocked_by as number[]).filter((b) => existsIn.get(b, row.space_id!))
    t.files ??= countFiles('task', row.id!)
    return t as Row
  }
  const show = (table: Table, row: Row) => (table === 'tasks' ? showTask(row) : present(table, row))
  const withNext = <T extends object>(result: T, next: Row[]) => (next.length ? { ...result, next } : result)

  /**
   * A próxima de uma tarefa que repete e acabou de ser concluída: no fim da primeira coluna não concluída do espaço dela,
   * com as datas avançadas e as subtarefas desmarcadas. A concluída deixa de repetir, então reabrir e concluir de novo
   * não cria outra. Sem coluna não concluída nada é criado e ela continua repetindo.
   */
  function spawn(t: Row): Row[] {
    const statusId = one('SELECT id FROM statuses WHERE space_id = ? AND done = 0 ORDER BY position, id LIMIT 1', t.space_id)?.id
    // Contada da conclusão, a série parte do dia em que a tarefa foi concluída, e não do dia em que isso chegou aqui.
    const due = nextDate(t.due_date as string, t.repeat as string, parseRepeat(t.repeat as string)?.fromDone ? made : today)
    if (statusId === undefined || !isDate(due)) return [] // sem onde pôr, ou a data passou do ano 9999
    const shift = toDay(due) - toDay(t.due_date as string)
    const newId = insert('tasks', {
      space_id: t.space_id!, status_id: statusId, title: t.title!, description: t.description!, priority: t.priority!,
      tags: t.tags!, repeat: t.repeat!, due_date: due, start_date: t.start_date && addDays(t.start_date as string, shift),
      subtasks: JSON.stringify(JSON.parse(t.subtasks as string).map((s: object) => ({ ...s, done: false }))),
      position: nextPosition('tasks', statusId),
    })
    db.prepare("UPDATE tasks SET repeat = '' WHERE id = ?").run(t.id!)
    return [showTask(get('tasks', newId))]
  }

  /** Acerta as datas de conclusão e cria a próxima de cada tarefa que repete e passou a concluída agora. Devolve as criadas. */
  const settle = (): Row[] => (syncDone.all() as Row[]).flatMap((t) => (t.done_at && t.repeat && t.due_date ? spawn(t) : []))

  // Alguma das que bloqueiam a tarefa ?1 existe no espaço dela e não está em coluna concluída.
  const waits = db.prepare(`
    SELECT 1 FROM tasks t, json_each(t.blocked_by) j JOIN tasks b ON b.id = j.value AND b.space_id = t.space_id
    JOIN statuses s ON s.id = b.status_id WHERE t.id = ?1 AND s.done = 0 LIMIT 1`)
  const isDone = (statusId: SQLInputValue) => Boolean(one('SELECT 1 FROM statuses WHERE id = ? AND done', statusId))
  /** Junta à resposta quem a tarefa liberou, se ela acabou de ser concluída: as que dependiam dela e não esperam mais ninguém. */
  function withFreed<T extends object>(result: T, was: Row): T {
    if (isDone(was.status_id!) || !isDone(get('tasks', was.id as number).status_id!)) return result
    const freed = all(`SELECT t.id, t.title FROM tasks t JOIN statuses s ON s.id = t.status_id
      WHERE t.space_id = ? AND s.done = 0 AND EXISTS (SELECT 1 FROM json_each(t.blocked_by) WHERE value = ?) ORDER BY t.position, t.id`,
    was.space_id!, was.id!).filter((t) => !waits.get(t.id!))
    return freed.length ? { ...result, freed: freed.map((t) => t.title) } : result
  }

  /** Quem bloqueia cada tarefa do espaço, como está guardado. */
  const blockersIn = (spaceId: SQLInputValue) =>
    new Map(all('SELECT id, blocked_by FROM tasks WHERE space_id = ?', spaceId).map((r) => [r.id as number, JSON.parse(r.blocked_by as string) as number[]]))
  /** Seguindo "bloqueada por" a partir de `from`, só por tarefas que existem: chega em `target`? */
  function reaches(from: number[], target: number, graph: Map<number, number[]>): boolean {
    const seen = new Set<number>()
    const stack = [...from]
    while (stack.length) {
      const x = stack.pop()!
      if (x === target) return true
      if (!seen.has(x)) stack.push(...(graph.get(x) ?? []))
      seen.add(x)
    }
    return false
  }

  /**
   * A lista de quem bloqueia a tarefa, pronta para gravar: o que a tela mandou juntado com o que está guardado, como as
   * etiquetas. Sem `base`, vale o que a tela via: o guardado menos quem está na lixeira, que assim continua guardado.
   * `task` é a tarefa como está guardada; a que ainda vai ser criada só tem o espaço.
   */
  function blockers(task: Row, mine: string, base: unknown): string {
    const graph = blockersIn(task.space_id!)
    const stored = JSON.parse((task.blocked_by as string | undefined) ?? '[]') as number[]
    const items = (ids: number[]) => ids.map((b) => ({ id: b }))
    const was = base === undefined ? stored.filter((b) => graph.has(b)) : (JSON.parse(blockedBy(base) as string) as number[])
    const ids = mergeList(items(was), items(JSON.parse(mine)), items(stored)).map((b) => b.id)
    if (ids.includes(task.id as number)) bad('Uma tarefa não pode bloquear a si mesma.')
    // O que já estava guardado não é conferido de novo: pode ser de uma tarefa que está na lixeira.
    if (ids.some((b) => !graph.has(b) && !stored.includes(b))) bad('A tarefa que bloqueia precisa ser do mesmo espaço.')
    if (ids.filter((b) => graph.has(b)).length > MAX_BLOCKERS) bad(TOO_MANY_BLOCKERS)
    if (task.id !== undefined && reaches(ids, task.id as number, graph)) bad('Isso criaria um círculo de dependências.')
    // ponytail: id de tarefa apagada de vez da lixeira fica guardado para sempre (não aparece nem atrapalha); limpar
    // junto com a purga da lixeira se um dia essas listas pesarem.
    return JSON.stringify(ids)
  }

  /** A coluna em que entra o que chega de fora ao espaço: a primeira não concluída, ou a primeira. */
  const firstStatus = (spaceId: number) =>
    one('SELECT id FROM statuses WHERE space_id = ? ORDER BY done, position, id LIMIT 1', spaceId)?.id as number | undefined

  /** Regras que cruzam campos de uma tarefa. */
  function checkTask(t: Row) {
    if (t.start_date && t.due_date && t.start_date > t.due_date) bad('O início precisa ser antes do prazo.')
    if (get('statuses', t.status_id as number).space_id !== t.space_id) bad('A coluna é de outro espaço.')
    if (t.repeat && !t.due_date) bad('Para repetir, a tarefa precisa de prazo.')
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
    if (table === 'tasks') {
      checkTask(row)
      if (row.blocked_by !== undefined) row.blocked_by = blockers({ space_id: row.space_id! }, row.blocked_by as string, undefined)
    }
    if (SCOPE[table]) row.position = nextPosition(table, table === 'spaces' ? 1 : row[SCOPE[table]]!)
    const newId = insert(table, row)
    if (table === 'spaces') {
      DEFAULT_STATUSES.forEach(([name, c, done], position) =>
        insert('statuses', { space_id: newId, name, color: c, done, position }),
      )
    }
    const next = table === 'tasks' ? settle() : []
    return withNext(show(table, get(table, newId)), next)
  }

  function update(table: Table, rowId: number, body: Body) {
    const current = get(table, rowId)
    const row = pick(table, body)
    delete row.space_id
    if (table === 'docs') {
      if (body.rev !== current.rev) throw new HttpError(409, 'Este doc foi alterado em outro lugar.', current)
      row.rev = (current.rev as number) + 1
      row.updated_at = new Date().toISOString()
      const was = current.content as string
      const next = (row.content ?? was) as string
      if (next !== was || (row.title ?? current.title) !== current.title) {
        const last = one('SELECT saved_at FROM doc_versions WHERE doc_id = ? ORDER BY id DESC LIMIT 1', rowId)
        // Texto que encolheu muito pode ser um apagão sem querer: guarda mesmo que a última versão seja de agora há pouco.
        const lost = was.length - next.length
        const shrank = lost > 200 && lost > was.length * 0.3
        if (!last || shrank || Date.now() - Date.parse(last.saved_at as string) > VERSION_GAP) keepVersion(current)
      }
    }
    if (table === 'tasks') {
      const base = body.base && typeof body.base === 'object' ? (body.base as Body) : {}
      mergeTask(current, row, base)
      if (row.due_date === null && row.repeat === undefined) row.repeat = '' // sem prazo não há o que repetir
      if (row.blocked_by !== undefined) row.blocked_by = blockers(current, row.blocked_by as string, base.blocked_by)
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
    const next = row.status_id !== undefined || row.done !== undefined ? settle() : []
    const result = withNext(show(table, get(table, rowId)), next)
    return table === 'tasks' && row.status_id !== undefined ? withFreed(result, current) : result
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
    const next = table === 'tasks' ? settle() : []
    const result = withNext(show(table, get(table, rowId)), next)
    return table === 'tasks' ? withFreed(result, current) : result
  }

  /** Põe as tarefas da coluna na ordem pedida. Quem não foi citado (criado em outro aparelho) fica depois; quem não é dela é ignorado. */
  function order(statusId: number, body: Body) {
    get('statuses', statusId)
    if (!Array.isArray(body.ids)) return bad('Ordem inválida.')
    const here = all('SELECT id FROM tasks WHERE status_id = ? ORDER BY position, id', statusId).map((r) => r.id as number)
    const asked = new Set(body.ids.map(id) as number[])
    const upd = db.prepare('UPDATE tasks SET position = ? WHERE id = ?')
    ;[...[...asked].filter((x) => here.includes(x)), ...here.filter((x) => !asked.has(x))].forEach((x, i) => upd.run(i, x))
    return null
  }

  /** Leva o doc para outro espaço. O histórico e os anexos são dele, e vão junto; o texto não muda, nem a versão. */
  function moveDoc(rowId: number, body: Body) {
    get('docs', rowId)
    const spaceId = id(body.space_id) as number
    if (!one('SELECT 1 FROM spaces WHERE id = ?', spaceId)) fail(404, 'O espaço de destino não existe mais.')
    db.prepare('UPDATE docs SET space_id = ? WHERE id = ?').run(spaceId, rowId)
    return present('docs', get('docs', rowId))
  }
  /** À parte de `update`: fixar não muda o texto, então não pede nem gasta uma versão. */
  function pinDoc(rowId: number, body: Body) {
    get('docs', rowId)
    db.prepare('UPDATE docs SET pinned = ? WHERE id = ?').run(flag(body.pinned), rowId)
    return present('docs', get('docs', rowId))
  }

  /**
   * Leva a tarefa para o fim de uma coluna de outro espaço: a pedida ou a primeira não concluída. As dependências são
   * por espaço: ela deixa de ser bloqueada e de bloquear as que ficaram.
   */
  function moveSpace(rowId: number, body: Body) {
    const current = get('tasks', rowId)
    const spaceId = id(body.space_id) as number
    if (!db.prepare('SELECT 1 FROM spaces WHERE id = ?').get(spaceId)) throw new HttpError(404, 'O espaço de destino não existe mais.')
    let statusId = current.status_id as number
    if (body.status_id !== undefined) {
      statusId = id(body.status_id) as number
      if (get('statuses', statusId).space_id !== spaceId) bad('A coluna é de outro espaço.')
    } else if (spaceId !== current.space_id) {
      statusId = firstStatus(spaceId) ?? bad('O espaço de destino não tem colunas.')
    }
    let next: Row[] = []
    if (statusId !== current.status_id) {
      db.prepare('UPDATE tasks SET space_id = ?, status_id = ?, position = ? WHERE id = ?')
        .run(spaceId, statusId, nextPosition('tasks', statusId), rowId)
      if (spaceId !== current.space_id) {
        db.prepare("UPDATE tasks SET blocked_by = '[]' WHERE id = ?").run(rowId)
        db.prepare(`
          UPDATE tasks SET blocked_by = (SELECT json_group_array(value) FROM json_each(tasks.blocked_by) WHERE value <> ?1)
          WHERE space_id = ?2 AND EXISTS (SELECT 1 FROM json_each(tasks.blocked_by) WHERE value = ?1)`)
          .run(rowId, current.space_id!)
      }
      next = settle()
    }
    return withNext(showTask(get('tasks', rowId)), next)
  }

  /** Guarda no histórico o doc como está, antes de ser substituído, e mantém só as versões mais recentes dele. */
  function keepVersion(doc: Row) {
    insert('doc_versions', { doc_id: doc.id!, title: doc.title!, content: doc.content!, saved_at: new Date().toISOString() })
    db.prepare('DELETE FROM doc_versions WHERE doc_id = ? AND id <= (SELECT id FROM doc_versions WHERE doc_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)')
      .run(doc.id!, doc.id!, VERSIONS_KEPT)
  }
  const VERSION_COLS = 'id, title, saved_at, length(content) AS size'
  const version = (docId: number, versionId: number): Row =>
    one(`SELECT ${VERSION_COLS}, content FROM doc_versions WHERE id = ? AND doc_id = ?`, versionId, docId) ??
    fail(404, 'Esta versão não existe mais.')

  /** Põe a versão escolhida no lugar da atual, que antes vai para o histórico: nada se perde. */
  function restoreVersion(docId: number, versionId: number) {
    const doc = get('docs', docId)
    const v = version(docId, versionId)
    if (v.title !== doc.title || v.content !== doc.content) {
      keepVersion(doc)
      db.prepare('UPDATE docs SET title = ?, content = ?, rev = rev + 1, updated_at = ? WHERE id = ?')
        .run(v.title!, v.content!, new Date().toISOString(), docId)
    }
    return get('docs', docId)
  }

  /** Tira do histórico as versões desses docs e as devolve: vão para a lixeira junto com eles. */
  function takeVersions(where: string, arg: number): Row[] {
    const rows = all(`SELECT * FROM doc_versions WHERE ${where} ORDER BY id`, arg)
    db.prepare(`DELETE FROM doc_versions WHERE ${where}`).run(arg)
    return rows
  }

  /** Nada é apagado direto: vai para a lixeira, na mesma transação, com o que for preciso para voltar. */
  function remove(table: Table, rowId: number, query: URLSearchParams) {
    const current = get(table, rowId)
    const kept: Trashed = { row: current }
    let moved = false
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
        moved = true
      }
    }
    if (table === 'docs') kept.versions = takeVersions('doc_id = ?', rowId)
    if (table === 'spaces') {
      for (const t of ['statuses', 'tasks', 'docs', 'bookmarks'] as const) {
        kept[t] = all(`SELECT * FROM ${t} WHERE space_id = ? ORDER BY id`, rowId)
      }
      kept.versions = takeVersions('doc_id IN (SELECT id FROM docs WHERE space_id = ?)', rowId)
    }
    // ponytail: um doc enorme com 50 versões vira um JSON só (até ~100 MB no pior caso); guardar as versões à parte se pesar.
    const trashId = insert('trash', {
      kind: KIND[table],
      space_id: table === 'spaces' ? rowId : current.space_id!,
      title: (current.name ?? current.title)!,
      payload: JSON.stringify(kept),
    })
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(rowId)
    // Só depois de a coluna sair: a próxima de quem repete nasceria nela, se fosse a primeira não concluída, e sumiria junto.
    return withNext({ trash_id: trashId }, moved ? settle() : [])
  }

  /** Guarda um anexo. O nome é limpo e o tipo sai do conteúdo: nada do que o navegador declarou é aproveitado. */
  function attach(kind: keyof typeof OWNERS, ownerId: number, name: string, data: unknown) {
    if (!(data instanceof Uint8Array)) return bad('Envie o arquivo no corpo do pedido.')
    if (data.length > MAX_FILE) fail(413, TOO_BIG)
    if (!data.length) bad('Arquivo vazio.')
    get(OWNERS[kind], ownerId) // quem está na lixeira não existe: 404
    const used = kind === 'doc' ? (citedFiles.get(ownerId) as { n: number }).n : countFiles(kind, ownerId)
    if (used >= MAX_FILES) bad(`Limite de ${MAX_FILES} anexos.`)
    const row = { owner_kind: kind, owner_id: ownerId, name: fileName(name), type: sniff(data), size: data.length, data }
    return one(`SELECT ${FILE_COLS} FROM files WHERE id = ?`, insert('files', row))
  }

  /** Desfaz a remoção de um anexo. Repetir não muda nada. */
  function unremove(fileId: number) {
    const file = one('SELECT owner_kind, owner_id, deleted_at FROM files WHERE id = ?', fileId) ?? fail(404, NO_FILE)
    get(OWNERS[file.owner_kind as keyof typeof OWNERS], file.owner_id as number)
    if (file.deleted_at) {
      if (countFiles(file.owner_kind, file.owner_id) >= MAX_FILES) bad(`Limite de ${MAX_FILES} anexos.`)
      db.prepare('UPDATE files SET deleted_at = NULL WHERE id = ?').run(fileId)
    }
    return one(`SELECT ${FILE_COLS} FROM files WHERE id = ?`, fileId)
  }

  const INBOX = 'SELECT id, text, created_at FROM inbox'
  const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).toWellFormed()}…` : s)
  /** Um texto solto vira tarefa, doc ou bookmark: a primeira linha é o título, e o resto, o texto. */
  function deliver(body: string, kind: unknown, spaceId: number) {
    const split = (s: string, max: number) => {
      const [first = '', ...rest] = s.trim().split('\n')
      return { title: cut(first.trim(), max), rest: first.length > max ? s.trim() : rest.join('\n').trim() }
    }
    const made = (table: Table, row: Body) => ({ kind: KIND[table], space_id: spaceId, id: create(table, { space_id: spaceId, ...row }).id })
    get('spaces', spaceId)
    if (kind === 'task') {
      const { title, rest } = split(body, 500)
      return made('tasks', { status_id: firstStatus(spaceId) ?? bad('O espaço de destino não tem colunas.'), title, description: rest })
    }
    if (kind === 'doc') {
      const { title, rest } = split(body, 300)
      return made('docs', { title, content: rest })
    }
    if (kind !== 'bookmark') return bad('Tipo inválido.')
    const link = /https?:\/\/\S+/i.exec(body)?.[0].replace(/[.,;!?'">]+$/, '') ?? bad('O texto não tem um link.')
    const { title, rest } = split(body.replace(link, ''), 300)
    return made('bookmarks', { url: link, title: title || (URL.canParse(link) ? new URL(link).hostname : link), description: cut(rest, 2000) })
  }
  /** Guarda na caixa de entrada (nova, ou `itemId` com outro texto) ou, com `kind`, manda direto para um espaço. */
  function keep(body: Body, itemId?: number) {
    const s = text('Texto', 10_000, true)(body.text) as string
    const live = 'WHERE id = ? AND deleted_at IS NULL'
    if (itemId !== undefined && !one(`${INBOX} ${live}`, itemId)) fail(404, 'Este item não está mais na caixa de entrada.')
    if (body.kind !== undefined) {
      const made = deliver(s, body.kind, id(body.space_id) as number)
      if (itemId !== undefined) db.prepare('DELETE FROM inbox WHERE id = ?').run(itemId)
      return made
    }
    if (itemId === undefined) return one(`${INBOX} WHERE id = ?`, db.prepare('INSERT INTO inbox (text) VALUES (?)').run(s).lastInsertRowid)
    db.prepare(`UPDATE inbox SET text = ? ${live}`).run(s, itemId)
    return one(`${INBOX} ${live}`, itemId)
  }

  function trashList() {
    const counts = ['statuses', 'tasks', 'docs', 'bookmarks'].map((t) => `'${t}', json_array_length(t.payload, '$.${t}')`)
    return all(`
      SELECT t.id, t.kind, t.space_id, s.name AS space, t.title, t.deleted_at,
        CASE WHEN t.kind = 'space' THEN json_object(${counts.join(', ')}) END AS counts
      FROM trash t LEFT JOIN spaces s ON s.id = t.space_id
      ORDER BY t.deleted_at DESC, t.id DESC`,
    ).map(({ counts: c, ...item }) => (c ? { ...item, counts: JSON.parse(c as string) } : item))
  }

  /**
   * Recoloca a linha com o id de antes, para links e gravações pendentes continuarem valendo. Se ele foi ocupado
   * (só acontece com o banco mexido por fora: o SQLite não reaproveita id), entra com um novo. Devolve o id que ficou.
   * ponytail: com id novo, os anexos ficam para trás, no id antigo; levar junto se um dia isso acontecer sem mexerem no banco.
   */
  function putBack(table: Table, row: Row): number {
    const { id: old, ...rest } = row
    return insert(table, one(`SELECT 1 FROM ${table} WHERE id = ?`, old!) ? rest : row)
  }
  function putBackDoc(row: Row, versions: Row[]): number {
    const docId = putBack('docs', row)
    for (const { id: _, ...v } of versions) if (v.doc_id === row.id) insert('doc_versions', { ...v, doc_id: docId })
    return docId
  }

  function restore(trashId: number): Restored {
    const entry = one('SELECT * FROM trash WHERE id = ?', trashId) ?? fail(404, 'Este item não está mais na lixeira.')
    const kind = entry.kind as TrashKind
    const kept = JSON.parse(entry.payload as string) as Trashed
    const row = kept.row
    let spaceId = entry.space_id as number
    let newId: number
    if (kind === 'space') {
      newId = spaceId = putBack('spaces', row)
      const statusIds = new Map(kept.statuses!.map((s) => [s.id, putBack('statuses', { ...s, space_id: spaceId })]))
      for (const t of kept.tasks!) putBack('tasks', { ...t, space_id: spaceId, status_id: statusIds.get(t.status_id)! })
      for (const d of kept.docs!) putBackDoc({ ...d, space_id: spaceId }, kept.versions!)
      for (const b of kept.bookmarks!) putBack('bookmarks', { ...b, space_id: spaceId })
    } else {
      if (!one('SELECT 1 FROM spaces WHERE id = ?', spaceId)) {
        const inTrash = one("SELECT 1 FROM trash WHERE kind = 'space' AND space_id = ?", spaceId)
        fail(409, inTrash ? 'O espaço deste item foi excluído. Restaure o espaço primeiro.' : 'O espaço deste item não existe mais.')
      }
      // A coluna volta vazia (as tarefas dela foram para outra coluna quando ela saiu), na posição que tinha: excluir não
      // renumera as vizinhas, e se houve arraste no meio o ORDER BY position, id desempata.
      // Tarefa cuja coluna sumiu vai para o fim da primeira coluna; se a coluna existe, volta para o lugar em que estava.
      if (kind === 'task' && one('SELECT space_id FROM statuses WHERE id = ?', row.status_id)?.space_id !== spaceId) {
        row.status_id = firstStatus(spaceId) ?? fail(409, 'O espaço deste item não tem colunas.')
        row.position = nextPosition('tasks', row.status_id)
      }
      const table = (Object.keys(KIND) as Table[]).find((t) => KIND[t] === kind)!
      newId = kind === 'doc' ? putBackDoc(row, kept.versions!) : putBack(table, row)
      if (kind === 'task') {
        syncDone.run() // direto, sem `settle`: restaurar nunca cria a próxima de uma tarefa que repete
        // Enquanto ela esteve na lixeira as outras puderam se ligar de um jeito que, com ela de volta, fecharia um círculo.
        if (reaches(JSON.parse((row.blocked_by as string | undefined) ?? '[]'), newId, blockersIn(spaceId))) {
          db.prepare("UPDATE tasks SET blocked_by = '[]' WHERE id = ?").run(newId)
        }
      }
    }
    db.prepare('DELETE FROM trash WHERE id = ?').run(trashId)
    return { kind, space_id: spaceId, id: newId }
  }

  /** Todas as palavras precisam aparecer, sem acento nem caixa. Primeiro quem tem todas no título, depois o resto. */
  function search(q: string): SearchHit[] {
    if (q.length > 200) bad('Busca longa demais.')
    if (q.trim().length < 2) return []
    const words = plain(q).split(/\s+/).filter(Boolean)
    // Os nomes dos anexos entram no texto da tarefa e do doc; os títulos das subtarefas, no da tarefa.
    const files = (kind: string) => `(SELECT coalesce(group_concat(name, ' '), '') FROM files WHERE owner_kind = '${kind}' AND owner_id = x.id AND deleted_at IS NULL)`
    // ponytail: lê tudo e compara em JavaScript a cada busca; trocar por FTS5 do SQLite se passar de alguns milhares
    // de itens ou de dezenas de MB de texto (a busca ficar perceptível).
    const from = (table: string) => `FROM ${table} x JOIN spaces s ON s.id = x.space_id ORDER BY x.id DESC`
    const rows = [
      ...all(`SELECT 'task' AS kind, x.id, x.space_id, s.name AS space, x.title,
        x.description || char(10) || (SELECT coalesce(group_concat(value, ' '), '') FROM json_each(x.tags))
        || char(10) || (SELECT coalesce(group_concat(json_extract(value, '$.title'), char(10)), '') FROM json_each(x.subtasks))
        || char(10) || ${files('task')} AS body ${from('tasks')}`),
      ...all(`SELECT 'doc' AS kind, x.id, x.space_id, s.name AS space, x.title, x.content || char(10) || ${files('doc')} AS body ${from('docs')}`),
      ...all(`SELECT 'bookmark' AS kind, x.id, x.space_id, s.name AS space, x.title, x.url || char(10) || x.description AS body ${from('bookmarks')}`),
    ]
    const inTitle: Row[] = []
    const inText: Row[] = []
    for (const r of rows) {
      const title = plain(r.title as string)
      if (words.every((w) => title.includes(w))) inTitle.push(r)
      else {
        const text = `${title}\n${plain(r.body as string)}`
        if (words.every((w) => text.includes(w))) inText.push(r)
      }
    }
    // O corte é por rodízio entre os tipos, para 50 tarefas não deixarem de fora o doc e o bookmark que também casam.
    // A ordem mostrada não muda: título antes de texto e, em cada faixa, tarefas, docs e bookmarks.
    const kept = new Set([...takeTurns(inTitle), ...takeTurns(inText)].slice(0, MAX_HITS))
    return [...inTitle, ...inText]
      .filter((r) => kept.has(r))
      .map(({ body, ...hit }) => ({ ...hit, snippet: snippet(body as string, words) }) as SearchHit)
  }

  function agenda(): Agenda {
    const select = `
      SELECT t.*, s.name AS space, st.name AS status_name, st.color AS status_color,
        (SELECT id FROM statuses WHERE space_id = t.space_id AND done ORDER BY position, id LIMIT 1) AS done_status_id
      FROM tasks t JOIN spaces s ON s.id = t.space_id JOIN statuses st ON st.id = t.status_id`
    const item = ({ status_name, status_color, ...t }: Row) =>
      ({ ...showTask(t), status: { name: status_name, color: status_color }, blocked: Boolean(waits.get(t.id!)) }) as unknown as AgendaItem
    const open = all(`${select} WHERE st.done = 0 AND s.archived = 0 AND (t.due_date <= ? OR t.start_date <= ?)`, addDays(today, 7), today)
      .map(item)
      .sort((a, b) => (a.due_date ?? '9999-99').localeCompare(b.due_date ?? '9999-99') || b.priority - a.priority || a.title.localeCompare(b.title, 'pt-BR'))
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
    // Quem começa hoje nunca está atrasado (o início vem antes do prazo): ou vence hoje também, ou é de `starts`.
    const starts = open.filter((t) => t.start_date === today && t.due_date !== today)
    return {
      overdue: open.filter((t) => t.due_date && t.due_date < today),
      today: open.filter((t) => t.due_date === today),
      starts,
      ongoing: open.filter((t) => t.start_date && t.start_date < today && (!t.due_date || t.due_date > addDays(today, 7))),
      // Com as de `starts` também: um app aberto desde antes de elas existirem continua mostrando todas. A tela tira as repetidas.
      week: open.filter((t) => t.due_date && t.due_date > today && t.due_date <= addDays(today, 7)),
      done: all(`${select} WHERE t.done_at >= ? ORDER BY t.done_at DESC, t.id DESC LIMIT 50`, weekAgo).map(item),
      idle: all(`
        SELECT s.id, s.name, s.color, count(*) AS open
        FROM spaces s JOIN tasks t ON t.space_id = s.id JOIN statuses st ON st.id = t.status_id
        WHERE s.archived = 0 AND st.done = 0
        GROUP BY s.id HAVING count(t.start_date) + count(t.due_date) = 0
        ORDER BY s.position, s.id`) as Agenda['idle'],
    }
  }

  function spaceData(spaceId: number) {
    get('spaces', spaceId)
    return {
      statuses: all('SELECT * FROM statuses WHERE space_id = ? ORDER BY position, id', spaceId).map((r) => present('statuses', r)),
      // Os anexos são contados de uma vez para o espaço inteiro, não tarefa por tarefa.
      tasks: all(`
        SELECT t.*, COALESCE(f.n, 0) AS files FROM tasks t
        LEFT JOIN (SELECT owner_id, count(*) AS n FROM files WHERE owner_kind = 'task' AND deleted_at IS NULL GROUP BY owner_id) f
          ON f.owner_id = t.id
        WHERE t.space_id = ? ORDER BY t.position, t.id`, spaceId).map(showTask),
      docs: all('SELECT id, space_id, title, updated_at, rev, pinned FROM docs WHERE space_id = ? ORDER BY updated_at DESC, id DESC', spaceId)
        .map((r) => present('docs', r)),
      bookmarks: all('SELECT * FROM bookmarks WHERE space_id = ? ORDER BY id DESC', spaceId),
    }
  }

  function route(method: string, path: string, query: URLSearchParams, body: Body): unknown {
    const parts = path.split('/')
    const [table, rawId, action, extra, last] = parts
    const num = (s: string | undefined) => (s !== undefined && /^\d{1,15}$/.test(s) ? Number(s) : fail(404, 'Rota não encontrada.'))
    const is = (m: string, length: number) => method === m && parts.length === length

    if (table === 'search' && is('GET', 1)) return search(query.get('q') ?? '')
    if (table === 'agenda' && is('GET', 1)) return agenda()
    if (table === 'inbox') {
      if (is('GET', 1)) return all(`${INBOX} WHERE deleted_at IS NULL ORDER BY id DESC`)
      if (is('POST', 1)) return keep(body)
      if (is('POST', 2)) return keep(body, num(rawId))
      // Excluir tem volta, como nos anexos: só marca, e a limpeza de 30 dias apaga.
      const mark = (at: string | null) => {
        if (!db.prepare('UPDATE inbox SET deleted_at = ? WHERE id = ?').run(at, num(rawId)).changes) fail(404, 'Este item não existe mais.')
        return null
      }
      if (is('DELETE', 2)) return mark(new Date().toISOString())
      if (is('POST', 3) && action === 'restore') return mark(null)
      fail(404, 'Rota não encontrada.')
    }
    if (table === 'trash') {
      if (is('GET', 1)) return trashList()
      if (is('DELETE', 1)) {
        // Só até o item mais novo que a tela mostrou na pergunta: o que entrou na lixeira depois (por outro aparelho,
        // ou antes de um pedido guardado sem conexão ser reenviado) nunca foi visto, e fica.
        const until = query.get('until') ?? ''
        if (!/^\d{1,15}$/.test(until)) bad('Diga até qual item esvaziar a lixeira.')
        dropTrash(db, 'trash.id <= ?1', Number(until))
        return null
      }
      if (is('DELETE', 2)) {
        if (!dropTrash(db, 'trash.id = ?1', num(rawId))) fail(404, 'Este item não está mais na lixeira.')
        return null
      }
      if (is('POST', 3) && action === 'restore') return restore(num(rawId))
      fail(404, 'Rota não encontrada.')
    }
    if (table === 'files') {
      if (parts.length === 1) {
        const kind = query.get('kind') ?? ''
        const owner = query.get('id') ?? ''
        // O id pode ser negativo: é o provisório de uma tarefa que a tela ainda não terminou de criar, e não tem anexos.
        if (!Object.hasOwn(OWNERS, kind) || !/^-?\d{1,15}$/.test(owner)) bad('Diga de qual tarefa ou doc é o anexo.')
        if (method === 'GET') {
          return all(`SELECT ${FILE_COLS} FROM files WHERE owner_kind = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY id`, kind, Number(owner))
        }
        // app.ts lê o corpo bruto e entrega em body.data.
        if (method === 'POST') return attach(kind as keyof typeof OWNERS, Number(owner), query.get('name') ?? '', body.data)
        fail(405, 'Método não permitido.')
      }
      const fileId = num(rawId)
      // Os bytes: app.ts responde com sendFile em vez de JSON.
      if (is('GET', 2)) return one('SELECT id, created_at, name, type, data FROM files WHERE id = ? AND deleted_at IS NULL', fileId) ?? fail(404, NO_FILE)
      // Remover tem volta: só marca. Some de vez na limpeza de 30 dias, ou quando o dono sai da lixeira de vez.
      if (is('DELETE', 2)) {
        const gone = db.prepare('UPDATE files SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(new Date().toISOString(), fileId)
        return gone.changes ? null : fail(404, NO_FILE)
      }
      if (is('POST', 3) && action === 'restore') return unremove(fileId)
      fail(404, 'Rota não encontrada.')
    }
    if (table === 'docs' && action === 'versions') {
      const docId = num(rawId)
      if (is('GET', 3)) return get('docs', docId) && all(`SELECT ${VERSION_COLS} FROM doc_versions WHERE doc_id = ? ORDER BY id DESC`, docId)
      if (is('GET', 4)) return version(docId, num(extra))
      if (is('POST', 5) && last === 'restore') return restoreVersion(docId, num(extra))
      fail(404, 'Rota não encontrada.')
    }
    if (!isTable(table) || extra !== undefined) throw new HttpError(404, 'Rota não encontrada.')
    if (rawId === undefined) {
      if (method === 'GET' && table === 'spaces') return all('SELECT * FROM spaces ORDER BY position, id').map((r) => present('spaces', r))
      if (method === 'POST') return create(table, body)
      throw new HttpError(405, 'Método não permitido.')
    }
    if (!/^\d{1,15}$/.test(rawId)) throw new HttpError(404, 'Rota não encontrada.')
    const rowId = Number(rawId)
    if (action === 'move' && method === 'POST' && SCOPE[table]) return move(table, rowId, body)
    if (action === 'move-space' && method === 'POST' && table === 'tasks') return moveSpace(rowId, body)
    if (action === 'move-space' && method === 'POST' && table === 'docs') return moveDoc(rowId, body)
    if (action === 'pin' && method === 'POST' && table === 'docs') return pinDoc(rowId, body)
    if (action === 'order' && method === 'POST' && table === 'statuses') return order(rowId, body)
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

  /**
   * `path` já vem sem o prefixo /api/. `key` identifica a gravação: repetir com a mesma chave não grava de novo.
   * `deviceDate` é o cabeçalho X-Today como chegou (veja deviceToday).
   */
  return function handle(method: string, path: string, query: URLSearchParams, body: Body, key = '', deviceDate = '', madeOn = ''): unknown {
    today = deviceToday(deviceDate)
    made = isDate(madeOn) && madeOn <= today ? madeOn : today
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
