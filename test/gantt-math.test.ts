import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromDay, toDay } from '../src/dates.ts'
import {
  barBox, diffDates, dragPatch, headerSegments, isMilestone, linkRoutes, LINK_IN, LINK_OUT, MILESTONE, outside, taskSpan, timeRange,
  weekday, type Bar,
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

// Linhas de dependência. Zoom Semana (16 px por dia): a barra do dia a ao dia b ocupa de 16a + 1 a 16(b + 1) - 1.
// `cost`: o peso de cruzar o desenho (a barra esconde a linha; o losango, não).
const bar = (row: number, a: number, b: number) => ({ row, cost: 1, box: { left: a * 16 + 1, width: (b - a + 1) * 16 - 2 } })
const marco = (row: number, dia: number) => ({ row, cost: 3, box: { left: (dia + 0.5) * 16 - MILESTONE / 2, width: MILESTONE } })
const fim = (b: Bar) => b.box.left + b.box.width + LINK_OUT
const antes = (b: Bar) => b.box.left - 1 - LINK_IN

test('dependência com espaço entre as barras: um cotovelo só, descendo logo depois do fim da bloqueadora', () => {
  const [a, b] = [bar(0, 1, 3), bar(1, 6, 8)]
  assert.deepEqual(linkRoutes([{ from: a, to: b }], [a, b]), [{ out: fim(a), x: fim(a) }])
  // Antes do título ao lado da barra, que começa 12 px depois dela (.gantt-aside em Gantt.css).
  assert.ok(LINK_OUT + 0.5 < 12)
})

test('dependência sem espaço (a bloqueada começa antes de a bloqueadora terminar): desce antes do início da bloqueada', () => {
  const [a, b] = [bar(0, 2, 9), bar(1, 4, 5)]
  assert.deepEqual(linkRoutes([{ from: a, to: b }], [a, b]), [{ out: fim(a), x: antes(b) }])
})

test('duas linhas diferentes não descem pela mesma coluna; as que saem da mesma bloqueadora dividem o tronco', () => {
  // C e D começam no mesmo dia, cada uma bloqueada por uma tarefa: a coluna antes delas seria a mesma.
  const [a, b, c, d] = [bar(0, 2, 9), bar(1, 6, 8), bar(2, 4, 5), bar(3, 4, 6)]
  const bars = [a, b, c, d]
  const [ac, bd] = linkRoutes([{ from: a, to: c }, { from: b, to: d }], bars)
  assert.equal(ac!.x, antes(c))
  assert.ok(Math.abs(bd!.x - ac!.x) >= 4, 'a segunda linha fica a pelo menos 4 px da primeira')
  assert.ok(bd!.x < antes(d), 'deslocada para antes da bloqueada, e não para cima da barra dela')
  // A mesma entrada dá sempre a mesma saída.
  assert.deepEqual(linkRoutes([{ from: a, to: c }, { from: b, to: d }], bars), [ac, bd])
  // Mesma bloqueadora para as duas: um tronco só.
  const [x, y] = linkRoutes([{ from: a, to: c }, { from: a, to: d }], bars)
  assert.equal(x!.x, y!.x)
  // Trechos que não se encontram na vertical podem usar a mesma coluna: A para B (linhas 0 e 1) e C para D (2 e 3).
  const [p, q, r, s] = [bar(0, 2, 9), bar(1, 4, 5), bar(2, 2, 9), bar(3, 4, 5)]
  const [pq, rs] = linkRoutes([{ from: p, to: q }, { from: r, to: s }], [p, q, r, s])
  assert.equal(pq!.x, rs!.x)
})

/**
 * Algum trecho vertical de uma linha fica em cima (a menos de 4 px) do de outra bloqueadora? Conta a descida e, quando a
 * linha desvia, o toco de saída: da barra da bloqueadora até a borda da linha dela, na coluna `out` (Links, em Gantt.tsx).
 */
function sobrepostas(links: { from: Bar; to: Bar }[]): boolean {
  const trechos = linkRoutes(links, links.flatMap((l) => [{ ...l.from, cost: 1 }, { ...l.to, cost: 1 }])).flatMap(({ out, x }, i) => {
    const { from, to } = links[i]!
    const borda = from.row + Math.sign(to.row - from.row) * 0.5
    const trecho = (x: number, a: number, b: number) => ({ x, from, top: Math.min(a, b), bottom: Math.max(a, b) })
    return x === out ? [trecho(x, from.row, to.row)] : [trecho(out, from.row, borda), trecho(x, borda, to.row)]
  })
  return trechos.some((p) => trechos.some((q) => p.from !== q.from && Math.abs(p.x - q.x) < 4 && p.top < q.bottom && q.top < p.bottom))
}

test('duas bloqueadoras que terminam no mesmo dia: a de cima desvia da saída da de baixo, e nenhum trecho vertical de uma fica em cima do da outra', () => {
  const [a, b, c, d] = [bar(0, 1, 3), bar(1, 2, 3), bar(2, 8, 9), bar(3, 8, 9)]
  const links = [{ from: a, to: c }, { from: b, to: d }]
  const [ac, bd] = linkRoutes(links, [a, b, c, d])
  // Se a de cima descesse logo depois da barra, a de baixo teria de desviar, e o toco de saída dela (que não muda de
  // coluna) ficaria em cima da descida da outra: leria-se que a de cima bloqueia as duas.
  assert.equal(ac!.out, fim(a))
  assert.equal(ac!.x, antes(c))
  assert.deepEqual(bd, { out: fim(b), x: fim(b) })
  assert.equal(sobrepostas(links), false)
  // Em qualquer ordem, com as bloqueadas trocadas e com as bloqueadoras em linhas não vizinhas.
  assert.equal(sobrepostas([...links].reverse()), false)
  assert.equal(sobrepostas([{ from: a, to: d }, { from: b, to: c }]), false)
  const [e, f, g, h] = [bar(0, 1, 3), bar(2, 1, 3), bar(3, 6, 8), bar(4, 6, 8)]
  assert.equal(sobrepostas([{ from: e, to: g }, { from: f, to: h }]), false)
  // Dois títulos no caminho, cobrindo toda coluna de desvio: cruzar os dois pesa menos que descer por cima da saída da
  // outra bloqueadora.
  const titulo = (row: number) => ({ row, cost: 2, box: { left: 72, width: 60 } })
  const [i, j, k, l] = [bar(0, 1, 3), bar(3, 1, 3), bar(4, 8, 9), bar(5, 8, 9)]
  const [ik, jl] = linkRoutes([{ from: i, to: k }, { from: j, to: l }], [i, titulo(1), titulo(2), j, k, l])
  assert.equal(ik!.x, antes(k))
  assert.deepEqual(jl, { out: fim(j), x: fim(j) })
})

test('a linha desvia de marco e de barra de outra tarefa quando há coluna livre; sem coluna livre, fica com a que cruza menos', () => {
  // O marco do dia 3 fica bem na coluna de antes da bloqueada (que começa no dia 4).
  const [a, m, b] = [bar(0, 2, 9), marco(1, 3), bar(2, 4, 5)]
  const [desvio] = linkRoutes([{ from: a, to: b }], [a, m, b])
  assert.ok(desvio!.x <= m.box.left - 3, 'passa à esquerda do losango, com folga')
  assert.ok(desvio!.x > antes(b) - 8 * 4, 'sem ir longe')
  // Uma barra larga no caminho não tem como ser contornada: fica a coluna de sempre (o desenho passa por baixo dela).
  const larga = bar(1, 0, 9)
  assert.deepEqual(linkRoutes([{ from: a, to: b }], [a, larga, b]), [{ out: fim(a), x: antes(b) }])
  // Sem coluna limpa, passar por baixo de uma barra pesa menos que riscar um losango: entre a barra dos dias 0 a 2 e o
  // marco do dia 3, vai pela barra.
  const [curta, m3] = [bar(1, 0, 2), marco(2, 3)]
  const [porBaixo] = linkRoutes([{ from: a, to: { ...b, row: 3 } }], [a, curta, m3, { ...b, row: 3 }])
  assert.ok(porBaixo!.x < m3.box.left - 3 && porBaixo!.x > curta.box.left, 'por baixo da barra, sem tocar no losango')
  // Barra em linha que a descida não atravessa não conta.
  const fora = bar(3, 0, 9)
  assert.deepEqual(linkRoutes([{ from: a, to: b }], [a, b, fora]), [{ out: fim(a), x: antes(b) }])
  // Com espaço entre as barras e um marco bem na coluna da saída: desce perto da bloqueada.
  const [c, m2, d] = [bar(0, 1, 3), marco(1, 4), bar(2, 8, 9)]
  assert.deepEqual(linkRoutes([{ from: c, to: d }], [c, m2, d]), [{ out: fim(c), x: antes(d) }])
})

test('bloqueada acima da bloqueadora: a linha sobe, com as mesmas regras', () => {
  const [b, m, a] = [bar(0, 4, 5), marco(1, 3), bar(2, 2, 9)]
  const [sobe] = linkRoutes([{ from: a, to: b }], [b, m, a])
  assert.ok(sobe!.x <= m.box.left - 3)
})
