import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi } from '../server/api.ts'
import { openDb } from '../server/db.ts'

/** Banco novo por teste, com um espaço e tarefas a, b, c... na primeira coluna dele. */
function banco(quantas = 4) {
  const db = openDb(':memory:')
  const api = createApi(db)
  const call = (method: string, path: string, body: Record<string, unknown> = {}, key = ''): any => {
    const [p, q] = path.split('?')
    return api(method, p!, new URLSearchParams(q), body, key)
  }
  function espaco(name = 'Casa') {
    const { id } = call('POST', 'spaces', { name, color: '#2f6fde' })
    const colunas: number[] = call('GET', `spaces/${id}`).statuses.map((s: any) => s.id)
    const nova = (title: string, extra: object = {}): number => call('POST', 'tasks', { space_id: id, status_id: colunas[0], title, ...extra }).id
    return { id: id as number, colunas, nova }
  }
  const casa = espaco()
  const ids = Array.from({ length: quantas }, (_, i) => casa.nova(String.fromCharCode(97 + i)))
  /** Grava a lista de quem bloqueia; `base` é o que a tela tinha antes (gravação que pode ter ficado guardada sem conexão). */
  const bloquear = (id: number, por: unknown, base?: unknown): number[] =>
    call('PATCH', `tasks/${id}`, { blocked_by: por, ...(base !== undefined && { base: { blocked_by: base } }) }).blocked_by
  /** O que a API mostra. */
  const bloqueios = (id: number): number[] => call('GET', `spaces/${casa.id}`).tasks.find((t: any) => t.id === id).blocked_by
  /** O que está guardado no banco. */
  const guardado = (id: number): number[] => JSON.parse((db.prepare('SELECT blocked_by FROM tasks WHERE id = ?').get(id) as any).blocked_by)
  return { db, call, espaco, casa, ids, bloquear, bloqueios, guardado }
}
const erro = (message: string) => ({ status: 400, message })
const OUTRO_ESPACO = erro('A tarefa que bloqueia precisa ser do mesmo espaço.')
const ELA_MESMA = erro('Uma tarefa não pode bloquear a si mesma.')
const CIRCULO = erro('Isso criaria um círculo de dependências.')
const DEMAIS = erro('Uma tarefa pode ser bloqueada por no máximo 20 outras.')

test('tarefa nasce sem dependências; gravar, repetir id, trocar e limpar', () => {
  const { call, casa, ids: [a, b, c], bloquear, bloqueios } = banco()
  assert.deepEqual(bloqueios(a!), [])
  assert.deepEqual(bloquear(a!, [b, c, b]), [b, c], 'id repetido entra uma vez só')
  assert.deepEqual(bloqueios(a!), [b, c])
  assert.deepEqual(bloquear(a!, [c]), [c])
  assert.deepEqual(bloquear(a!, []), [])
  // Já na criação.
  const d = call('POST', 'tasks', { space_id: casa.id, status_id: casa.colunas[0], title: 'd', blocked_by: [a, b] })
  assert.deepEqual(d.blocked_by, [a, b])
  // Mover, mudar outro campo e concluir não mexem na lista.
  assert.deepEqual(call('POST', `tasks/${d.id}/move`, { status_id: casa.colunas[2] }).blocked_by, [a, b])
  assert.deepEqual(call('PATCH', `tasks/${d.id}`, { title: 'outro título' }).blocked_by, [a, b])
})

test('cada recusa: formato, quantidade, outro espaço, inexistente e ela mesma', () => {
  const { call, espaco, casa, ids: [a, b], bloquear, bloqueios } = banco(2)
  for (const ruim of ['3', 3, null, { 0: b }]) assert.throws(() => bloquear(a!, ruim), erro('Dependências inválidas.'))
  for (const ruim of [[1.5], ['2'], [0], [-1], [null], [[b]]]) assert.throws(() => bloquear(a!, ruim), erro('Identificador inválido.'))
  assert.throws(() => bloquear(a!, Array.from({ length: 21 }, () => b)), DEMAIS)

  const deFora = espaco('Trabalho').nova('de outro espaço')
  assert.throws(() => bloquear(a!, [deFora]), OUTRO_ESPACO)
  assert.throws(() => bloquear(a!, [b, 9999]), OUTRO_ESPACO)
  assert.throws(() => bloquear(a!, [a]), ELA_MESMA)
  assert.throws(() => bloquear(a!, [b, a]), ELA_MESMA)
  assert.throws(() => call('POST', 'tasks', { space_id: casa.id, status_id: casa.colunas[0], title: 'nova', blocked_by: [deFora] }), OUTRO_ESPACO)
  assert.throws(() => bloquear(a!, [b], 'não é lista'), erro('Dependências inválidas.'))
  assert.deepEqual(bloqueios(a!), [], 'nenhuma recusa gravou nada')
})

