import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import { moveBefore } from '../src/order.ts'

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
