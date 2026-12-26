import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi, deviceToday } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import { addDays } from '../shared/repeat.ts'
import type { Agenda } from '../shared/types.ts'

const HOJE = deviceToday('')
const dia = (n: number) => addDays(HOJE, n)

function banco() {
  const db = openDb(':memory:')
  const api = createApi(db)
  const call = (method: string, path: string, body: Record<string, unknown> = {}, xToday = ''): any =>
    api(method, path, new URLSearchParams(), body, '', xToday)
  function espaco(name: string) {
    const { id } = call('POST', 'spaces', { name, color: '#2f6fde' })
    const colunas: number[] = call('GET', `spaces/${id}`).statuses.map((s: any) => s.id)
    const nova = (title: string, due_date: string | null, extra: Record<string, unknown> = {}) =>
      call('POST', 'tasks', { space_id: id, status_id: colunas[0], title, due_date, ...extra })
    return { id: id as number, colunas, nova }
  }
  const agenda = (xToday = ''): Agenda => call('GET', 'agenda', {}, xToday)
  const titulos = (a: Agenda) => Object.fromEntries(Object.entries(a).map(([faixa, itens]) => [faixa, itens.map((t) => ('title' in t ? t.title : t.name))]))
  /** Faz de conta que a tarefa foi concluída há `dias` dias. */
  const concluidaHa = (id: number, dias: number) =>
    db.prepare('UPDATE tasks SET done_at = ? WHERE id = ?').run(new Date(Date.now() - dias * 86_400_000).toISOString(), id)
  return { db, call, espaco, agenda, titulos, concluidaHa }
}

test('agenda vazia', () => {
  const { agenda, espaco } = banco()
  espaco('Casa')
  assert.deepEqual(agenda(), { overdue: [], today: [], starts: [], ongoing: [], week: [], done: [], idle: [] })
})

test('faixas: atrasadas, hoje, próximos 7 dias e concluídas na semana, de todos os espaços', () => {
  const { agenda, espaco, titulos, concluidaHa } = banco()
  const casa = espaco('Casa')
  const trabalho = espaco('Trabalho')
  casa.nova('atrasada há muito', dia(-40))
  trabalho.nova('atrasada de ontem', dia(-1))
  casa.nova('de hoje', HOJE)
  trabalho.nova('de hoje, em andamento', HOJE, { status_id: trabalho.colunas[1] })
  casa.nova('de amanhã', dia(1))
  trabalho.nova('daqui a 7 dias', dia(7))
  casa.nova('daqui a 8 dias: ainda não', dia(8))
  casa.nova('sem prazo', null)
  // Concluídas: saem das faixas de prazo, tenham o prazo que tiverem, e só as dos últimos 7 dias aparecem.
  casa.nova('concluída agora, com prazo vencido', dia(-5), { status_id: casa.colunas[2] })
  const semPrazo = trabalho.nova('concluída há 3 dias, sem prazo', null, { status_id: trabalho.colunas[2] })
  const quase = casa.nova('concluída há quase 7 dias', HOJE, { status_id: casa.colunas[2] })
  const velha = casa.nova('concluída há 8 dias', HOJE, { status_id: casa.colunas[2] })
  concluidaHa(semPrazo.id, 3)
  concluidaHa(quase.id, 6.9)
  concluidaHa(velha.id, 8)

  assert.deepEqual(titulos(agenda()), {
    overdue: ['atrasada há muito', 'atrasada de ontem'],
    today: ['de hoje', 'de hoje, em andamento'],
    starts: [],
    ongoing: [],
    week: ['de amanhã', 'daqui a 7 dias'],
    done: ['concluída agora, com prazo vencido', 'concluída há 3 dias, sem prazo', 'concluída há quase 7 dias'],
    idle: [],
  })
})

test('ordem: prazo, depois prioridade (urgente primeiro), depois título sem tropeçar em acento', () => {
  const { agenda, espaco, titulos } = banco()
  const casa = espaco('Casa')
  casa.nova('banana', dia(-2), { priority: 1 })
  casa.nova('Árvore', dia(-2), { priority: 1 })
  casa.nova('abacate', dia(-2), { priority: 1 })
  casa.nova('urgente do mesmo dia', dia(-2), { priority: 4 })
  casa.nova('sem prioridade, mais antiga', dia(-3))
  casa.nova('zebra de amanhã', dia(1), { priority: 4 })
  casa.nova('alta de depois de amanhã', dia(2), { priority: 3 })
  casa.nova('normal de amanhã', dia(1), { priority: 2 })
  const a = titulos(agenda())
  assert.deepEqual(a.overdue, ['sem prioridade, mais antiga', 'urgente do mesmo dia', 'abacate', 'Árvore', 'banana'])
  assert.deepEqual(a.week, ['zebra de amanhã', 'normal de amanhã', 'alta de depois de amanhã'])
})

