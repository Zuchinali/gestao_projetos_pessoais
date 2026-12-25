import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, mock, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openDb } from '../server/db.ts'

// A fila de gravações da tela (src/api.ts) contra o servidor de verdade, com um navegador de mentira em volta:
// rede que falha quando o teste manda, localStorage em memória e relógio parado.
type Api = typeof import('../src/api.ts')

const SENHA = 'senha-de-teste'
const servidor = createApp({ db: openDb(':memory:'), password: SENHA, dist: 'dist' })
const rede = globalThis.fetch
let base = ''
let cookie = ''

/** 'resposta perdida': o servidor grava, mas a resposta não chega. Número: o servidor (ou o proxy) responde esse erro. */
type Falha = 'sem rede' | 'resposta perdida' | number
type Pedido = { method: string; path: string; key: string | null; body: any; signal: unknown }
const pedidos: Pedido[] = []
let falha: (p: Pedido) => Falha | undefined = () => undefined

globalThis.fetch = async (input, init = {}) => {
  const headers = new Headers(init.headers)
  const pedido: Pedido = {
    method: init.method ?? 'GET',
    path: String(input).slice('/api/'.length),
    key: headers.get('Idempotency-Key'),
    body: init.body ? JSON.parse(String(init.body)) : undefined,
    signal: init.signal,
  }
  pedidos.push(pedido)
  const f = falha(pedido)
  if (f === 'sem rede') throw new TypeError('fetch failed')
  if (typeof f === 'number') return Response.json({ error: 'Falha simulada.' }, { status: f })
  headers.set('cookie', cookie)
  const res = await rede(base + String(input), { ...init, headers })
  if (f === 'resposta perdida') {
    await res.arrayBuffer()
    throw new TypeError('fetch failed')
  }
  return res
}

let cheio = false
let pediuPersistencia = 0
/** Os itens são propriedades do próprio objeto, como no navegador: o código usa Object.keys(localStorage). */
class Armazenamento {
  [chave: string]: unknown
  getItem(k: string) {
    return Object.hasOwn(this, k) ? (this[k] as string) : null
  }
  setItem(k: string, v: string) {
    if (cheio) throw new DOMException('Sem espaço.', 'QuotaExceededError')
    this[k] = String(v)
  }
  removeItem(k: string) {
    delete this[k]
  }
}
// O relógio fica parado do começo ao fim: a espera entre tentativas (1 s, 2 s, ... 15 s) nunca vence sozinha. Quem
// espera também escuta o evento 'online', e é por ele que o teste sabe que a fila parou e a manda tentar de novo.
// Não use tick() nem reset() no meio: o fetch do Node guarda temporizadores deste mesmo relógio e se perde.
mock.timers.enable({ apis: ['setTimeout'] })
const ouvintes: (() => void)[] = []
const fingir = (nome: string, value: unknown) => Object.defineProperty(globalThis, nome, { value, configurable: true, writable: true })
fingir('localStorage', new Armazenamento())
fingir('addEventListener', (tipo: string, f: () => void) => void (tipo === 'online' && ouvintes.push(f)))
fingir('document', { activeElement: null })
fingir('navigator', { storage: { persist: async () => (pediuPersistencia++, true) } })

const guardadas = () => Object.keys(localStorage).filter((k) => k.startsWith('gravacao:'))

let abas = 0
/**
 * Uma aba recém-aberta: outra cópia do módulo sobre o mesmo localStorage. A aba anterior fica para sempre onde
 * estava, então só "feche" uma aba parada à espera da conexão (ou da senha), nunca com pedido em viagem.
 */
async function abrirAba(): Promise<Api> {
  ouvintes.length = pedidos.length = pediuPersistencia = 0
  cheio = false
  falha = () => undefined
  return import(`../src/api.ts?n=${++abas}`)
}

/** Deixa a rede de verdade e as promessas andarem até a condição valer. */
async function ate(cond: () => boolean) {
  for (const fim = performance.now() + 5000; !cond(); ) {
    assert.ok(performance.now() < fim, 'o que o teste esperava não aconteceu')
    await new Promise((r) => setImmediate(r))
  }
}
/** Espera a fila parar por falta de conexão e avisa que a conexão voltou: ela tenta de novo. */
async function proximaTentativa() {
  await ate(() => ouvintes.length > 0)
  for (const avisar of ouvintes.splice(0)) avisar()
}

