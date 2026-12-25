import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test, type TestContext } from 'node:test'
import { createApp } from '../server/app.ts'
import { openDb } from '../server/db.ts'

// O lembrete do dia (src/reminders.ts), o cabeçalho X-Today (src/api.ts), o endereço #/hoje (src/router.ts) e o
// "Desfazer" de uma conclusão (src/store.ts) contra o servidor de verdade, com um navegador de mentira em volta.
// src/ui.tsx tem JSX, que o Node não lê: entra uma cópia só com o que esses módulos usam.
process.env.TZ = 'America/Sao_Paulo'
type Aviso = [texto: string, tipo: string, opcoes: { action: { label: string; run: () => void } }]
const avisos: Aviso[] = []
const guardado = new Map<string, string>()
Object.assign(globalThis, { avisos, guardado })
registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith('/src/ui.tsx')
      ? {
          format: 'module',
          shortCircuit: true,
          source: `
            export const toast = (...a) => void globalThis.avisos.push(a)
            export const copyText = async () => true
            export const remember = (k, v) => void globalThis.guardado.set(k, v)
            export const recall = (k) => globalThis.guardado.get(k) ?? null`,
        }
      : nextLoad(url, context),
})

const fingir = (nome: string, value: unknown) => Object.defineProperty(globalThis, nome, { value, configurable: true, writable: true })
let hash = '#/e/1/quadro'
fingir('location', { get hash() { return hash }, get href() { return `http://localhost/${hash}` } })
fingir('history', { pushState: (_: unknown, __: string, url: string) => void (hash = url) })
fingir('addEventListener', () => {})
fingir('dispatchEvent', () => true)
fingir('HashChangeEvent', Event)
fingir('localStorage', { setItem() {}, removeItem() {} })

const notificacoes: { titulo: string; body: string; tag: string }[] = []
class Notificacao {
  static permission = 'default'
  constructor(titulo: string, { body, tag }: { body: string; tag: string }) {
    notificacoes.push({ titulo, body, tag })
  }
}

