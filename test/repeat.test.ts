import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi, deviceToday } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import { addDays, nextDate, toDay } from '../shared/repeat.ts'

const HOJE = deviceToday('')
const dia = (n: number) => addDays(HOJE, n)

/** Banco novo por teste, falando direto com a API. O último argumento de `call` é o cabeçalho X-Today. */
function banco() {
  const db = openDb(':memory:')
  const api = createApi(db)
  const call = (method: string, path: string, body: Record<string, unknown> = {}, key = '', xToday = ''): any => {
    const [p, q] = path.split('?')
    return api(method, p!, new URLSearchParams(q), body, key, xToday)
  }
  function espaco(name = 'Casa') {
    const { id } = call('POST', 'spaces', { name, color: '#2f6fde' })
    const colunas: number[] = call('GET', `spaces/${id}`).statuses.map((s: any) => s.id)
    return { id: id as number, colunas }
  }
  const tarefas = (spaceId: number): any[] => call('GET', `spaces/${spaceId}`).tasks
  /** A tarefa como a API devolve, esteja no espaço em que estiver. */
  const tarefa = (id: number) =>
    tarefas((db.prepare('SELECT space_id FROM tasks WHERE id = ?').get(id) as { space_id: number }).space_id).find((t) => t.id === id)
  const total = () => (db.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n
  return { db, call, espaco, tarefas, tarefa, total }
}
const erro = (status: number, message: string) => ({ status, message })
const SEM_PRAZO = erro(400, 'Para repetir, a tarefa precisa de prazo.')

test('nextDate: fim de mês, bissexto, série atrasada, prazo no futuro e hoje igual ao prazo', () => {
  const casos: [string, 'day' | 'week' | 'month' | 'year', string, string][] = [
    // fim de mês: prende no último dia, e conta sempre a partir da data original
    ['2026-01-31', 'month', '2026-01-31', '2026-02-28'],
    ['2024-01-31', 'month', '2024-01-31', '2024-02-29'],
    ['2026-01-31', 'month', '2026-02-28', '2026-03-31'],
    ['2026-01-31', 'month', '2026-03-31', '2026-04-30'],
    ['2026-12-31', 'month', '2026-12-31', '2027-01-31'],
    ['2026-11-30', 'month', '2027-02-28', '2027-03-30'],
    // bissexto
    ['2024-02-29', 'year', '2024-02-29', '2025-02-28'],
    ['2024-02-29', 'year', '2027-06-01', '2028-02-29'],
    ['2023-02-28', 'year', '2023-03-01', '2024-02-28'],
    ['2024-02-28', 'day', '2024-02-28', '2024-02-29'],
    ['1900-02-28', 'day', '1900-02-28', '1900-03-01'],
    // série atrasada várias vezes: pula tudo o que já passou
    ['2026-01-01', 'day', '2026-03-10', '2026-03-11'],
    ['2026-01-05', 'week', '2026-02-01', '2026-02-02'],
    ['2025-01-15', 'month', '2026-03-20', '2026-04-15'],
    ['2020-07-04', 'year', '2026-07-03', '2026-07-04'],
    // a data da série que cai hoje não serve: tem de ser depois de hoje
    ['2026-03-03', 'week', '2026-03-10', '2026-03-17'],
    ['2026-02-10', 'month', '2026-03-10', '2026-04-10'],
    ['2020-07-04', 'year', '2026-07-04', '2027-07-04'],
    // prazo no futuro: um intervalo à frente dele
    ['2026-05-10', 'day', '2026-01-01', '2026-05-11'],
    ['2026-05-10', 'week', '2026-01-01', '2026-05-17'],
    ['2026-05-31', 'month', '2026-01-01', '2026-06-30'],
    ['2026-05-10', 'year', '2026-01-01', '2027-05-10'],
    // hoje igual ao prazo
    ['2026-03-10', 'day', '2026-03-10', '2026-03-11'],
    ['2026-03-10', 'week', '2026-03-10', '2026-03-17'],
    ['2026-03-10', 'month', '2026-03-10', '2026-04-10'],
    ['2026-03-10', 'year', '2026-03-10', '2027-03-10'],
  ]
  for (const [data, repeat, hoje, esperado] of casos) assert.equal(nextDate(data, repeat, hoje), esperado, `${data} ${repeat} em ${hoje}`)
})

test('nextDate confere com a conta feita passo a passo, por outro caminho', () => {
  // A mesma regra, do jeito lento: tenta k = 1, 2, 3... usando o calendário do Date.
  const somar = (data: string, repeat: string, k: number) => {
    if (repeat === 'day' || repeat === 'week') return addDays(data, k * (repeat === 'day' ? 1 : 7))
    const [a, m, d] = data.split('-').map(Number) as [number, number, number]
    const meses = k * (repeat === 'month' ? 1 : 12)
    const ultimo = new Date(Date.UTC(a, m + meses, 0)).getUTCDate()
    return new Date(Date.UTC(a, m - 1 + meses, Math.min(d, ultimo))).toISOString().slice(0, 10)
  }
  let conferidas = 0
  for (let inicio = toDay('2023-12-25'); inicio <= toDay('2024-03-05'); inicio++) {
    const data = addDays('1970-01-01', inicio)
    for (const repeat of ['day', 'week', 'month', 'year'] as const) {
      for (let hoje = toDay('2023-11-01'); hoje < toDay('2026-04-01'); hoje += 19) {
        const dataDeHoje = addDays('1970-01-01', hoje)
        let k = 1
        while (somar(data, repeat, k) <= dataDeHoje) k++
        assert.equal(nextDate(data, repeat, dataDeHoje), somar(data, repeat, k), `${data} ${repeat} em ${dataDeHoje}`)
        conferidas++
      }
    }
  }
  assert.ok(conferidas > 10_000)
})

test('X-Today: vale a até 1 dia da data do servidor; inválido ou distante é ignorado', () => {
  const agora = new Date(2026, 5, 15, 23, 30) // 15 de junho, no fuso do servidor
  assert.equal(deviceToday('', agora), '2026-06-15')
  for (const perto of ['2026-06-14', '2026-06-15', '2026-06-16']) assert.equal(deviceToday(perto, agora), perto)
  for (const ruim of ['2026-06-13', '2026-06-17', '2027-06-15', '1970-01-01', '2026-6-15', '15/06/2026', 'hoje', '2026-06-15T00:00', '2026-13-01']) {
    assert.equal(deviceToday(ruim, agora), '2026-06-15', ruim)
  }
  // Data que não existe não vira a vizinha: 30 de fevereiro não é aceito como 2 de março.
  assert.equal(deviceToday('2026-02-30', new Date(2026, 2, 1, 12)), '2026-03-01')
  assert.equal(deviceToday('2026-02-28', new Date(2026, 2, 1, 12)), '2026-02-28')
})

test('X-Today entra na conta da próxima data; distante, vale a data do servidor', () => {
  const { call, espaco } = banco()
  const { id: space_id, colunas } = espaco()
  const nova = () => call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Regar', due_date: HOJE, repeat: 'day' }).id
  const concluir = (xToday: string) => call('POST', `tasks/${nova()}/move`, { status_id: colunas[2] }, '', xToday).next[0].due_date
  assert.equal(concluir(''), dia(1))
  assert.equal(concluir(dia(1)), dia(2), 'no aparelho já é amanhã')
  assert.equal(concluir(dia(-1)), dia(1), 'no aparelho ainda é ontem: a série começa um intervalo depois do prazo, nunca no próprio prazo')
  assert.equal(concluir(dia(5)), dia(1), 'distante: ignorado')
  assert.equal(concluir('amanhã'), dia(1), 'inválido: ignorado')
})

test('concluir por qualquer caminho cria exatamente uma próxima, com os campos certos', () => {
  const caminhos: Record<string, (c: ReturnType<typeof preparar>) => any> = {
    'mover para a coluna concluída': ({ call, t, colunas }) => call('POST', `tasks/${t.id}/move`, { status_id: colunas[2] }),
    'mudar o status pelo painel': ({ call, t, colunas }) => call('PATCH', `tasks/${t.id}`, { status_id: colunas[2] }),
    'marcar a coluna dela como concluída': ({ call, colunas }) => call('PATCH', `statuses/${colunas[1]}`, { done: true }),
    'excluir a coluna dela mandando as tarefas para a concluída': ({ call, colunas }) =>
      call('DELETE', `statuses/${colunas[1]}?move_to=${colunas[2]}`),
    'levar para a coluna concluída de outro espaço': ({ call, t, outro }) =>
      call('POST', `tasks/${t.id}/move-space`, { space_id: outro.id, status_id: outro.colunas[2] }),
  }
  function preparar() {
    const b = banco()
    const { id: space_id, colunas } = b.espaco()
    const outro = b.espaco('Trabalho')
    const corpo = {
      title: 'Pagar o aluguel', description: 'boleto no **e-mail**', priority: 3, tags: ['casa', 'financeiro'], repeat: 'week',
      start_date: dia(-12), due_date: dia(-10),
      subtasks: [{ id: 'a', title: 'baixar o boleto', done: true }, { id: 'b', title: 'pagar', done: false }],
    }
    const antes = b.call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'já estava na primeira coluna' })
    b.call('POST', 'tasks', { space_id: outro.id, status_id: outro.colunas[0], title: 'já estava no outro espaço' })
    const t = b.call('POST', 'tasks', { space_id, status_id: colunas[1], ...corpo, blocked_by: [antes.id] })
    assert.equal(t.repeat, 'week')
    assert.deepEqual(t.blocked_by, [antes.id])
    return { ...b, space_id, colunas, outro, corpo, t }
  }
  for (const [nome, concluir] of Object.entries(caminhos)) {
    const c = preparar()
    const { corpo, t } = c
    const tinha = c.total()
    const resposta = concluir(c)
    assert.equal(c.total(), tinha + 1, nome)
    assert.equal(resposta.next.length, 1, nome)
    const [proxima] = resposta.next
    const destino = nome.includes('outro espaço') ? c.outro : { id: c.space_id, colunas: c.colunas }
    const { id, created_at, ...campos } = proxima
    assert.deepEqual(campos, {
      space_id: destino.id, status_id: destino.colunas[0], position: 1, done_at: null,
      title: corpo.title, description: corpo.description, priority: 3, tags: corpo.tags, repeat: 'week', blocked_by: [], files: 0,
      // 10 dias atrasada: a primeira data da série depois de hoje é o prazo + 14, e o início anda os mesmos 14 dias
      start_date: dia(2), due_date: dia(4),
      subtasks: [{ id: 'a', title: 'baixar o boleto', done: false }, { id: 'b', title: 'pagar', done: false }],
    }, nome)
    assert.deepEqual(c.tarefa(id), proxima, `${nome}: a resposta é a tarefa que ficou gravada`)
    const concluida = c.tarefa(t.id)
    assert.equal(concluida.repeat, '', `${nome}: a concluída deixa de repetir`)
    assert.ok(concluida.done_at, nome)
    assert.deepEqual(
      { ...concluida, repeat: 'week', done_at: null, status_id: 0, space_id: 0, position: 0, blocked_by: [] },
      { ...t, status_id: 0, space_id: 0, position: 0, blocked_by: [] },
      `${nome}: fora a repetição, a concluída fica como era`,
    )
  }
})