/** Fala com o servidor por fora da fila: prepara o cenário e confere o que ficou gravado. */
async function direto(method: string, path: string, body?: unknown) {
  const res = await rede(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return (await res.json()) as any
}
async function novoEspaco() {
  const espaco = await direto('POST', 'spaces', { name: 'Fila', color: '#2f6fde', icon: '' })
  const { statuses } = await direto('GET', `spaces/${espaco.id}`)
  const nova = (title: string) => ({ space_id: espaco.id, status_id: statuses[0].id, title })
  return {
    nova,
    tarefa: (title: string) => direto('POST', 'tasks', nova(title)),
    doc: () => direto('POST', 'docs', { space_id: espaco.id, title: 'Doc' }),
    titulos: async () => (await direto('GET', `spaces/${espaco.id}`)).tasks.map((t: any) => t.title),
  }
}
/** O que a tela faz ao salvar um doc: manda a versão que conhece e adota a que o servidor devolve. */
function editor(api: Api, id: number, rev: number) {
  return (patch: Record<string, unknown>) =>
    api.write<{ rev: number }>('PATCH', `docs/${id}`, () => ({ ...patch, rev })).then((doc) => {
      rev = doc.rev
      return doc
    })
}
/** Retoma o que a aba anterior deixou guardado e devolve o que o servidor recusou. */
async function retomar(api: Api) {
  const recusadas: { path: string; status: number }[] = []
  api.resumeWrites((item, err) => recusadas.push({ path: item.path, status: (err as { status: number }).status }))
  await api.writesIdle()
  await new Promise((r) => setImmediate(r)) // o aviso de recusa chega logo depois de a fila esvaziar
  return recusadas
}

// Fila travada tem de virar teste que falha, não execução que nunca termina.
const teste = (nome: string, fn: () => Promise<void>) => test(nome, { timeout: 20_000 }, fn)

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
// Um teste que falha no meio não deixa gravação guardada para o seguinte.
beforeEach(() => [...guardadas(), 'saindo'].forEach((k) => localStorage.removeItem(k)))
after(() => {
  mock.timers.reset()
  servidor.close()
  servidor.closeAllConnections()
})

teste('a ordem das gravações é mantida, mesmo com a rede caindo no meio', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  // Caem a primeira tentativa de "a" e a primeira de "c".
  falha = () => ([1, 4].includes(pedidos.length) ? 'sem rede' : undefined)
  for (const title of ['a', 'b', 'c', 'd', 'e']) void api.write('POST', 'tasks', () => nova(title))
  await proximaTentativa()
  assert.equal(api.getNet().offline, true)
  await proximaTentativa()
  await api.writesIdle()

  assert.deepEqual(await titulos(), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(pedidos.map((p) => p.body.title), ['a', 'a', 'b', 'c', 'c', 'd', 'e'])
  assert.equal(new Set(pedidos.map((p) => p.key)).size, 5, 'cada gravação tem a sua chave, e a nova tentativa repete a mesma')
  assert.ok(pedidos.every((p) => p.signal instanceof AbortSignal), 'todo pedido tem prazo')
  assert.equal(api.getNet().offline, false)
  assert.deepEqual(guardadas(), [])
})

teste('resposta perdida não duplica a tarefa: a nova tentativa leva a mesma chave', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  falha = () => (pedidos.length === 1 ? 'resposta perdida' : undefined)
  const criada = api.write<{ id: number }>('POST', 'tasks', () => nova('uma só'))
  await proximaTentativa()
  const tarefa = await criada

  assert.deepEqual(await titulos(), ['uma só'])
  assert.equal(pedidos.length, 2)
  assert.ok(pedidos[0]!.key)
  assert.equal(pedidos[0]!.key, pedidos[1]!.key)
  assert.equal(typeof tarefa.id, 'number')
})

teste('erro passageiro do servidor ou do proxy (429, 503, 522) tenta de novo com a mesma chave', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  const erros = [429, 503, 522]
  falha = () => erros.shift()
  const criada = api.write('POST', 'tasks', () => nova('insistente'))
  for (let i = 0; i < 3; i++) await proximaTentativa()
  await criada

  assert.deepEqual(await titulos(), ['insistente'])
  assert.equal(pedidos.length, 4)
  assert.equal(new Set(pedidos.map((p) => p.key)).size, 1)
})

teste('fechar a aba sem conexão e reabrir envia tudo, na ordem', async () => {
  const antiga = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  falha = () => 'sem rede'
  for (const title of ['a', 'b', 'c']) void antiga.write('POST', 'tasks', () => nova(title))
  await ate(() => ouvintes.length > 0)
  assert.equal(guardadas().length, 3)

  assert.deepEqual(await retomar(await abrirAba()), [])
  assert.deepEqual(await titulos(), ['a', 'b', 'c'])
  assert.deepEqual(guardadas(), [])
})

