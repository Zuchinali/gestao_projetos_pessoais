import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi, deviceToday } from '../server/api.ts'
import { MIGRATIONS, openDb } from '../server/db.ts'
import { addDays, formatRepeat, nextDate, parseRepeat, repeatLabel } from '../shared/repeat.ts'
import type { Status, Task } from '../shared/types.ts'
import { pushed } from '../src/blockers.ts'
import { dayTitle, duePatch, dueShortcuts, nextMonday, today } from '../src/dates.ts'
import { pastedItems } from '../src/md-edit.ts'

const HOJE = deviceToday('')
const dia = (n: number) => addDays(HOJE, n)

function banco() {
  const db = openDb(':memory:')
  const api = createApi(db)
  const call = (method: string, path: string, body: Record<string, unknown> = {}): any => {
    const [p, q] = path.split('?')
    return api(method, p!, new URLSearchParams(q), body, '', '')
  }
  function espaco(name = 'Casa') {
    const { id } = call('POST', 'spaces', { name, color: '#2f6fde' })
    const colunas: number[] = call('GET', `spaces/${id}`).statuses.map((s: any) => s.id)
    const nova = (title: string, extra: Record<string, unknown> = {}) => call('POST', 'tasks', { space_id: id, status_id: colunas[0], title, ...extra })
    return { id: id as number, colunas, nova }
  }
  return { db, call, espaco }
}

// ---- repetição

test('repetição: lê e escreve cada formato, e recusa o resto', () => {
  for (const r of ['day', 'workday', 'week:2', 'month:3@done', 'year@done', 'day:99']) assert.equal(formatRepeat(parseRepeat(r)!), r)
  for (const r of ['', 'week:1', 'week:0', 'week:100', 'workday:2', 'workday@done', 'hour', 'week:2@', 'week:02', 'xweek']) assert.equal(parseRepeat(r), null, r)
  assert.equal(repeatLabel('month:3'), 'a cada 3 meses')
  assert.equal(repeatLabel('week@done'), 'toda semana após concluir')
  assert.equal(repeatLabel('workday'), 'dias úteis')
  assert.equal(repeatLabel(''), '')
})

test('repetição: a cada N, dias úteis e a partir da conclusão', () => {
  assert.equal(nextDate('2026-01-05', 'week:2', '2026-01-05'), '2026-01-19')
  assert.equal(nextDate('2026-01-05', 'week:2', '2026-01-20'), '2026-02-02', 'pula as que já passaram, sem sair da série')
  assert.equal(nextDate('2026-01-31', 'month:3', '2026-01-31'), '2026-04-30')
  assert.equal(nextDate('2024-02-29', 'year:2', '2024-03-01'), '2026-02-28')
  assert.equal(nextDate('2026-01-02', 'workday', '2026-01-02'), '2026-01-05', 'de sexta para segunda')
  assert.equal(nextDate('2026-01-05', 'workday', '2026-01-10'), '2026-01-12', 'concluída no sábado')
  assert.equal(nextDate('2026-01-05', 'day:10@done', '2026-01-08'), '2026-01-18')
  assert.equal(nextDate('2026-01-20', 'week@done', '2026-01-08'), '2026-01-15', 'concluída antes do prazo: conta do dia em que foi')
})

test('servidor: aceita as regras novas, cria a próxima por elas e recusa as inválidas', () => {
  const { db, call, espaco } = banco()
  const casa = espaco()
  const t = casa.nova('filtro', { due_date: dia(-3), repeat: 'day:10@done' })
  assert.equal(call('POST', `tasks/${t.id}/move`, { status_id: casa.colunas[2] }).next[0].due_date, dia(10))
  assert.throws(() => casa.nova('x', { due_date: HOJE, repeat: 'week:1' }), { status: 400 })

  // Concluída sem conexão há 3 dias e enviada hoje: conta do dia em que foi concluída.
  const u = casa.nova('offline', { due_date: dia(-3), repeat: 'week@done' })
  const { next } = createApi(db)('POST', `tasks/${u.id}/move`, new URLSearchParams(), { status_id: casa.colunas[2] }, '', HOJE, dia(-3)) as any
  assert.equal(next[0].due_date, dia(4))
})

// ---- agenda e espaços

