import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromDay, toDay } from '../src/dates.ts'
import {
  barBox, diffDates, dragPatch, headerSegments, isMilestone, MILESTONE, outside, taskSpan, timeRange, weekday,
} from '../src/gantt-math.ts'

const both = { start_date: '2026-12-10', due_date: '2026-12-12' }
const onlyDue = { start_date: null, due_date: '2026-12-31' }
const onlyStart = { start_date: '2026-12-31', due_date: null }
const span = (a: string, b: string) => ({ start: toDay(a), end: toDay(b) })

test('intervalo: com uma data só vale 1 dia; sem data não tem', () => {
  assert.deepEqual(taskSpan(both), span('2026-12-10', '2026-12-12'))
  assert.deepEqual(taskSpan(onlyDue), span('2026-12-31', '2026-12-31'))
  assert.deepEqual(taskSpan(onlyStart), span('2026-12-31', '2026-12-31'))
  assert.equal(taskSpan({ start_date: null, due_date: null }), null)
})

test('mover altera só as datas que existem', () => {
  assert.deepEqual(dragPatch(both, 'move', 25), { start_date: '2027-01-04', due_date: '2027-01-06' })
  assert.deepEqual(dragPatch(onlyDue, 'move', 1), { due_date: '2027-01-01' })
  assert.deepEqual(dragPatch(onlyStart, 'move', -1), { start_date: '2026-12-30' })
  assert.deepEqual(dragPatch(both, 'move', 0), {})
  assert.deepEqual(dragPatch({ start_date: null, due_date: null }, 'move', 3), {})
})

test('redimensionar muda uma ponta, com mínimo de 1 dia, e completa a data que falta', () => {
  assert.deepEqual(dragPatch(both, 'end', 2), { due_date: '2026-12-14' })
  assert.deepEqual(dragPatch(both, 'start', -2), { start_date: '2026-12-08' })
  assert.deepEqual(dragPatch(both, 'end', -9), { due_date: '2026-12-10' })
  assert.deepEqual(dragPatch(both, 'start', 9), { start_date: '2026-12-12' })
  assert.deepEqual(dragPatch(onlyDue, 'start', -3), { start_date: '2026-12-28' })
  assert.deepEqual(dragPatch(onlyDue, 'end', 1), { start_date: '2026-12-31', due_date: '2027-01-01' })
  assert.deepEqual(dragPatch(onlyStart, 'end', 1), { due_date: '2027-01-01' })
  // Encolher o que já tem 1 dia não muda nada, então não inventa início.
  assert.deepEqual(dragPatch(onlyDue, 'start', 3), {})
})

test('marco é a tarefa só com prazo, e arrastá-lo muda só o prazo', () => {
  assert.equal(isMilestone(onlyDue), true)
  assert.equal(isMilestone(onlyStart), false)
  assert.equal(isMilestone(both), false)
  assert.equal(isMilestone({ start_date: null, due_date: null }), false)
  assert.deepEqual(dragPatch(onlyDue, 'move', -2), { due_date: '2026-12-29' })
})

test('caixa: a barra é cortada na faixa e o marco fica no meio do dia, com a mesma largura em todo zoom', () => {
  const range = span('2026-12-01', '2026-12-31')
  assert.deepEqual(barBox(span('2026-12-10', '2026-12-12'), range, 40), { left: 9 * 40 + 1, width: 3 * 40 - 2 })
  // Começa antes e termina depois da faixa: ocupa a faixa inteira.
  assert.deepEqual(barBox(span('2026-11-01', '2027-02-01'), range, 16), { left: 1, width: 31 * 16 - 2 })
  // 1 dia no zoom Mês (5 px) ainda dá para pegar.
  assert.equal(barBox(span('2026-12-10', '2026-12-10'), range, 5).width, 6)
  for (const px of [40, 16, 5]) {
    const box = barBox(taskSpan(onlyDue)!, range, px, true)
    assert.equal(box.width, MILESTONE)
    assert.equal(box.left + box.width / 2, 30.5 * px)
  }
})

