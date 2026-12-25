import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Status, Task } from '../shared/types.ts'
import { addDays, today } from '../src/dates.ts'
import { filterTasks, inherit, isFiltering, NO_FILTER, plain, toggle } from '../src/filter.ts'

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

test('texto procura no título, na descrição, nas etiquetas e nas subtarefas, sem acento nem caixa, e todas as palavras precisam aparecer', () => {
  assert.deepEqual(titulos({ text: 'orcamento' }), ['Revisão do orçamento', 'Orcamento da obra'])
  assert.deepEqual(titulos({ text: 'ORÇAMENTO obra' }), ['Orcamento da obra'])
  assert.deepEqual(titulos({ text: 'casa' }), ['Revisão do orçamento', 'Comprar tinta'])
  const lista = [tarefa({ title: 'A', description: 'Ligar para o João' }), tarefa({ title: 'B', subtasks: [{ id: 'a', title: 'Medir a sala', done: false }] })]
  const achadas = (text: string) => filterTasks(lista, statuses, { ...NO_FILTER, text }).map((t) => t.title)
  assert.deepEqual(achadas('joao'), ['A'])
  assert.deepEqual(achadas('b medir'), ['B'], 'cada palavra pode estar num lugar')
})

test('etiquetas e prioridades: basta uma de cada grupo', () => {
  assert.deepEqual(titulos({ tags: ['compras', 'obra'] }), ['Comprar tinta', 'Orcamento da obra'])
  assert.deepEqual(titulos({ priorities: [4] }), ['Revisão do orçamento', 'Orcamento da obra'])
  assert.deepEqual(titulos({ priorities: [0, 2] }), ['Comprar tinta', 'Pagar pedreiro'])
})

test('atrasadas: prazo vencido fora de coluna concluída', () => {
  assert.deepEqual(titulos({ overdue: true }), ['Revisão do orçamento'])
})

test('sem prazo, e livres: não concluídas que ninguém aberto bloqueia', () => {
  assert.deepEqual(titulos({ noDue: true }), ['Orcamento da obra'])
  const aberta = tarefa({ title: 'aberta' })
  const feita = tarefa({ title: 'feita', status_id: 2 })
  const lista = [aberta, feita, tarefa({ title: 'espera', blocked_by: [feita.id, aberta.id] }), tarefa({ title: 'pode', blocked_by: [feita.id] })]
  assert.deepEqual(filterTasks(lista, statuses, { ...NO_FILTER, free: true }).map((t) => t.title), ['aberta', 'pode'])
})

test('a tarefa nova herda a etiqueta e a prioridade só quando há uma de cada', () => {
  assert.deepEqual(inherit({ ...NO_FILTER, tags: ['casa'], priorities: [4], overdue: true }), { tags: ['casa'], priority: 4 })
  assert.deepEqual(inherit({ ...NO_FILTER, tags: ['casa', 'obra'], priorities: [0] }), { priority: 0 })
  assert.deepEqual(inherit(NO_FILTER), {})
})

test('os grupos se somam', () => {
  assert.deepEqual(titulos({ text: 'orcamento', tags: ['casa'], priorities: [4], overdue: true }), ['Revisão do orçamento'])
  assert.deepEqual(titulos({ tags: ['obra'], overdue: true }), [])
})

test('toggle põe e tira', () => {
  assert.deepEqual(toggle(['a'], 'b'), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a'), ['b'])
})