test('agenda: começa hoje, bloqueada, e espaço arquivado fora das listas de abertas', () => {
  const { call, espaco } = banco()
  const casa = espaco()
  const antes = casa.nova('antes')
  casa.nova('começa e vence hoje', { start_date: HOJE, due_date: HOJE })
  casa.nova('começa hoje', { start_date: HOJE, due_date: dia(3), blocked_by: [antes.id] })
  casa.nova('começa hoje, sem prazo', { start_date: HOJE })
  casa.nova('começa hoje, prazo longe', { start_date: HOJE, due_date: dia(60) })
  const nomes = (l: any[]) => l.map((t) => t.title)
  let a = call('GET', 'agenda')
  assert.deepEqual(nomes(a.today), ['começa e vence hoje'])
  assert.deepEqual(nomes(a.starts), ['começa hoje', 'começa hoje, prazo longe', 'começa hoje, sem prazo'])
  assert.deepEqual(a.starts.map((t: any) => t.blocked), [true, false, false])
  assert.deepEqual(nomes(a.week), ['começa hoje'], 'também na semana, para o app antigo; a tela nova tira a repetida')
  call('POST', `tasks/${antes.id}/move`, { status_id: casa.colunas[2] })
  assert.equal(call('GET', 'agenda').starts[0].blocked, false)

  assert.equal(call('PATCH', `spaces/${casa.id}`, { archived: true }).archived, true)
  assert.equal(call('GET', 'spaces')[0].archived, true)
  a = call('GET', 'agenda')
  assert.deepEqual([a.today, a.starts], [[], []])
  assert.equal(a.done.length, 1)
})

test('a atualização do banco não arquiva nem fixa nada', () => {
  const db = openDb(':memory:', MIGRATIONS.slice(0, 6) as any)
  assert.ok(!db.prepare('SELECT * FROM pragma_table_info(\'spaces\')').all().some((c: any) => c.name === 'archived'))
  const { call, espaco } = banco()
  espaco()
  assert.equal(call('GET', 'spaces')[0].archived, false)
})

// ---- quadro

test('concluir diz quem ficou livre: só quem não espera mais ninguém e ainda não foi concluída', () => {
  const { call, espaco } = banco()
  const casa = espaco()
  const [a, b] = [casa.nova('a'), casa.nova('b')]
  casa.nova('só de a', { blocked_by: [a.id] })
  casa.nova('das duas', { blocked_by: [a.id, b.id] })
  casa.nova('já feita', { blocked_by: [a.id], status_id: casa.colunas[2] })
  const feito = (id: number) => call('POST', `tasks/${id}/move`, { status_id: casa.colunas[2] }).freed
  assert.deepEqual(feito(a.id), ['só de a'])
  assert.equal(call('POST', `tasks/${a.id}/move`, { status_id: casa.colunas[2] }).freed, undefined, 'já estava concluída')
  assert.deepEqual(call('PATCH', `tasks/${b.id}`, { status_id: casa.colunas[2] }).freed, ['das duas'])
})

test('ordenar a coluna: na ordem pedida, quem não foi citado depois, quem é de fora ignorado', () => {
  const { call, espaco } = banco()
  const casa = espaco()
  const [a, b, c] = [casa.nova('a'), casa.nova('b'), casa.nova('c')]
  const fora = casa.nova('fora', { status_id: casa.colunas[1] })
  call('POST', `statuses/${casa.colunas[0]}/order`, { ids: [c.id, fora.id, a.id] })
  const ordem = () => call('GET', `spaces/${casa.id}`).tasks.filter((t: any) => t.status_id === casa.colunas[0]).map((t: any) => t.title)
  assert.deepEqual(ordem(), ['c', 'a', 'b'])
  assert.throws(() => call('POST', `statuses/${casa.colunas[0]}/order`, {}), { status: 400 })
  assert.throws(() => call('POST', 'statuses/999/order', { ids: [] }), { status: 404 })
  void b
})