test('no máximo 20, contando o que outro aparelho já gravou', () => {
  const { ids: [a, ...resto], bloquear, bloqueios } = banco(22)
  assert.equal(bloquear(a!, resto.slice(0, 20)).length, 20)
  // Este aparelho ainda via a lista vazia e manda mais uma: juntando, seriam 21.
  assert.throws(() => bloquear(a!, [resto[20]], []), DEMAIS)
  assert.equal(bloqueios(a!).length, 20)
  // Trocar uma por outra continua valendo.
  assert.equal(bloquear(a!, [...resto.slice(1, 20), resto[20]]).length, 20)
})

test('círculo de 2, de 3 e mais longo é recusado; caminho que não fecha é aceito', () => {
  const { ids: [a, b, c, d], bloquear, bloqueios } = banco()
  bloquear(a!, [b])
  assert.throws(() => bloquear(b!, [a]), CIRCULO)
  bloquear(b!, [c])
  assert.throws(() => bloquear(c!, [a]), CIRCULO)
  assert.throws(() => bloquear(c!, [d, a]), CIRCULO)
  bloquear(c!, [d])
  assert.throws(() => bloquear(d!, [a]), CIRCULO)
  assert.throws(() => bloquear(d!, [b]), CIRCULO)
  // Losango (a depende de b e de d, e b chega em d por c) não é círculo.
  assert.deepEqual(bloquear(a!, [b, d]), [b, d])
  assert.deepEqual([b, c, d].map((x) => bloqueios(x!)), [[c], [d], []])
  // Desfeita a ligação, o sentido contrário passa a valer.
  bloquear(c!, [])
  assert.deepEqual(bloquear(d!, [c]), [c])
})

test('gravações feitas sem conexão juntam como as etiquetas, e o resultado final é que é validado', () => {
  const { ids: [a, b, c, d], bloquear, bloqueios } = banco()
  // Dois aparelhos partem da lista vazia e cada um acrescenta uma.
  assert.deepEqual(bloquear(a!, [b], []), [b])
  assert.deepEqual(bloquear(a!, [c], []), [b, c])
  // Um tira b (partindo de [b, c]) depois de o outro ter acrescentado d.
  assert.deepEqual(bloquear(a!, [b, c, d], [b, c]), [b, c, d])
  assert.deepEqual(bloquear(a!, [c], [b, c]), [c, d])
  // Sem `base`, o que a tela manda substitui a lista.
  assert.deepEqual(bloquear(a!, [b]), [b])
  // Enquanto este aparelho estava sem conexão, outro fez b depender de a: a gravação atrasada fecharia o círculo.
  bloquear(a!, [])
  bloquear(b!, [a])
  assert.throws(() => bloquear(a!, [b], []), CIRCULO)
  assert.deepEqual(bloqueios(a!), [])
})

test('tarefa na lixeira some das listas na saída, continua guardada e volta ao restaurar', () => {
  const { call, ids: [a, b, c, d], bloquear, bloqueios, guardado } = banco()
  bloquear(a!, [b, c])
  const { trash_id } = call('DELETE', `tasks/${b}`)
  assert.deepEqual(bloqueios(a!), [c])
  assert.deepEqual(guardado(a!), [b, c])
  assert.deepEqual(call('PATCH', `tasks/${a}`, { title: 'a2' }).blocked_by, [c], 'a resposta de qualquer gravação também vem filtrada')

  // Gravar a lista enquanto b está na lixeira não perde a ligação com ela: com `base` (fila) e sem.
  assert.deepEqual(bloquear(a!, [c, d], [c]), [c, d])
  assert.deepEqual(guardado(a!), [b, c, d])
  assert.deepEqual(bloquear(a!, [d]), [d])
  assert.deepEqual(guardado(a!), [b, d])
  // Aparelho que ainda não soube da exclusão manda a lista com b: não é recusada, e b continua escondida.
  assert.deepEqual(bloquear(a!, [b, d, c], [b, d]), [d, c])
  // Mas tarefa que está na lixeira não entra em lista nova.
  assert.throws(() => bloquear(c!, [b]), OUTRO_ESPACO)

  call('POST', `trash/${trash_id}/restore`)
  assert.deepEqual(bloqueios(a!), [b, d, c])
})

