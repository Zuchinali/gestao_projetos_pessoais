import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeList, mergeText } from '../server/api.ts'

// O que a tela espera de quem junta duas edições da mesma tarefa. Mudar uma destas regras exige mudar a tela junto.

test('mergeText: o resultado sempre começa com o meu texto', () => {
  const textos = ['', 'base', 'base\nmais uma linha', 'base e o meu', 'outro texto', '\ncomeça com quebra']
  for (const base of textos) {
    for (const mine of textos) {
      for (const theirs of textos) {
        assert.ok(mergeText(base, mine, theirs).startsWith(mine), JSON.stringify({ base, mine, theirs }))
      }
    }
  }
})

const item = (id: string, title = id, done = false) => ({ id, title, done })

test('mergeList: se ninguém mais mexeu (base igual a theirs), fica a minha lista', () => {
  const base = [item('a'), item('b'), item('c')]
  // Editei "a", excluí "b", marquei "c" e criei "d".
  const mine = [item('a', 'a editado'), item('c', 'c', true), item('d')]
  assert.deepEqual(mergeList(base, mine, base), mine)
  assert.deepEqual(mergeList(base, [], base), [])
  assert.deepEqual(mergeList([], mine, []), mine)
})

test('mergeList: excluir vence editar, de qualquer um dos lados', () => {
  const base = [item('a'), item('b')]
  // Eu excluí "a" e o outro aparelho editou "a".
  assert.deepEqual(mergeList(base, [item('b')], [item('a', 'editado lá'), item('b')]), [item('b')])
  // O outro aparelho excluiu "a" e eu editei "a".
  assert.deepEqual(mergeList(base, [item('a', 'editado aqui'), item('b')], [item('b')]), [item('b')])
})
