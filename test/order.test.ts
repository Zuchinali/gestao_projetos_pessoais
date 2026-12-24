import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import { moveBefore, putBack, seen } from '../src/order.ts'

test('200 arrastes ao acaso: a tela e o servidor terminam com a mesma ordem', () => {
  const api = createApi(openDb(':memory:'))
  const chamar = (method: string, path: string, body = {}) => api(method, path, new URLSearchParams(), body) as any
  const espaco = chamar('POST', 'spaces', { name: 'Ordem', color: '#2f6fde', icon: '' })
  const colunas: number[] = chamar('GET', `spaces/${espaco.id}`).statuses.map((s: any) => s.id)
  for (let i = 0; i < 12; i++) chamar('POST', 'tasks', { space_id: espaco.id, status_id: colunas[i % 3], title: `t${i}` })

  // Gerador congruente linear com semente fixa: os mesmos 200 arrastes em toda execução.
  let semente = 20261224
  const sorteio = (n: number) => Math.floor(((semente = (Math.imul(semente, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n)

  type Cartao = { id: number; status_id: number }
  const naColuna = (lista: Cartao[], coluna: number) => lista.filter((t) => t.status_id === coluna).map((t) => t.id)
  let tela: Cartao[] = chamar('GET', `spaces/${espaco.id}`).tasks
  for (let i = 1; i <= 200; i++) {
    const id = tela[sorteio(tela.length)]!.id
    const coluna = colunas[sorteio(colunas.length)]!
    // Como no Quadro: solta antes de outra tarefa da coluna de destino, ou no fim dela.
    const vizinhas = naColuna(tela, coluna).filter((x) => x !== id)
    const antes = vizinhas[sorteio(vizinhas.length + 1)] ?? null
    tela = moveBefore(tela, id, antes, { status_id: coluna })
    chamar('POST', `tasks/${id}/move`, { status_id: coluna, before_id: antes })

    const servidor: Cartao[] = chamar('GET', `spaces/${espaco.id}`).tasks
    for (const c of colunas) assert.deepEqual(naColuna(tela, c), naColuna(servidor, c), `arraste ${i}: tarefa ${id} para antes de ${antes}`)
  }
})

test('desfazer várias exclusões, em qualquer ordem, devolve a lista como era', () => {
  const mesma = (x: string) => x
  /** Exclui `fora` um a um (como a tela: a ordem de referência cresce a cada exclusão) e desfaz na ordem de `volta`. */
  function vaiEVolta(lista: string[], fora: string[], volta: string[], criadas: string[] = []) {
    let ordem: string[] = []
    let atual = lista
    for (const x of fora) {
      ordem = seen(ordem, atual)
      atual = atual.filter((y) => y !== x)
    }
    atual = [...atual, ...criadas]
    for (const x of volta) atual = putBack(atual, x, ordem, mesma)
    return atual.join('')
  }
  // Com o índice da hora da exclusão, o primeiro caso dava BAC.
  assert.equal(vaiEVolta([...'ABC'], ['A', 'B'], ['A', 'B']), 'ABC')
  assert.equal(vaiEVolta([...'ABC'], ['A', 'B'], ['B', 'A']), 'ABC')
  assert.equal(vaiEVolta([...'ABC'], ['C', 'B'], ['C', 'B']), 'ABC')
  assert.equal(vaiEVolta([...'ABCD'], ['C', 'B'], ['C', 'B']), 'ABCD')
  assert.equal(vaiEVolta([...'ABCD'], ['B', 'D', 'A'], ['D', 'A', 'B']), 'ABCD')
  // O que foi criado depois das exclusões continua no fim.
  assert.equal(vaiEVolta([...'ABC'], ['B'], ['B'], ['X']), 'ABCX')
  assert.equal(vaiEVolta([...'ABC'], ['A', 'C'], ['C'], ['X']), 'BCX')
})