const SENHA = 'senha-de-teste'
const servidor = createApp({ db: openDb(':memory:'), password: SENHA, dist: 'dist' })
const rede = globalThis.fetch
let base = ''
let cookie = ''
const cabecalhos: (string | null)[] = []
globalThis.fetch = async (input, init = {}) => {
  const headers = new Headers(init.headers)
  cabecalhos.push(headers.get('X-Today'))
  headers.set('cookie', cookie)
  return rede(base + String(input), { ...init, headers })
}
async function direto(method: string, path: string, body?: unknown) {
  const res = await rede(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return (await res.json()) as any
}
before(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`
  const res = await rede(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: SENHA }),
  })
  cookie = res.headers.get('set-cookie')!.split(';')[0]!
})
after(() => void servidor.close())

const { reminderText, remind, notifyPermission } = await import('../src/reminders.ts')
const { parse, href } = await import('../src/router.ts')
const api = await import('../src/api.ts')
const { uncomplete } = await import('../src/store.ts')

/** Meio-dia no aparelho (São Paulo, 3 horas atrás de UTC). */
const dia = (t: TestContext, d: number) => {
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, d, 15) })
}
beforeEach(() => {
  avisos.length = notificacoes.length = cabecalhos.length = 0
  guardado.clear()
  hash = '#/e/1/quadro'
  Notificacao.permission = 'default'
  fingir('Notification', Notificacao)
  Reflect.deleteProperty(globalThis, 'document')
})

test('o texto do lembrete: singular, plural, e só uma parte quando a outra é zero', () => {
  assert.equal(reminderText(3, 2), '3 atrasadas e 2 para hoje')
  assert.equal(reminderText(1, 1), '1 atrasada e 1 para hoje')
  assert.equal(reminderText(2, 0), '2 atrasadas')
  assert.equal(reminderText(0, 5), '5 para hoje')
  assert.equal(reminderText(0, 0), '')
})

test('o lembrete aparece uma vez por dia neste aparelho, e "Ver" leva à tela Hoje', (t) => {
  dia(t, 24)
  remind(3, 2)
  remind(4, 2)
  assert.deepEqual(avisos.map((a) => a[0]), ['3 atrasadas e 2 para hoje'])
  assert.equal(avisos[0]![2].action.label, 'Ver')
  avisos[0]![2].action.run()
  assert.equal(hash, '#/hoje')
  assert.equal(notificacoes.length, 0, 'sem permissão não há notificação')
  dia(t, 25)
  remind(0, 1)
  assert.equal(avisos.length, 1, 'na própria tela Hoje o aviso não aparece')
  remind(0, 1)
  assert.equal(avisos.length, 1, 'e o dia já contou')
})

test('dia sem nada a avisar conta como avisado: tarefa criada depois não dispara lembrete', (t) => {
  dia(t, 24)
  remind(0, 0)
  remind(0, 1)
  assert.equal(avisos.length, 0)
  dia(t, 25)
  remind(1, 0)
  assert.deepEqual(avisos.map((a) => a[0]), ['1 atrasada'])
})

test('com a permissão, o mesmo texto sai como notificação: uma por dia, sempre com a mesma tag', (t) => {
  dia(t, 24)
  remind(1, 2) // o aviso do dia sai antes de a permissão ser dada
  Notificacao.permission = 'granted'
  remind(1, 2) // "Ativar avisos" chama de novo: a notificação de hoje ainda não saiu
  remind(1, 2)
  assert.deepEqual(notificacoes, [{ titulo: 'Projetos', body: '1 atrasada e 2 para hoje', tag: 'hoje' }])
  assert.equal(avisos.length, 1)
  dia(t, 25) // o dia vira com o app aberto
  remind(2, 0)
  assert.deepEqual(notificacoes.map((n) => [n.body, n.tag]), [['1 atrasada e 2 para hoje', 'hoje'], ['2 atrasadas', 'hoje']])
})

test('navegador sem notificação, ou que recusa criá-la, não derruba o lembrete', (t) => {
  dia(t, 24)
  Reflect.deleteProperty(globalThis, 'Notification')
  remind(1, 0)
  assert.equal(avisos.length, 1)
  guardado.clear()
  dia(t, 25)
  fingir('Notification', class { static permission = 'granted'; constructor() { throw new TypeError('Illegal constructor') } })
  remind(1, 0)
  assert.equal(avisos.length, 2)
})

test('com a aba escondida o aviso na tela espera a volta, sem gastar o dia; a notificação sai assim mesmo', (t) => {
  dia(t, 24)
  Notificacao.permission = 'granted'
  fingir('document', { visibilityState: 'hidden' })
  remind(3, 0)
  assert.equal(avisos.length, 0)
  assert.equal(notificacoes.length, 1)
  fingir('document', { visibilityState: 'visible' })
  remind(3, 0)
  remind(3, 0)
  assert.deepEqual(avisos.map((a) => a[0]), ['3 atrasadas'])
  assert.equal(notificacoes.length, 1)
})

test('outra aba já avisou hoje: a aba aberta desde ontem não repete o aviso nem a notificação', (t) => {
  dia(t, 26) // um dia que a memória desta aba (que não zera entre os testes) ainda não viu
  Notificacao.permission = 'granted'
  remind(1, 0)
  assert.deepEqual([avisos.length, notificacoes.length], [1, 1])
  dia(t, 27)
  for (const chave of ['lembrete', 'lembrete-notificado']) guardado.set(chave, '2026-12-27') // o que a outra aba gravou
  remind(1, 0)
  assert.deepEqual([avisos.length, notificacoes.length], [1, 1])
})

test('no Chrome do Android só há notificação com o service worker no comando da página, e ela sai por ele', async (t) => {
  const antes = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
  const ua = (userAgent: string, serviceWorker?: unknown) => fingir('navigator', { userAgent, ...(serviceWorker ? { serviceWorker } : {}) })
  Notificacao.permission = 'granted'
  try {
    assert.equal(notifyPermission(), 'granted')
    ua(ANDROID) // http pelo IP de casa: sem service worker, `new Notification` lançaria erro
    assert.equal(notifyPermission(), null)
    dia(t, 28)
    remind(2, 1)
    assert.equal(notificacoes.length, 0, 'sem service worker, no Android fica só o aviso na tela')
    ua('Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0')
    assert.equal(notifyPermission(), 'granted')
    ua('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')
    assert.equal(notifyPermission(), 'granted')

    const peloWorker: unknown[] = []
    const registro = {
      active: {},
      showNotification: async (titulo: string, { body, tag, data }: { body: string; tag: string; data: { url: string } }) =>
        void peloWorker.push({ titulo, body, tag, url: data.url }),
    }
    ua(ANDROID, { controller: {}, getRegistration: async () => registro })
    assert.equal(notifyPermission(), 'granted', 'com o service worker, "Ativar avisos" volta a aparecer')
    remind(2, 1) // a notificação de hoje ainda não saiu
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(peloWorker, [{ titulo: 'Projetos', body: '2 atrasadas e 1 para hoje', tag: 'hoje', url: 'http://localhost/#/hoje' }])
    assert.equal(notificacoes.length, 0, 'e não por `new Notification`')
  } finally {
    Object.defineProperty(globalThis, 'navigator', antes)
  }
})

test('toda requisição leva o hoje do aparelho, lido na hora do envio', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 25, 1, 30) }) // 24/12 às 22h30 no aparelho; em UTC já é dia 25
  await api.read('agenda')
  await api.write('POST', 'spaces', () => ({ name: 'Casa', color: '#64748b', icon: '' }))
  dia(t, 25)
  await api.read('agenda')
  assert.deepEqual(cabecalhos, ['2026-12-24', '2026-12-24', '2026-12-25'])
})

test('#/hoje é uma página sem espaço, e o endereço dela ida e volta dá no mesmo', () => {
  assert.deepEqual(parse('#/hoje'), { page: 'hoje', spaceId: null, tab: 'quadro', itemId: null })
  assert.equal(href(parse('#/hoje')), '#/hoje')
  assert.equal(parse('#/lixeira').page, 'lixeira')
})

test('desfazer uma conclusão devolve a tarefa à coluna e à posição de antes', async () => {
  const espaco = await direto('POST', 'spaces', { name: 'Trabalho', color: '#64748b', icon: '' })
  const colunas = (await direto('GET', `spaces/${espaco.id}`)).statuses
  const [fazer, concluido] = [colunas.find((c: any) => !c.done), colunas.find((c: any) => c.done)]
  const criadas = []
  for (const title of ['A', 'B', 'C']) criadas.push(await direto('POST', 'tasks', { space_id: espaco.id, status_id: fazer.id, title }))
  const naColuna = async () =>
    (await direto('GET', `spaces/${espaco.id}`)).tasks.filter((t: any) => t.status_id === fazer.id).map((t: any) => t.title)

  for (const tarefa of criadas) {
    // Como a tela Hoje faz: conclui, e o Desfazer recebe a tarefa como ela estava antes.
    await direto('POST', `tasks/${tarefa.id}/move`, { status_id: concluido.id })
    assert.equal((await naColuna()).length, 2)
    await uncomplete(tarefa)
    assert.deepEqual(await naColuna(), ['A', 'B', 'C'], `a tarefa ${tarefa.title} voltou para o lugar dela`)
  }
})
