// O feedback do Fluxio e do Ai Planner vira card: um servidor HTTP falso faz o papel dos dois.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { createApi } from '../server/api.ts'
import { openDb, settings } from '../server/db.ts'
import { createFeedback, feedbackConfig, SOURCES } from '../server/feedback.ts'

const TOKEN = 'token-de-teste'
let status = 200
let resposta: unknown
let pedidos: { url: string; token: unknown }[] = []
const falso = createServer((req, res) => {
  pedidos.push({ url: req.url!, token: req.headers['x-admin-token'] })
  if (status === 302) res.setHeader('location', '/outro')
  res.writeHead(status, { 'content-type': 'application/json' }).end(typeof resposta === 'string' ? resposta : JSON.stringify(resposta))
})
const feedback = (n: number, created_at: string, message: string, extra = {}) => ({
  feedback_id: `0190-${n}`, created_at, category: 'bug', message, page: '/agenda',
  user_agent: 'Navegador/1.0', tenant_name: 'Consultório Secreto', user_email: 'psi@example.com', ...extra,
})

let url = ''
let db: ReturnType<typeof openDb>
let api: ReturnType<typeof createApi>
let espaco = 0
let fluxio: ReturnType<typeof createFeedback>
const q = new URLSearchParams()
const cards = () => (api('GET', `spaces/${espaco}`, q, {}) as any).tasks as any[]