test('o círculo só conta o que existe; restaurar a tarefa que fecharia um volta sem as dependências dela', () => {
  const { call, ids: [a, b, c], bloquear, bloqueios } = banco(3)
  // a depende de b, b depende de c.
  bloquear(a!, [b])
  bloquear(b!, [c])
  const { trash_id } = call('DELETE', `tasks/${b}`)
  // Com b na lixeira, c pode depender de a.
  assert.deepEqual(bloquear(c!, [a]), [a])
  call('POST', `trash/${trash_id}/restore`)
  // b voltou; se voltasse dependendo de c, fecharia a → b → c → a.
  assert.deepEqual([a, b, c].map((x) => bloqueios(x!)), [[b], [], [a]])
  // E as gravações seguintes continuam funcionando.
  assert.throws(() => bloquear(b!, [c]), CIRCULO)
  assert.deepEqual(bloquear(a!, []), [])
  assert.deepEqual(bloquear(b!, [c]), [c])
})

test('restaurar um espaço inteiro traz as dependências como estavam', () => {
  const { call, casa, ids: [a, b, c], bloquear, bloqueios } = banco(3)
  bloquear(a!, [b, c])
  bloquear(b!, [c])
  const { trash_id } = call('DELETE', `spaces/${casa.id}`)
  call('POST', `trash/${trash_id}/restore`)
  assert.deepEqual([a, b, c].map((x) => bloqueios(x!)), [[b, c], [c], []])
})

test('item que entrou na lixeira antes de existirem repetição e dependências volta com os valores de fábrica', () => {
  const { db, call, casa, ids: [a] } = banco(1)
  const { trash_id } = call('DELETE', `tasks/${a}`)
  // Como a versão anterior gravava: a linha da tarefa sem as duas colunas novas.
  const { payload } = db.prepare('SELECT payload FROM trash WHERE id = ?').get(trash_id) as { payload: string }
  const { repeat, blocked_by, ...antiga } = JSON.parse(payload).row
  assert.deepEqual([repeat, blocked_by], ['', '[]'])
  db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(JSON.stringify({ row: antiga }), trash_id)
  call('POST', `trash/${trash_id}/restore`)
  const [voltou] = call('GET', `spaces/${casa.id}`).tasks
  assert.deepEqual([voltou.id, voltou.title, voltou.repeat, voltou.blocked_by], [a, 'a', '', []])
})

test('mover de espaço: a tarefa perde as dependências dela e sai das listas das que ficaram', () => {
  const { call, espaco, casa, ids: [a, b, c, d], bloquear, bloqueios, guardado } = banco()
  const trabalho = espaco('Trabalho')
  bloquear(b!, [a])
  bloquear(c!, [b, d])
  bloquear(d!, [b])
  const movida = call('POST', `tasks/${b}/move-space`, { space_id: trabalho.id }, 'k')
  assert.deepEqual(movida.blocked_by, [])
  assert.deepEqual([guardado(b!), guardado(c!), guardado(d!)], [[], [d], []])
  assert.deepEqual(call('POST', `tasks/${b}/move-space`, { space_id: trabalho.id }, 'k'), movida)
  // De volta ao espaço de origem, as ligações antigas não reaparecem.
  call('POST', `tasks/${b}/move-space`, { space_id: casa.id })
  assert.deepEqual([b, c, d].map((x) => bloqueios(x!)), [[], [d], []])
  // No espaço novo ela não pode ser bloqueada por quem ficou, nem bloquear quem ficou.
  call('POST', `tasks/${b}/move-space`, { space_id: trabalho.id })
  assert.throws(() => bloquear(b!, [a]), OUTRO_ESPACO)
  assert.throws(() => bloquear(a!, [b]), OUTRO_ESPACO)
  // Trocar de coluna pelo mesmo caminho, sem trocar de espaço, não mexe nas dependências.
  assert.deepEqual(call('POST', `tasks/${c}/move-space`, { space_id: casa.id, status_id: casa.colunas[1] }).blocked_by, [d])
})
