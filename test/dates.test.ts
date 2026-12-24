import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Status, Task } from '../shared/types.ts'
import { formatDue, isOverdue, today } from '../src/dates.ts'

// São Paulo fica 3 horas atrás de UTC: das 21h à meia-noite o dia do aparelho e o dia em UTC são diferentes.
process.env.TZ = 'America/Sao_Paulo'
const NOITE = Date.UTC(2026, 11, 25, 1, 30) // 24/12 às 22h30 no aparelho; em UTC já é dia 25
const MADRUGADA = Date.UTC(2026, 11, 25, 3, 30) // 25/12 às 0h30 no aparelho

const agora = (t: TestContext, instante: number) => {
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ['Date'], now: instante })
}

test('today() é o dia do aparelho, não o de UTC', (t) => {
  agora(t, NOITE)
  assert.equal(new Date().getHours(), 22, 'o fuso do teste não valeu')
  assert.equal(today(), '2026-12-24')
  agora(t, MADRUGADA)
  assert.equal(today(), '2026-12-25')
})

test('formatDue: Hoje, Amanhã e Ontem contam a partir do dia do aparelho', (t) => {
  agora(t, NOITE)
  assert.deepEqual(['2026-12-23', '2026-12-24', '2026-12-25'].map(formatDue), ['Ontem', 'Hoje', 'Amanhã'])
  agora(t, MADRUGADA)
  assert.deepEqual(['2026-12-24', '2026-12-25', '2026-12-26'].map(formatDue), ['Ontem', 'Hoje', 'Amanhã'])
})

test('isOverdue: atrasa só depois de o dia acabar no aparelho, e nunca em coluna concluída', (t) => {
  const prazo = (due_date: string | null) => ({ due_date }) as Task
  const aberta = { done: false } as Status
  const concluida = { done: true } as Status
  agora(t, NOITE)
  assert.equal(isOverdue(prazo('2026-12-23'), aberta), true)
  assert.equal(isOverdue(prazo('2026-12-24'), aberta), false, 'vence hoje: em UTC já seria ontem')
  assert.equal(isOverdue(prazo(null), aberta), false)
  assert.equal(isOverdue(prazo('2026-12-23'), concluida), false)
  agora(t, MADRUGADA)
  assert.equal(isOverdue(prazo('2026-12-24'), aberta), true)
  assert.equal(isOverdue(prazo('2026-12-24'), concluida), false)
})