test('excluir a primeira coluna aberta mandando as tarefas para a concluída: a próxima nasce na coluna aberta que sobra, e existe', () => {
  const { call, espaco, tarefa, tarefas, total } = banco()
  const { id: space_id, colunas } = espaco()
  const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Regar', due_date: HOJE, repeat: 'week' })
  const { next } = call('DELETE', `statuses/${colunas[0]}?move_to=${colunas[2]}`)
  assert.equal(next.length, 1)
  assert.equal(next[0].status_id, colunas[1], 'não na coluna que estava saindo')
  assert.deepEqual(tarefa(next[0].id), next[0], 'a resposta é a tarefa que ficou gravada')
  assert.equal(total(), 2)
  assert.equal(tarefa(t.id).repeat, '')

  // A única coluna aberta sai: não há onde pôr a próxima, nada é criado e a concluída continua repetindo.
  const sem = call('DELETE', `statuses/${colunas[1]}?move_to=${colunas[2]}`)
  assert.equal(sem.next, undefined)
  assert.equal(total(), 2)
  assert.deepEqual(tarefas(space_id).map((x) => [x.repeat, Boolean(x.done_at)]), [['', true], ['week', true]])
})

test('criar direto em coluna concluída já cria a próxima', () => {
  const { call, espaco, tarefas } = banco()
  const { id: space_id, colunas } = espaco()
  const feita = call('POST', 'tasks', { space_id, status_id: colunas[2], title: 'Backup', due_date: dia(3), repeat: 'month' })
  assert.equal(feita.repeat, '')
  assert.ok(feita.done_at)
  assert.equal(feita.next.length, 1)
  assert.deepEqual(
    tarefas(space_id).map((t) => [t.title, t.status_id, t.repeat, t.due_date, t.start_date]),
    [['Backup', colunas[2], '', dia(3), null], ['Backup', colunas[0], 'month', nextDate(dia(3), 'month', HOJE), null]],
  )
})