teste('três gravações seguidas do mesmo doc encadeiam a versão', async () => {
  const api = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const tarefa = await espaco.tarefa('no meio')
  const salvar = editor(api, doc.id, doc.rev)
  // Uma gravação de outra coisa no meio: cada gravação do doc vai sozinha, em vez de se juntar à anterior.
  const outra = () => void api.write('PATCH', `tasks/${tarefa.id}`, () => ({ priority: 1 }))
  void salvar({ content: 'um' })
  outra()
  void salvar({ content: 'dois' })
  outra()
  assert.equal((await salvar({ content: 'três' })).rev, 4)
  assert.equal((await direto('GET', `docs/${doc.id}`)).content, 'três')
})

teste('fechar a aba no meio de três gravações do mesmo doc não vira conflito falso ao reabrir', async () => {
  const antiga = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const tarefa = await espaco.tarefa('no meio')
  const salvar = editor(antiga, doc.id, doc.rev)
  const outra = () => void antiga.write('PATCH', `tasks/${tarefa.id}`, () => ({ priority: 1 }))
  // A primeira entra (rev 2). A segunda sai já com a rev 2, o servidor grava (rev 3), a resposta se perde e a aba
  // fecha. A terceira ficou guardada desde o começo, quando a tela ainda conhecia a rev 1.
  falha = (p) => (p.body?.content === 'dois' ? 'resposta perdida' : undefined)
  void salvar({ content: 'um' })
  outra()
  void salvar({ content: 'dois' })
  outra()
  void salvar({ content: 'três' })
  await ate(() => ouvintes.length > 0)

  assert.deepEqual(await retomar(await abrirAba()), [])
  const final = await direto('GET', `docs/${doc.id}`)
  assert.equal(final.content, 'três')
  assert.equal(final.rev, 4)
})

teste('três gravações do mesmo doc feitas sem conexão encadeiam a versão, mesmo fechando a aba de novo na retomada', async () => {
  const primeira = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const tarefa = await espaco.tarefa('no meio')
  const salvar = editor(primeira, doc.id, doc.rev)
  const outra = () => void primeira.write('PATCH', `tasks/${tarefa.id}`, () => ({ priority: 1 }))
  falha = () => 'sem rede'
  void salvar({ content: 'um' })
  outra()
  void salvar({ content: 'dois' })
  outra()
  void salvar({ content: 'três' })
  await ate(() => ouvintes.length > 0)

  // A segunda aba retoma, grava "um", perde a resposta de "dois" e é fechada.
  const segunda = await abrirAba()
  falha = (p) => (p.body?.content === 'dois' ? 'resposta perdida' : undefined)
  segunda.resumeWrites(() => assert.fail('nada devia ser recusado'))
  await ate(() => ouvintes.length > 0)

  assert.deepEqual(await retomar(await abrirAba()), [])
  const final = await direto('GET', `docs/${doc.id}`)
  assert.equal(final.content, 'três')
  assert.equal(final.rev, 4)
  assert.deepEqual(guardadas(), [])
})

teste('gravação do mesmo doc que espera atrás de outra fica guardada no aparelho já com a versão nova', async () => {
  const antiga = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const tarefa = await espaco.tarefa('no meio')
  const salvar = editor(antiga, doc.id, doc.rev)
  // "um" entra (rev 2); a gravação da tarefa cai sem conexão; "dois" espera a vez, guardada desde quando a tela só
  // conhecia a rev 1. A aba fecha aí: o que decide na retomada é o que ficou guardado no aparelho.
  falha = (p) => (p.path.startsWith('tasks/') ? 'sem rede' : undefined)
  void salvar({ content: 'um' })
  void antiga.write('PATCH', `tasks/${tarefa.id}`, () => ({ priority: 1 }))
  void salvar({ content: 'dois' })
  await ate(() => ouvintes.length > 0)

  assert.deepEqual(await retomar(await abrirAba()), [])
  assert.equal((await direto('GET', `docs/${doc.id}`)).content, 'dois')
})

