import assert from 'node:assert/strict'
import { test } from 'node:test'

// O roteador se registra em `window` ao carregar; aqui só interessam as contas dele.
const fingir = (nome: string, value: unknown) => Object.defineProperty(globalThis, nome, { value, configurable: true, writable: true })
fingir('addEventListener', () => {})
// O histórico do navegador, só com o que go() e closeItem() usam: uma pilha de endereços e a posição nela.
let pilha = [{ state: null as unknown, url: '' }]
let onde = 0
const visitar = (url: string) => {
  pilha = [{ state: null, url }]
  onde = 0
}
const enderecos = () => pilha.map((e) => e.url)
fingir('location', { get hash() { return pilha[onde]!.url } })
fingir('history', {
  get state() { return pilha[onde]!.state },
  pushState(state: unknown, _: string, url: string) { pilha.splice(++onde, Infinity, { state, url }) },
  replaceState(state: unknown, _: string, url: string) { pilha[onde] = { state, url } },
  back() { onde-- },
})
fingir('dispatchEvent', () => true)
fingir('HashChangeEvent', Event)
const { closeItem, go, href, itemRoute, parse, readLaunch } = await import('../src/router.ts')

test('#/lixeira é uma página sem espaço, e o endereço dela ida e volta dá no mesmo', () => {
  assert.deepEqual(parse('#/lixeira'), { page: 'lixeira', spaceId: null, tab: 'quadro', itemId: null })
  assert.equal(href({ page: 'lixeira' }), '#/lixeira')
  assert.equal(href(parse('#/lixeira')), '#/lixeira')
})

test('endereço de espaço continua como era, e página desconhecida não vira página', () => {
  assert.deepEqual(parse('#/e/3/docs/7'), { page: null, spaceId: 3, tab: 'docs', itemId: 7 })
  assert.equal(href(parse('#/e/3/docs/7')), '#/e/3/docs/7')
  assert.deepEqual(parse('#/outra'), { page: null, spaceId: null, tab: 'quadro', itemId: null })
  assert.equal(href({}), '#/')
})

test('cada tipo de item abre no lugar certo: tarefa no quadro, doc nos docs, bookmark na aba', () => {
  assert.equal(href(itemRoute('task', 2, 9)), '#/e/2/quadro/9')
  assert.equal(href(itemRoute('doc', 2, 9)), '#/e/2/docs/9')
  assert.equal(href(itemRoute('bookmark', 2, 9)), '#/e/2/bookmarks')
  assert.equal(href(itemRoute('status', 2, 9)), '#/e/2/quadro')
  assert.equal(href(itemRoute('space', 2, 2)), '#/e/2/quadro')
})

test('fechar o item aberto a partir da própria lista volta no histórico; aberto de outra tela, fica na lista dele', () => {
  // Do quadro: o item sai do histórico, e o Voltar não passa por ele de novo.
  visitar('#/e/2/quadro')
  go({ spaceId: 2, tab: 'quadro', itemId: 9 })
  closeItem(parse(location.hash))
  assert.equal(location.hash, '#/e/2/quadro')
  assert.equal(onde, 0)

  // Da busca, com outro espaço na tela, e do "Abrir" da Lixeira: fechar deixa o quadro do item, não a tela de antes.
  for (const antes of ['#/e/1/docs/4', '#/lixeira']) {
    visitar(antes)
    go(itemRoute('task', 2, 9))
    closeItem(parse(location.hash))
    assert.equal(location.hash, '#/e/2/quadro', antes)
    assert.deepEqual(enderecos(), [antes, '#/e/2/quadro'], 'o Voltar ainda leva à tela de antes')
  }

  // Aberto direto pelo endereço (link, recarregar): não há para onde voltar.
  visitar('#/e/2/gantt/9')
  closeItem(parse(location.hash))
  assert.deepEqual(enderecos(), ['#/e/2/gantt'])
})

test('aberto de fora: o "Compartilhar" vira um texto só, sem repetir partes, e o atalho do ícone vira uma ação', () => {
  const abre = (s: string) => readLaunch(new URL(s, 'https://app.teste'))
  const partilha = (p: Record<string, string>) => abre(`/compartilhar?${new URLSearchParams(p)}`)
  assert.deepEqual(partilha({ title: 'Bolo', text: 'https://a.com' }), { shared: 'Bolo\nhttps://a.com' })
  assert.deepEqual(partilha({ title: 'Bolo', text: 'Bolo https://a.com', url: 'https://a.com' }), { shared: 'Bolo https://a.com' })
  assert.deepEqual(partilha({ text: 'igual', url: 'igual' }), { shared: 'igual' })
  assert.deepEqual(partilha({}), {})
  assert.deepEqual([abre('/?acao=tarefa'), abre('/?acao=apagar'), abre('/')], [{ action: 'tarefa' }, null, null])
})
