import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Status, Task } from '../shared/types.ts'
import { addDays, today } from '../src/dates.ts'
import { filterTasks, isFiltering, NO_FILTER, plain, toggle } from '../src/filter.ts'

const statuses: Status[] = [
  { id: 1, space_id: 1, name: 'A fazer', color: '#64748b', done: false, position: 0 },
  { id: 2, space_id: 1, name: 'Feito', color: '#2c7d4f', done: true, position: 1 },
]
let nextId = 0
const tarefa = (patch: Partial<Task>): Task => ({
  id: ++nextId, space_id: 1, status_id: 1, title: 'Tarefa', description: '', priority: 0, start_date: null, due_date: null,
  tags: [], subtasks: [], position: nextId, created_at: '2026-12-24T12:00:00.000Z', done_at: null, repeat: '', blocked_by: [], files: 0, ...patch,
})
const ontem = addDays(today(), -1)
const tasks = [
  tarefa({ title: 'Revisão do orçamento', tags: ['casa'], priority: 4, due_date: ontem }),
  tarefa({ title: 'Comprar tinta', tags: ['casa', 'compras'], priority: 2, due_date: addDays(today(), 3) }),
  tarefa({ title: 'Orcamento da obra', tags: ['obra'], priority: 4 }),
  tarefa({ title: 'Pagar pedreiro', status_id: 2, due_date: ontem }),
]
const titulos = (f: Partial<typeof NO_FILTER>) => filterTasks(tasks, statuses, { ...NO_FILTER, ...f }).map((t) => t.title)

test('plain tira acentos e maiúsculas', () => {
  assert.equal(plain('Revisão do ORÇAMENTO'), 'revisao do orcamento')
})

test('sem filtro devolve a própria lista', () => {
  assert.equal(filterTasks(tasks, statuses, NO_FILTER), tasks)
  assert.equal(filterTasks(tasks, statuses, { ...NO_FILTER, text: '   ' }), tasks)
  assert.equal(isFiltering(NO_FILTER), false)
  assert.equal(isFiltering({ ...NO_FILTER, overdue: true }), true)
})

test('texto procura no título, sem acento nem caixa, e todas as palavras precisam aparecer', () => {
  assert.deepEqual(titulos({ text: 'orcamento' }), ['Revisão do orçamento', 'Orcamento da obra'])
  assert.deepEqual(titulos({ text: 'ORÇAMENTO obra' }), ['Orcamento da obra'])
  assert.deepEqual(titulos({ text: 'casa' }), [], 'etiqueta não entra na busca por texto')
})

test('etiquetas e prioridades: basta uma de cada grupo', () => {
  assert.deepEqual(titulos({ tags: ['compras', 'obra'] }), ['Comprar tinta', 'Orcamento da obra'])
  assert.deepEqual(titulos({ priorities: [4] }), ['Revisão do orçamento', 'Orcamento da obra'])
  assert.deepEqual(titulos({ priorities: [0, 2] }), ['Comprar tinta', 'Pagar pedreiro'])
})

test('atrasadas: prazo vencido fora de coluna concluída', () => {
  assert.deepEqual(titulos({ overdue: true }), ['Revisão do orçamento'])
})

test('os grupos se somam', () => {
  assert.deepEqual(titulos({ text: 'orcamento', tags: ['casa'], priorities: [4], overdue: true }), ['Revisão do orçamento'])
  assert.deepEqual(titulos({ tags: ['obra'], overdue: true }), [])
})

test('toggle põe e tira', () => {
  assert.deepEqual(toggle(['a'], 'b'), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a'), ['b'])
})