teste('o que se juntou numa gravação sem conexão sobrevive a fechar a aba', async () => {
  const antiga = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const gravar = (patch: Record<string, unknown>) =>
    antiga.write('PATCH', `docs/${doc.id}`, () => ({ ...patch, rev: doc.rev })).catch(() => {})
  falha = () => 'sem rede'
  void gravar({ content: 'um' })
  await ate(() => ouvintes.length > 0)
  void gravar({ title: 'T' })
  void gravar({ content: 'dois' })
  void gravar({ content: 'três' })

  assert.deepEqual(await retomar(await abrirAba()), [])
  const final = await direto('GET', `docs/${doc.id}`)
  assert.deepEqual([final.title, final.content], ['T', 'três'])
})

teste('texto que entra numa gravação já retomada por outra aba vira conflito à vista, não some', async () => {
  const a = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const salvar = editor(a, doc.id, doc.rev)
  falha = () => 'sem rede'
  void salvar({ content: 'um' }).catch(() => {})
  await ate(() => ouvintes.length > 0)
  const espera = salvar({ content: 'dois' })
  const ouvintesDeA = ouvintes.splice(0)

  // A aba B abre, retoma o que A guardou e envia tudo. A continua aberta, esperando a conexão.
  assert.deepEqual(await retomar(await abrirAba()), [])
  assert.equal((await direto('GET', `docs/${doc.id}`)).content, 'dois')

  // Em A você continua digitando: o texto entra na gravação que esperava. Com a chave antiga, o servidor devolveria
  // a resposta guardada e o texto novo sumiria com a tela dizendo "salvo".
  void salvar({ content: 'dois e mais um parágrafo' }).catch(() => {})
  for (const avisar of ouvintesDeA) avisar()
  await assert.rejects(espera, (err: { status: number }) => err.status === 409)
})

teste('gravações do mesmo doc que ainda não saíram viram uma só, sem perder título nem texto', async () => {
  const api = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  const tarefa = await espaco.tarefa('não é doc')
  let rev: number = doc.rev
  const gravar = (patch: Record<string, unknown>) =>
    api.write<{ rev: number }>('PATCH', `docs/${doc.id}`, () => ({ ...patch, rev }))
  falha = () => 'sem rede'
  void gravar({ content: 'um' }).then((d) => (rev = d.rev))
  await ate(() => ouvintes.length > 0) // a primeira já saiu (e caiu): essa não muda mais
  const titulo = gravar({ title: 'Título novo' })
  assert.equal(gravar({ content: 'dois' }), titulo, 'devolve a promessa da gravação em que entrou')
  assert.equal(gravar({ content: 'três' }), titulo)
  assert.equal(api.pendingWrites(), 2)
  assert.equal(guardadas().length, 2)
  // Só doc se junta: duas mudanças na mesma tarefa continuam sendo duas gravações.
  const mudar = () => api.write('PATCH', `tasks/${tarefa.id}`, () => ({ priority: 2 }))
  assert.notEqual(mudar(), mudar())

  falha = () => undefined
  await proximaTentativa()
  await api.writesIdle()
  assert.equal(pedidos.filter((p) => p.path === `docs/${doc.id}`).length, 3, 'a que caiu, ela de novo e a que juntou as outras três')
  const final = await direto('GET', `docs/${doc.id}`)
  assert.deepEqual([final.title, final.content, final.rev], ['Título novo', 'três', 3])
})

teste('gravação para item excluído (404) é recusada sem travar a fila', async () => {
  const api = await abrirAba()
  const { nova, tarefa, titulos } = await novoEspaco()
  const excluida = await tarefa('excluída')
  await direto('DELETE', `tasks/${excluida.id}`)
  const recusada = api.write('PATCH', `tasks/${excluida.id}`, () => ({ title: 'tarde demais' }))
  const seguinte = api.write('POST', 'tasks', () => nova('depois'))
  await assert.rejects(recusada, (err) => err instanceof api.ApiError && err.status === 404)
  await seguinte

  assert.deepEqual(await titulos(), ['depois'])
  assert.equal(api.pendingWrites(), 0)
  assert.deepEqual(guardadas(), [])
})

teste('gravação guardada sem conexão para item que foi excluído depois: avisa e segue com as outras', async () => {
  const antiga = await abrirAba()
  const { nova, tarefa, titulos } = await novoEspaco()
  const excluida = await tarefa('excluída')
  falha = () => 'sem rede'
  void antiga.write('PATCH', `tasks/${excluida.id}`, () => ({ title: 'tarde demais' }))
  void antiga.write('POST', 'tasks', () => nova('depois'))
  await ate(() => ouvintes.length > 0)
  await direto('DELETE', `tasks/${excluida.id}`)

  assert.deepEqual(await retomar(await abrirAba()), [{ path: `tasks/${excluida.id}`, status: 404 }])
  assert.deepEqual(await titulos(), ['depois'])
  assert.deepEqual(guardadas(), [])
})