test('cada item é a tarefa inteira, com espaço, coluna e a primeira coluna concluída do espaço dela', () => {
  const { call, agenda, espaco } = banco()
  const casa = espaco('Casa')
  const trabalho = espaco('Trabalho')
  const bloqueia = casa.nova('bloqueia', null)
  const sumiu = casa.nova('vai para a lixeira', null)
  const t = casa.nova('Pagar a conta', HOJE, {
    description: 'até sexta', priority: 3, tags: ['casa'], subtasks: [{ id: 'a', title: 'boleto', done: true }],
    start_date: dia(-1), repeat: 'month', blocked_by: [bloqueia.id, sumiu.id],
  })
  call('DELETE', `tasks/${sumiu.id}`)
  assert.deepEqual(agenda().today, [{
    ...t, blocked_by: [bloqueia.id],
    space: 'Casa', status: { name: 'A fazer', color: '#64748b' }, done_status_id: casa.colunas[2], blocked: true,
  }])

  // A primeira concluída é a da esquerda no quadro, não a mais antiga.
  const outra = call('POST', 'statuses', { space_id: casa.id, name: 'Arquivado', color: '#64748b', done: true })
  call('POST', `statuses/${outra.id}/move`, { before_id: casa.colunas[0] })
  assert.equal(agenda().today[0]!.done_status_id, outra.id)

  // Espaço sem coluna concluída: null. E a tela conclui com o POST tasks/<id>/move que já existe.
  call('PATCH', `statuses/${trabalho.colunas[2]}`, { done: false })
  trabalho.nova('sem onde concluir', dia(-1))
  assert.equal(agenda().overdue[0]!.done_status_id, null)
  const item = agenda().today[0]!
  call('POST', `tasks/${item.id}/move`, { status_id: item.done_status_id })
  const depois = agenda()
  assert.deepEqual(depois.today, [])
  assert.deepEqual(depois.done.map((d) => [d.title, d.status.name, d.repeat]), [['Pagar a conta', 'Arquivado', '']])
  assert.deepEqual(depois.week.map((d) => [d.title, d.repeat]), [], 'a próxima vence daqui a um mês: fora da semana')
})

test('concluídas: da mais recente à mais antiga, até 50', () => {
  const { agenda, espaco, concluidaHa } = banco()
  const casa = espaco('Casa')
  for (let i = 0; i < 53; i++) concluidaHa(casa.nova(`t${i}`, null, { status_id: casa.colunas[2] }).id, i / 10)
  const feitas = agenda().done.map((t) => t.title)
  assert.equal(feitas.length, 50)
  assert.deepEqual(feitas.slice(0, 3), ['t0', 't1', 't2'])
  assert.equal(feitas.at(-1), 't49')
})

test('o hoje é o do aparelho (X-Today), quando está perto do servidor', () => {
  const { agenda, espaco, titulos } = banco()
  const casa = espaco('Casa')
  casa.nova('de hoje', HOJE)
  casa.nova('de amanhã', dia(1))
  casa.nova('daqui a 8 dias', dia(8))
  const vazia = { overdue: [], today: [], starts: [], ongoing: [], week: [], done: [], idle: [] }
  assert.deepEqual(titulos(agenda()), { ...vazia, today: ['de hoje'], week: ['de amanhã'] })
  assert.deepEqual(titulos(agenda(dia(1))), { ...vazia, overdue: ['de hoje'], today: ['de amanhã'], week: ['daqui a 8 dias'] })
  assert.deepEqual(titulos(agenda(dia(-1))), { ...vazia, week: ['de hoje', 'de amanhã'] })
  assert.deepEqual(titulos(agenda(dia(3))), titulos(agenda()), 'distante: ignorado')
})

test('em andamento: já começou e não está em outra faixa', () => {
  const { agenda, espaco, titulos } = banco()
  const casa = espaco('Casa')
  casa.nova('começou, vence longe', dia(21), { start_date: dia(-1) })
  casa.nova('começou, sem prazo', null, { start_date: dia(-30) })
  casa.nova('começou, vence na semana', dia(7), { start_date: dia(-1) })
  casa.nova('começou, atrasada', dia(-1), { start_date: dia(-3) })
  casa.nova('começa hoje', null, { start_date: HOJE })
  casa.nova('começa amanhã', dia(21), { start_date: dia(1) })
  casa.nova('concluída', dia(21), { start_date: dia(-1), status_id: casa.colunas[2] })
  assert.deepEqual(titulos(agenda()), {
    overdue: ['começou, atrasada'], today: [], starts: ['começa hoje'], ongoing: ['começou, vence longe', 'começou, sem prazo'],
    week: ['começou, vence na semana'], done: ['concluída'], idle: [],
  })
})

test('sem próxima data: só os espaços em uso, com tarefa aberta e nenhuma aberta com data', () => {
  const { agenda, call, espaco } = banco()
  const parado = espaco('Parado')
  parado.nova('ideia', null)
  parado.nova('outra', null)
  parado.nova('feita, com prazo', dia(3), { status_id: parado.colunas[2] })
  espaco('Vazio')
  const pronto = espaco('Pronto')
  pronto.nova('feita', null, { status_id: pronto.colunas[2] })
  const comPrazo = espaco('Com prazo')
  comPrazo.nova('sem data', null)
  comPrazo.nova('longe', dia(90))
  espaco('Com início').nova('começa', null, { start_date: dia(90) })
  const arquivado = espaco('Arquivado')
  arquivado.nova('ideia', null)
  call('PATCH', `spaces/${arquivado.id}`, { archived: true })
  assert.deepEqual(agenda().idle.map((s) => ({ ...s })), [{ id: parado.id, name: 'Parado', color: '#2f6fde', open: 2 }])
})

test('agenda só responde a GET', () => {
  const { call } = banco()
  for (const [metodo, caminho] of [['POST', 'agenda'], ['DELETE', 'agenda'], ['GET', 'agenda/1']] as const) {
    assert.throws(() => call(metodo, caminho), { status: 404 })
  }
})