test('reabrir e concluir de novo não cria outra, e a mesma chave repetida também não', () => {
  const { call, espaco, total } = banco()
  const { id: space_id, colunas } = espaco()
  const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Regar', due_date: HOJE, repeat: 'day' })
  const primeira = call('POST', `tasks/${t.id}/move`, { status_id: colunas[2] }, 'chave-1')
  assert.equal(primeira.next.length, 1)
  assert.equal(total(), 2)
  assert.deepEqual(call('POST', `tasks/${t.id}/move`, { status_id: colunas[2] }, 'chave-1'), primeira, 'a resposta guardada é a mesma, com a próxima')
  assert.equal(total(), 2)

  for (const concluir of [
    () => call('POST', `tasks/${t.id}/move`, { status_id: colunas[2] }),
    () => call('PATCH', `tasks/${t.id}`, { status_id: colunas[2] }),
  ]) {
    assert.equal(call('PATCH', `tasks/${t.id}`, { status_id: colunas[1] }).done_at, null)
    const de_novo = concluir()
    assert.ok(de_novo.done_at)
    assert.equal(de_novo.next, undefined)
    assert.equal(total(), 2)
  }
  // Mexer numa tarefa que repete sem concluir não cria nada; reordenar a que já está concluída também não.
  const proxima = primeira.next[0]
  assert.equal(call('PATCH', `tasks/${proxima.id}`, { status_id: colunas[1], title: 'Regar as plantas' }).next, undefined)
  assert.equal(call('POST', `tasks/${t.id}/move`, { before_id: null }).next, undefined)
  assert.equal(total(), 2)
  // A próxima é uma tarefa que repete como qualquer outra: concluída, cria a seguinte.
  const segunda = call('POST', `tasks/${proxima.id}/move`, { status_id: colunas[2] })
  assert.deepEqual(segunda.next.map((n: any) => [n.title, n.due_date, n.repeat]), [['Regar as plantas', dia(2), 'day']])
  assert.equal(total(), 3)
})