before(async () => {
  await new Promise<void>((r) => falso.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(falso.address() as AddressInfo).port}`
})
after(() => {
  falso.close()
  falso.closeAllConnections()
})
beforeEach(() => {
  db = openDb(':memory:')
  api = createApi(db)
  espaco = (api('POST', 'spaces', q, { name: 'Fluxio', color: '#2f6fde' }) as any).id
  fluxio = createFeedback(db, SOURCES.fluxio, { url, token: TOKEN, spaceId: espaco })
  status = 200
  pedidos = []
  resposta = {
    items: [ // como o Fluxio manda: do mais novo para o mais antigo
      feedback(2, '2026-12-30T01:30:00.123456+00:00', 'Quero tema roxo', { category: 'sugestao', page: '' }),
      feedback(1, '2026-12-29T15:00:00+00:00', 'O botão não responde\nAcontece no celular.'),
    ],
  }
})

test('Fluxio: cada feedback vira um card, do mais antigo para o mais novo, sem dizer quem enviou', async () => {
  assert.equal(await fluxio.run(), 2)
  assert.deepEqual(pedidos, [{ url: '/v1/admin/feedback', token: TOKEN }])
  const [a, b] = cards()
  assert.equal(a.title, 'Bug: O botão não responde')
  assert.equal(a.description, 'Acontece no celular.\n\nPágina: `/agenda`\nEnviado em 29/12/2026, 12:00')
  assert.equal(b.title, 'Sugestão: Quero tema roxo')
  assert.equal(b.description, 'Enviado em 29/12/2026, 22:30')
  const { statuses } = api('GET', `spaces/${espaco}`, q, {}) as any
  assert.equal(a.status_id, statuses[0].id)
  const tudo = JSON.stringify([cards(), db.prepare('SELECT * FROM settings').all(), db.prepare('SELECT * FROM writes').all()])
  assert.doesNotMatch(tudo, /Secreto|example\.com|Navegador/)
})

test('não repete, nem depois de excluir o card, e o novo do mesmo dia entra', async () => {
  await fluxio.run()
  api('DELETE', `tasks/${cards()[0].id}`, q, {})
  assert.equal(await createFeedback(db, SOURCES.fluxio, { url, token: TOKEN, spaceId: espaco }).run(), 0)
  assert.equal(pedidos[1]!.url, '/v1/admin/feedback?since=2026-12-29')
  assert.equal(cards().length, 1)
  ;(resposta as any).items.unshift(feedback(3, '2026-12-30T01:31:00+00:00', 'Mais um'))
  assert.equal(await fluxio.run(), 1)
  resposta = { items: [] }
  assert.equal(await fluxio.run(), 0)
  assert.equal(cards().length, 2)
})

test('falha não marca nada como visto: a rodada seguinte recupera', async () => {
  const boa = resposta
  for (const [s, r] of [[404, boa], [500, boa], [302, boa], [200, 'não é JSON'], [200, {}], [200, { items: [{ feedback_id: 'x' }] }]] as const) {
    status = s
    resposta = r
    await assert.rejects(fluxio.run())
  }
  assert.equal(pedidos.length, 6, 'o redirecionamento não é seguido')
  status = 200
  resposta = boa
  await assert.rejects(createFeedback(db, SOURCES.fluxio, { url, token: TOKEN, spaceId: 999 }).run())
  assert.equal(settings(db).get('fluxio'), null)
  assert.equal(await fluxio.run(), 2)
})

test('queda entre criar o card e anotar que ele foi visto não duplica', async () => {
  await fluxio.run()
  settings(db).set('fluxio', null)
  await fluxio.run()
  assert.equal(cards().length, 2)
})

test('configuração: desligado sem variáveis, avisa se estiver pela metade', () => {
  const inteira = { FLUXIO_URL: 'https://fluxio.example/', FLUXIO_TOKEN: TOKEN, FLUXIO_SPACE_ID: '3' }
  assert.equal(feedbackConfig(SOURCES.fluxio, {}), null)
  assert.deepEqual(feedbackConfig(SOURCES.fluxio, inteira), { url: 'https://fluxio.example', token: TOKEN, spaceId: 3 })
  for (const ruim of [{ FLUXIO_TOKEN: '' }, { FLUXIO_SPACE_ID: 'abc' }, { FLUXIO_SPACE_ID: '0' }, { FLUXIO_URL: 'fluxio.example' }]) {
    const r = feedbackConfig(SOURCES.fluxio, { ...inteira, ...ruim })
    assert.equal(typeof r, 'string')
    assert.ok(!(r as string).includes(TOKEN))
  }
})

test('Ai Planner: o card traz categoria, texto, tela, e-mail e data', async () => {
  resposta = {
    items: [
      feedback(3, '2026-12-30T19:00:00.000Z', '😀'.repeat(5000), { category: 'outro', page: 'hoje' }),
      feedback(2, '2026-12-30T18:00:00.000Z', '', { category: 'elogio', page: '' }),
      feedback(1, '2026-12-30T17:05:00.000Z', 'Não entendi o saldo\nda semana', { category: 'dificuldade', page: 'semana' }),
    ],
  }
  const planner = createFeedback(db, SOURCES.aiplanner, { url, token: TOKEN, spaceId: espaco })
  assert.equal(await planner.run(), 3)
  const [a, b, c] = cards()
  assert.equal(a.title, 'Dificuldade: Não entendi o saldo')
  assert.equal(a.description, 'da semana\n\nTela: `semana`\nEnviado por psi@example.com em 30/12/2026, 14:05')
  assert.equal(b.title, 'Elogio: (sem texto)')
  assert.equal(b.description, 'Enviado por psi@example.com em 30/12/2026, 15:00')
  assert.match(c.title, /^Outro: 😀/)
  assert.ok(c.description.endsWith('…\n\nTela: `hoje`\nEnviado por psi@example.com em 30/12/2026, 16:00'), 'o texto maior que o card é cortado, não o resto')
  assert.doesNotMatch(JSON.stringify(cards()), /Secreto|Navegador/)
  resposta = { items: [feedback(4, '2026-12-30T20:00:00.000Z', 'x', { user_email: null })] }
  await assert.rejects(planner.run(), /formato inesperado/)
})

test('as duas origens não se misturam, nem com o mesmo id', async () => {
  const planner = createFeedback(db, SOURCES.aiplanner, { url, token: TOKEN, spaceId: espaco })
  assert.equal(await fluxio.run(), 2)
  assert.equal(await planner.run(), 2)
  assert.equal(await fluxio.run(), 0)
  assert.equal(await planner.run(), 0)
  assert.equal(cards().length, 4)
  const env = { AIPLANNER_URL: 'https://planner.example/api', AIPLANNER_TOKEN: TOKEN, AIPLANNER_SPACE_ID: '8' }
  assert.deepEqual(feedbackConfig(SOURCES.aiplanner, env), { url: 'https://planner.example/api', token: TOKEN, spaceId: 8 })
  assert.equal(feedbackConfig(SOURCES.fluxio, env), null)
})