teste('sessão vencida (401) espera a senha e continua de onde parou', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  falha = (p) => (p.path === 'login' ? undefined : 401)
  const criada = api.write('POST', 'tasks', () => nova('depois da senha'))
  await ate(() => api.getNet().locked)
  assert.equal(await api.login('errada'), 'Senha incorreta.')
  assert.equal(api.getNet().locked, true)
  assert.deepEqual(await titulos(), [])

  falha = () => undefined
  assert.equal(await api.login(SENHA), null)
  await criada
  assert.equal(api.getNet().locked, false)
  assert.deepEqual(await titulos(), ['depois da senha'])
})

teste('armazenamento cheio liga o aviso até a fila esvaziar, e a gravação vale enquanto a aba está aberta', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  assert.equal(api.getNet().full, false)
  cheio = true
  const criada = api.write('POST', 'tasks', () => nova('sem espaço'))
  assert.equal(api.getNet().full, true)
  assert.deepEqual(guardadas(), [])

  cheio = false
  const outra = api.write('POST', 'tasks', () => nova('com espaço'))
  assert.equal(api.getNet().full, true, 'o aviso não some enquanto a que não coube estiver na fila')
  await Promise.all([criada, outra])
  assert.equal(api.getNet().full, false)
  assert.deepEqual(await titulos(), ['sem espaço', 'com espaço'])
  assert.equal(pediuPersistencia, 1, 'pede ao navegador para não apagar o que está guardado, uma vez só')
})

teste('doc reaberto pelo texto guardado, com a gravação de antes ainda na fila: a edição seguinte não vira conflito falso', async () => {
  const antiga = await abrirAba()
  const espaco = await novoEspaco()
  const doc = await espaco.doc()
  falha = () => 'sem rede'
  void antiga.write('PATCH', `docs/${doc.id}`, () => ({ content: 'um', rev: doc.rev })).catch(() => {})
  await ate(() => ouvintes.length > 0)

  // A aba nova retoma a gravação e abre o doc pelo que ficou guardado no aparelho: a tela só conhece a versão de antes
  // da retomada, e é com ela que salva o que você digita em seguida.
  const nova = await abrirAba()
  falha = () => 'sem rede'
  nova.resumeWrites(() => assert.fail('nada devia ser recusado'))
  const salva = nova.write<{ rev: number }>('PATCH', `docs/${doc.id}`, () => ({ content: 'um e dois', rev: doc.rev }))
  await ate(() => ouvintes.length > 0)
  falha = () => undefined
  await proximaTentativa()

  assert.equal((await salva).rev, doc.rev + 2)
  assert.equal((await direto('GET', `docs/${doc.id}`)).content, 'um e dois')
  assert.deepEqual(guardadas(), [])
})

const caminhos = () => pedidos.map((p) => `${p.method} ${p.path}`)

teste('sair com conexão: apaga o que o aparelho guardou das leituras e recarrega', async () => {
  const api = await abrirAba()
  const idas: string[] = []
  fingir('location', { assign: (url: string) => void idas.push(url) })
  api.keepRead('spaces', '[]')
  assert.equal(await api.lastRead('spaces'), '[]')

  assert.equal(await api.logout(), true)
  assert.deepEqual(caminhos(), ['POST logout'])
  assert.equal(await api.lastRead('spaces'), undefined)
  assert.deepEqual(idas, ['/'])
})