test('várias tarefas que repetem concluídas de uma vez: uma próxima para cada', () => {
  const { call, espaco, tarefas } = banco()
  const { id: space_id, colunas } = espaco()
  for (const title of ['a', 'b']) call('POST', 'tasks', { space_id, status_id: colunas[1], title, due_date: HOJE, repeat: 'week' })
  call('POST', 'tasks', { space_id, status_id: colunas[1], title: 'não repete', due_date: HOJE })
  const coluna = call('PATCH', `statuses/${colunas[1]}`, { done: true })
  assert.deepEqual(coluna.next.map((t: any) => [t.title, t.status_id, t.position, t.due_date]), [['a', colunas[0], 0, dia(7)], ['b', colunas[0], 1, dia(7)]])
  assert.equal(tarefas(space_id).length, 5)
  // Desmarcar e marcar a coluna de novo não cria mais nada.
  call('PATCH', `statuses/${colunas[1]}`, { done: false })
  assert.equal(call('PATCH', `statuses/${colunas[1]}`, { done: true }).next, undefined)
  assert.equal(tarefas(space_id).length, 5)
})

test('espaço sem coluna não concluída: não cria e a tarefa continua repetindo', () => {
  const { call, espaco, tarefa, total } = banco()
  const { id: space_id, colunas } = espaco()
  call('PATCH', `statuses/${colunas[1]}`, { done: true })
  const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Regar', due_date: HOJE, repeat: 'day' })
  const coluna = call('PATCH', `statuses/${colunas[0]}`, { done: true })
  assert.equal(coluna.next, undefined)
  assert.equal(total(), 1)
  assert.equal(tarefa(t.id).repeat, 'day')
  assert.ok(tarefa(t.id).done_at)
  // Quando volta a existir coluna aberta, reabrir e concluir cria a próxima.
  call('PATCH', `statuses/${colunas[1]}`, { done: false })
  assert.equal(total(), 1, 'reabrir a coluna vizinha não cria nada')
  call('PATCH', `tasks/${t.id}`, { status_id: colunas[1] })
  assert.equal(call('PATCH', `tasks/${t.id}`, { status_id: colunas[2] }).next.length, 1)
  assert.equal(total(), 2)
})

