import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Task } from '../shared/types.ts'
import { candidates, dependents, startsBefore } from '../src/blockers.ts'

const tarefa = (id: number, patch: Partial<Task> = {}): Task => ({
  id, space_id: 1, status_id: 1, title: `Tarefa ${id}`, description: '', priority: 0, start_date: null, due_date: null,
  tags: [], subtasks: [], position: id, created_at: '2026-12-24T12:00:00.000Z', done_at: null, repeat: '', blocked_by: [], files: 0, ...patch,
})
const ids = (list: Task[]) => list.map((t) => t.id)

test('dependents: a própria tarefa e quem depende dela, direto ou por outras', () => {
  // 2 espera 1, 3 espera 2, 4 espera 3 e 1; 5 não tem nada com isso.
  const tasks = [tarefa(1), tarefa(2, { blocked_by: [1] }), tarefa(3, { blocked_by: [2] }), tarefa(4, { blocked_by: [3, 1] }), tarefa(5)]
  assert.deepEqual([...dependents(tasks, 1)].sort(), [1, 2, 3, 4])
  assert.deepEqual([...dependents(tasks, 3)].sort(), [3, 4])
  assert.deepEqual([...dependents(tasks, 5)], [5])
})

test('dependents: um círculo que já exista nos dados não prende a conta', () => {
  const tasks = [tarefa(1, { blocked_by: [2] }), tarefa(2, { blocked_by: [1] })]
  assert.deepEqual([...dependents(tasks, 1)].sort(), [1, 2])
})

test('candidates: filtra pelo título sem acento nem caixa, com todas as palavras, na ordem do espaço', () => {
  const tasks = [tarefa(1), tarefa(2, { title: 'Revisão do orçamento' }), tarefa(3, { title: 'Orcamento da obra' }), tarefa(4, { title: 'Comprar tinta' })]
  assert.deepEqual(ids(candidates(tasks, tasks[0]!, 'ORÇAMENTO')), [2, 3])
  assert.deepEqual(ids(candidates(tasks, tasks[0]!, '  orcamento  revis ')), [2])
  assert.deepEqual(ids(candidates(tasks, tasks[0]!, 'nada disso')), [])
})

test('candidates: texto vazio não oferece nada', () => {
  const tasks = [tarefa(1), tarefa(2)]
  assert.deepEqual(candidates(tasks, tasks[0]!, ''), [])
  assert.deepEqual(candidates(tasks, tasks[0]!, '   '), [])
})

test('candidates: fora a própria, as que já bloqueiam, as que fechariam círculo e as não gravadas', () => {
  const tasks = [
    tarefa(1, { blocked_by: [2] }), tarefa(2), tarefa(3, { blocked_by: [1] }), tarefa(4, { blocked_by: [3] }), tarefa(5), tarefa(-1),
  ]
  // 1 já é bloqueada por 2; 3 e 4 dependem de 1; -1 ainda não foi gravada. Sobra a 5.
  assert.deepEqual(ids(candidates(tasks, tasks[0]!, 'tarefa')), [5])
  // Para a 5, que não tem ligação nenhuma, todas as gravadas servem.
  assert.deepEqual(ids(candidates(tasks, tasks[4]!, 'tarefa')), [1, 2, 3, 4])
})

test('startsBefore: compara o início (ou o prazo, sem início) com o prazo da bloqueadora', () => {
  const bloqueadora = tarefa(1, { due_date: '2026-12-20' })
  assert.equal(startsBefore(tarefa(2, { start_date: '2026-12-19', due_date: '2026-12-30' }), bloqueadora), true)
  assert.equal(startsBefore(tarefa(2, { start_date: '2026-12-21', due_date: '2026-12-30' }), bloqueadora), false)
  // Sem início, vale o prazo.
  assert.equal(startsBefore(tarefa(2, { due_date: '2026-12-19' }), bloqueadora), true)
  assert.equal(startsBefore(tarefa(2, { due_date: '2026-12-25' }), bloqueadora), false)
  // Começar no dia em que a outra termina não é conflito.
  assert.equal(startsBefore(tarefa(2, { start_date: '2026-12-20' }), bloqueadora), false)
})

test('startsBefore: sem data de um dos lados não há conflito', () => {
  assert.equal(startsBefore(tarefa(2), tarefa(1, { due_date: '2026-12-20' })), false)
  assert.equal(startsBefore(tarefa(2, { start_date: '2026-12-01' }), tarefa(1)), false)
  // O início da bloqueadora não entra na conta: só o prazo dela.
  assert.equal(startsBefore(tarefa(2, { start_date: '2026-12-01' }), tarefa(1, { start_date: '2026-12-10' })), false)
})