test('empurrar junto: em cadeia, só o necessário, mantendo a duração, e sem mexer em concluída', () => {
  const statuses = [{ id: 1, done: false }, { id: 2, done: true }] as Status[]
  const t = (id: number, start_date: string | null, due_date: string | null, blocked_by: number[] = [], status_id = 1) =>
    ({ id, start_date, due_date, blocked_by, status_id }) as Task
  const tasks = [
    t(4, null, '2026-01-12', [3]), t(1, '2026-01-01', '2026-01-10'), t(2, '2026-01-05', '2026-01-08', [1]), t(3, '2026-01-09', '2026-01-11', [2]),
    t(5, '2026-01-20', '2026-01-21', [1]), t(6, '2026-01-02', '2026-01-03', [1], 2), t(7, null, null, [1]), t(8, '2026-01-02', null, [1]),
  ]
  assert.deepEqual(pushed(tasks, statuses, 1), [
    { id: 2, start_date: '2026-01-10', due_date: '2026-01-13' },
    { id: 8, start_date: '2026-01-10', due_date: null },
    { id: 3, start_date: '2026-01-13', due_date: '2026-01-15' },
    { id: 4, start_date: null, due_date: '2026-01-15' },
  ])
  assert.deepEqual(pushed(tasks, statuses, 5), [])
})

// ---- docs e busca

test('docs: fixar não gasta versão, e mudar de espaço leva anexos e histórico', () => {
  const { db, call, espaco } = banco()
  const [casa, obra] = [espaco('Casa'), espaco('Obra')]
  const doc = call('POST', 'docs', { space_id: casa.id, title: 'Ata', content: 'um' })
  assert.equal(doc.pinned, false)
  const fixo = call('POST', `docs/${doc.id}/pin`, { pinned: true })
  assert.deepEqual([fixo.pinned, fixo.rev], [true, doc.rev])
  assert.equal(call('GET', `spaces/${casa.id}`).docs[0].pinned, true)
  db.prepare("INSERT INTO files (owner_kind, owner_id, name, type, size, data, created_at) VALUES ('doc', ?, 'planta.png', 'image/png', 1, x'00', ?)").run(doc.id, new Date().toISOString())
  assert.equal(call('POST', `docs/${doc.id}/move-space`, { space_id: obra.id }).space_id, obra.id)
  assert.equal(call('GET', `spaces/${casa.id}`).docs.length, 0)
  assert.equal(call('GET', `docs/${doc.id}`).content, 'um')
  assert.equal(call('GET', `files?kind=doc&id=${doc.id}`).length, 1)
  assert.throws(() => call('POST', `docs/${doc.id}/move-space`, { space_id: 999 }), { status: 404 })

  const achados = (q: string) => call('GET', `search?q=${q}`).map((h: any) => h.title)
  assert.deepEqual(achados('planta'), ['Ata'], 'o nome do anexo')
  casa.nova('Reforma', { subtasks: [{ id: 'a', title: 'Medir o corredor', done: false }] })
  assert.deepEqual(achados('corredor'), ['Reforma'], 'o título da subtarefa')
})

// ---- datas e texto da tela

test('atalhos de prazo: "+1 semana" conta do prazo, ou de hoje se já passou', () => {
  const datas = (due: string | null) => dueShortcuts(due).map((s) => s.date)
  assert.deepEqual(datas(null), [today(), addDays(today(), 1), addDays(today(), 7)])
  assert.equal(datas(addDays(today(), -9))[2], addDays(today(), 7))
  assert.equal(datas(addDays(today(), 3))[2], addDays(today(), 10))
  assert.equal(new Date(`${nextMonday()}T00:00:00Z`).getUTCDay(), 1)
  assert.ok(nextMonday() > today() && nextMonday() <= addDays(today(), 7))
  assert.deepEqual(duePatch({ start_date: '2026-01-10' }, '2026-01-05'), { start_date: '2026-01-05', due_date: '2026-01-05' })
  assert.deepEqual(duePatch({ start_date: '2026-01-10' }, '2026-01-12'), { due_date: '2026-01-12' })
  assert.deepEqual(duePatch({ start_date: '2026-01-10' }, null), { due_date: null })
  assert.equal(dayTitle(addDays(today(), 1)), 'Amanhã')
  assert.equal(dayTitle('2026-01-01'), 'Quinta, 1')
})

test('lista colada vira subtarefas: sem marcador, com a caixa marcada valendo', () => {
  assert.deepEqual(pastedItems('- leite\r\n* [x] pão\n\n1. ovos\n2) [ ] sal\n  • café\n-5 graus\n[X] pronto'), [
    { title: 'leite', done: false }, { title: 'pão', done: true }, { title: 'ovos', done: false }, { title: 'sal', done: false },
    { title: 'café', done: false }, { title: '-5 graus', done: false }, { title: 'pronto', done: true },
  ])
})