/** Segura os pedidos que casam com `lento` até `soltar()`, e entrega o prazo de 8 s do "Sair" para o teste vencer na hora que quiser. */
function redeLenta(lento: (caminho: string) => boolean) {
  const [fetchDeAntes, relogio] = [globalThis.fetch, globalThis.setTimeout]
  let soltar = () => {}
  let vencerPrazo = () => {}
  globalThis.fetch = async (input, init) => {
    if (lento(String(input))) await new Promise<void>((r) => (soltar = r))
    return fetchDeAntes(input, init)
  }
  fingir('setTimeout', (f: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    ms === 8000 ? void (vencerPrazo = () => f(...args)) : relogio(f, ms, ...args))
  const desfazer = () => {
    globalThis.fetch = fetchDeAntes
    fingir('setTimeout', relogio)
  }
  return { soltar: () => soltar(), vencerPrazo: () => vencerPrazo(), desfazer }
}

teste('sair desistiu aos 8 s com a fila ainda enviando: o pedido de sair não sai depois, e a sessão continua', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  const idas: string[] = []
  fingir('location', { assign: (url: string) => void idas.push(url) })
  const lenta = redeLenta((caminho) => caminho.endsWith('/tasks'))
  try {
    const gravada = api.write('POST', 'tasks', () => nova('em rede lenta'))
    const saiu = api.logout()
    await new Promise((r) => setImmediate(r))
    lenta.vencerPrazo()
    assert.equal(await saiu, false, 'quem chamou pergunta "Sair sem conexão?"')

    // A pessoa escolhe "Cancelar" e continua trabalhando; a gravação lenta enfim termina.
    lenta.soltar()
    await gravada
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    assert.deepEqual(await titulos(), ['em rede lenta'])
    assert.deepEqual(caminhos(), ['POST tasks'], 'nenhum POST logout por trás')
    assert.deepEqual(idas, [])
  } finally {
    lenta.desfazer()
  }
})

teste('sair desistiu aos 8 s com o pedido já a caminho: se o servidor encerrou a sessão, a saída termina ali', async () => {
  const api = await abrirAba()
  const idas: string[] = []
  fingir('location', { assign: (url: string) => void idas.push(url) })
  api.keepRead('spaces', '[]')
  const lenta = redeLenta((caminho) => caminho.endsWith('/logout'))
  try {
    const saiu = api.logout()
    await new Promise((r) => setImmediate(r))
    lenta.vencerPrazo()
    assert.equal(await saiu, false)
    assert.deepEqual(idas, [])

    lenta.soltar()
    await ate(() => idas.length > 0)
    assert.deepEqual(idas, ['/'], 'a tela de senha entra, em vez de a tela ficar aberta com a sessão morta')
    assert.equal(await api.lastRead('spaces'), undefined)
  } finally {
    lenta.desfazer()
  }
})

teste('sair sem conexão: nada é descartado; a fila sai quando a conexão volta, e só depois a sessão é encerrada', async () => {
  const antiga = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  falha = () => 'sem rede'
  void antiga.write('POST', 'tasks', () => nova('feita sem conexão'))
  await ate(() => ouvintes.length > 0)
  antiga.keepRead('spaces', '[]')

  assert.equal(await antiga.logout(), false, 'sem conexão não sai sozinho: quem chamou pergunta antes')
  assert.equal(antiga.getNet().locked, false)
  assert.equal(antiga.getNet().pending, 1, 'é o número que a pergunta mostra')
  antiga.leaveLater()
  assert.equal(antiga.getNet().locked, true, 'a tela de senha entra já')
  assert.equal(await antiga.lastRead('spaces'), undefined)
  assert.equal(guardadas().length, 1, 'a gravação continua guardada no aparelho')

  // O app é fechado e reaberto ainda sem conexão: continua na tela de senha, com a fila à espera.
  const reaberta = await abrirAba()
  falha = () => 'sem rede'
  reaberta.resumeWrites(() => assert.fail('nada devia ser recusado'))
  assert.equal(reaberta.getNet().locked, true)
  await ate(() => ouvintes.length > 0)
  assert.deepEqual(await titulos(), [])

  falha = () => undefined
  await proximaTentativa()
  await ate(() => localStorage.getItem('saindo') === null)
  assert.deepEqual(await titulos(), ['feita sem conexão'])
  assert.deepEqual(caminhos(), ['POST tasks', 'POST tasks', 'POST logout'])
  assert.equal(reaberta.getNet().locked, true, 'para entrar de novo, a senha')
  assert.deepEqual(guardadas(), [])
})

teste('entrar de novo cancela o "sair" pedido sem conexão: a fila sai e a sessão continua', async () => {
  const api = await abrirAba()
  const { nova, titulos } = await novoEspaco()
  falha = () => 'sem rede'
  void api.write('POST', 'tasks', () => nova('antes de desistir de sair'))
  await ate(() => ouvintes.length > 0)
  api.leaveLater()
  assert.equal(localStorage.getItem('saindo'), '1')

  falha = () => undefined
  assert.equal(await api.login(SENHA), null)
  assert.equal(api.getNet().locked, false)
  assert.equal(localStorage.getItem('saindo'), null)
  await proximaTentativa()
  await api.writesIdle()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(await titulos(), ['antes de desistir de sair'])
  assert.ok(!caminhos().includes('POST logout'))
})