test('fora da área: o lado para onde a seta aponta; encostar na borda já é estar fora', () => {
  const area = { left: 260, right: 1000 }
  assert.equal(outside({ left: 100, right: 259 }, area), 'before')
  assert.equal(outside({ left: 100, right: 260 }, area), 'before')
  assert.equal(outside({ left: 100, right: 261 }, area), null)
  assert.equal(outside({ left: 300, right: 400 }, area), null)
  assert.equal(outside({ left: 999, right: 1200 }, area), null)
  assert.equal(outside({ left: 1000, right: 1200 }, area), 'after')
  // Em dias: a tarefa que termina na véspera da faixa desenhada ou começa no dia seguinte a ela.
  const days = (s: { start: number; end: number }) => ({ left: s.start, right: s.end + 1 })
  const range = days(span('2026-12-01', '2026-12-31'))
  assert.equal(outside(days(span('2026-11-20', '2026-11-30')), range), 'before')
  assert.equal(outside(days(span('2026-11-20', '2026-12-01')), range), null)
  assert.equal(outside(days(span('2027-01-01', '2027-01-01')), range), 'after')
})

test('arraste não sai dos anos de 4 dígitos', () => {
  assert.deepEqual(dragPatch({ start_date: '9999-12-29', due_date: '9999-12-30' }, 'move', 50), {
    start_date: '9999-12-30', due_date: '9999-12-31',
  })
  assert.deepEqual(dragPatch({ start_date: '0001-01-02', due_date: '0001-01-05' }, 'start', -50), { start_date: '0001-01-01' })
})

test('diffDates devolve só o que mudou, inclusive para null', () => {
  assert.deepEqual(diffDates(both, both), {})
  assert.deepEqual(diffDates(both, { ...both, due_date: null }), { due_date: null })
})

test('faixa inclui hoje e as tarefas, com uma tela de folga', () => {
  const now = toDay('2026-12-23')
  assert.deepEqual(timeRange([], now, 40, 1000), { start: now - 25, end: now + 25 })
  assert.deepEqual(timeRange([span('2027-02-01', '2027-02-10')], now, 40, 1000), {
    start: now - 25, end: toDay('2027-02-10') + 25,
  })
  assert.equal(timeRange([], now, 40, 1000, now - 100.5).start, now - 101 - 25)
})

test('faixa tem teto com datas absurdas', () => {
  const now = toDay('2026-12-23')
  for (const px of [40, 16, 5]) {
    const r = timeRange([span('0001-01-01', '9999-12-31')], now, px, 1000)
    assert.ok((r.end - r.start) * px <= 120_000)
    assert.ok(r.start < now && now < r.end)
  }
})

test('semana começa na segunda', () => {
  assert.equal(weekday(toDay('2026-12-21')), 0)
  assert.equal(weekday(toDay('2026-12-27')), 6)
  assert.equal(weekday(toDay('1969-12-29')), 0)
})

test('cabeçalho: segmentos cobrem a faixa inteira e viram no mês, no ano e na segunda', () => {
  const range = span('2026-12-30', '2027-03-02')
  for (const zoom of ['day', 'week', 'month'] as const) {
    for (const level of Object.values(headerSegments(range, zoom))) {
      assert.equal(level[0]!.day, range.start)
      assert.equal(level.reduce((sum, s) => sum + s.days, 0), range.end - range.start + 1)
    }
  }
  const brief = (list: { day: number; label: string }[]) => list.map((s) => `${fromDay(s.day)} ${s.label}`)
  assert.deepEqual(brief(headerSegments(range, 'month').major), ['2026-12-30 2026', '2027-01-01 2027'])
  assert.deepEqual(brief(headerSegments(range, 'month').minor), [
    '2026-12-30 Dezembro', '2027-01-01 Janeiro', '2027-02-01 Fevereiro', '2027-03-01 Março',
  ])
  assert.deepEqual(brief(headerSegments(range, 'day').major)[1], '2027-01-01 Janeiro 2027')
  assert.deepEqual(brief(headerSegments(range, 'day').minor).slice(0, 3), ['2026-12-30 30', '2026-12-31 31', '2027-01-01 1'])
  assert.deepEqual(brief(headerSegments(range, 'week').minor).slice(0, 2), ['2026-12-30 28 – 3', '2027-01-04 4 – 10'])
  // Ano bissexto.
  assert.equal(headerSegments(span('2028-01-01', '2029-01-01'), 'month').major[0]!.days, 366)
  assert.equal(headerSegments(span('2028-02-01', '2028-03-01'), 'month').minor[0]!.days, 29)
})