test('restaurar da lixeira nunca cria a próxima, mesmo quando a tarefa volta numa coluna concluída', () => {
  const { call, espaco, tarefa, total } = banco()
  const { id: space_id, colunas } = espaco()
  const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Regar', due_date: HOJE, repeat: 'day' })
  const { trash_id } = call('DELETE', `tasks/${t.id}`)
  // A coluna dela some e as que sobram são concluídas: ao voltar, a tarefa entra numa coluna concluída.
  call('DELETE', `statuses/${colunas[0]}`)
  call('PATCH', `statuses/${colunas[1]}`, { done: true })
  call('POST', `trash/${trash_id}/restore`)
  const voltou = tarefa(t.id)
  assert.equal(voltou.status_id, colunas[1])
  assert.ok(voltou.done_at)
  assert.equal(voltou.repeat, 'day')
  assert.equal(total(), 1)

  // Tarefa concluída que foi para a lixeira já sem repetição volta igual.
  const outra = call('POST', 'tasks', { space_id, status_id: colunas[2], title: 'Backup', due_date: HOJE })
  call('POST', `trash/${call('DELETE', `tasks/${outra.id}`).trash_id}/restore`)
  assert.equal(total(), 2)
})

test('repetir exige prazo, e tirar o prazo limpa a repetição na mesma gravação', () => {
  const { call, espaco, tarefa } = banco()
  const { id: space_id, colunas } = espaco()
  const nova = (extra: object) => call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Regar', ...extra })
  assert.throws(() => nova({ repeat: 'week' }), SEM_PRAZO)
  assert.throws(() => nova({ repeat: 'week', due_date: null, start_date: HOJE }), SEM_PRAZO)
  for (const ruim of ['semana', 'WEEK', 7, null, true, ['week']]) {
    assert.throws(() => nova({ repeat: ruim, due_date: HOJE }), erro(400, 'Repetição inválida.'))
  }
  const sem = nova({})
  assert.equal(sem.repeat, '')
  assert.throws(() => call('PATCH', `tasks/${sem.id}`, { repeat: 'day' }), SEM_PRAZO)
  assert.equal(call('PATCH', `tasks/${sem.id}`, { repeat: 'day', due_date: HOJE }).repeat, 'day')
  assert.throws(() => call('PATCH', `tasks/${sem.id}`, { repeat: 'month', due_date: null }), SEM_PRAZO)
  assert.equal(tarefa(sem.id).repeat, 'day')

  const semPrazo = call('PATCH', `tasks/${sem.id}`, { due_date: null })
  assert.deepEqual([semPrazo.repeat, semPrazo.due_date], ['', null])
  assert.equal(tarefa(sem.id).repeat, '')
  // Mudar o prazo (sem tirar) e parar de repetir mantendo o prazo.
  const t = nova({ repeat: 'year', due_date: HOJE })
  assert.equal(call('PATCH', `tasks/${t.id}`, { due_date: dia(3) }).repeat, 'year')
  assert.deepEqual(call('PATCH', `tasks/${t.id}`, { repeat: '' }).due_date, dia(3))
  // Sem repetição, concluir não cria nada.
  assert.equal(call('POST', `tasks/${t.id}/move`, { status_id: colunas[2] }).next, undefined)
})
