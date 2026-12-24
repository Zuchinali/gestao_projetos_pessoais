import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import { plain } from '../shared/text.ts'

/** Banco novo por teste, falando direto com a API. */
function banco() {
  const api = createApi(openDb(':memory:'))
  const call = (method: string, path: string, body: Record<string, unknown> = {}): any => {
    const [p, q] = path.split('?')
    return api(method, p!, new URLSearchParams(q), body)
  }
  function espaco(name: string) {
    const space_id: number = call('POST', 'spaces', { name, color: '#2f6fde' }).id
    const status_id: number = call('GET', `spaces/${space_id}`).statuses[0].id
    return {
      id: space_id,
      tarefa: (title: string, extra = {}) => call('POST', 'tasks', { space_id, status_id, title, ...extra }),
      doc: (title: string, content = '') => {
        const d = call('POST', 'docs', { space_id, title })
        if (content) call('PATCH', `docs/${d.id}`, { content, rev: 1 })
        return d
      },
      bookmark: (title: string, url: string, description = '') => call('POST', 'bookmarks', { space_id, title, url, description }),
    }
  }
  const buscar = (q: string): any[] => call('GET', `search?q=${encodeURIComponent(q)}`)
  /** Só tipo e título, para comparar ordem e conjunto. */
  const achados = (q: string) => buscar(q).map((h) => `${h.kind}: ${h.title}`)
  return { call, espaco, buscar, achados }
}

test('acha sem acento nem caixa, em tarefas, docs e bookmarks de todos os espaços', () => {
  const { espaco, buscar, achados } = banco()
  const casa = espaco('Casa')
  const trabalho = espaco('Trabalho')
  const t = casa.tarefa('Revisão do ORÇAMENTO')
  trabalho.tarefa('Ligar para o banco', { description: 'pedir o orçamento da reforma' })
  trabalho.tarefa('Etiquetada', { tags: ['orçamento', 'urgente'] })
  trabalho.tarefa('Nada a ver')
  casa.doc('Orçamento 2026')
  trabalho.doc('Ata', 'Falamos do orcamento.')
  casa.bookmark('Planilha de orçamento', 'https://exemplo.com/planilha')
  casa.bookmark('Banco', 'https://exemplo.com/orcamento')
  trabalho.bookmark('Descrito', 'https://exemplo.com/x', 'simulador de ORÇAMENTO')

  const todos = [
    'task: Revisão do ORÇAMENTO', 'doc: Orçamento 2026', 'bookmark: Planilha de orçamento',
    'task: Etiquetada', 'task: Ligar para o banco', 'doc: Ata', 'bookmark: Descrito', 'bookmark: Banco',
  ]
  for (const q of ['orcamento', 'ORÇAMENTO', '  Orçamento ', 'orcam']) assert.deepEqual(achados(q), todos, q)
  assert.deepEqual({ ...buscar('revisao')[0] }, { kind: 'task', id: t.id, space_id: casa.id, space: 'Casa', title: 'Revisão do ORÇAMENTO', snippet: '' })
  assert.deepEqual(buscar('urgente').map((h) => [h.title, h.space, h.snippet]), [['Etiquetada', 'Trabalho', 'orçamento urgente']])
})

test('várias palavras: todas precisam aparecer, no título ou no texto', () => {
  const { espaco, achados } = banco()
  const e = espaco('Casa')
  e.tarefa('Comprar tinta', { description: 'para a parede da sala' })
  e.tarefa('Pintar a sala')
  e.doc('Reforma', 'Lista: tinta, pincel e lona para a sala.')
  assert.deepEqual(achados('tinta sala'), ['task: Comprar tinta', 'doc: Reforma'])
  assert.deepEqual(achados('sala  TINTA'), ['task: Comprar tinta', 'doc: Reforma'], 'a ordem das palavras não importa')
  assert.deepEqual(achados('sala'), ['task: Pintar a sala', 'task: Comprar tinta', 'doc: Reforma'], 'título primeiro, depois texto')
  assert.deepEqual(achados('tinta sala cozinha'), [])
})

test('menos de 2 caracteres devolve lista vazia; busca enorme é recusada; o que está na lixeira não aparece', () => {
  const { call, espaco, achados } = banco()
  const e = espaco('Casa')
  const t = e.tarefa('ab')
  for (const q of ['', ' ', 'a', ' a ']) assert.deepEqual(achados(q), [], JSON.stringify(q))
  assert.deepEqual(call('GET', 'search'), [])
  assert.deepEqual(achados('ab'), ['task: ab'])
  assert.throws(() => achados('x'.repeat(201)), { status: 400 })
  call('DELETE', `tasks/${t.id}`)
  assert.deepEqual(achados('ab'), [])
  assert.throws(() => call('POST', 'search'), { status: 404 })
  assert.throws(() => call('GET', 'search/ab'), { status: 404 })
})

test('no máximo 50 resultados, os de título na frente e os mais novos primeiro', () => {
  const { espaco, buscar } = banco()
  const e = espaco('Casa')
  for (let i = 1; i <= 30; i++) e.tarefa(`nota ${i}`, { description: 'lembrete' })
  for (let i = 1; i <= 30; i++) e.tarefa(`lembrete ${i}`)
  const hits = buscar('lembrete')
  assert.equal(hits.length, 50)
  assert.deepEqual(hits.slice(0, 31).map((h) => h.title), [...Array.from({ length: 30 }, (_, i) => `lembrete ${30 - i}`), 'nota 30'])
})

test('mais de 50 tarefas com a palavra no título não deixam de fora o doc e o bookmark que também a têm', () => {
  const { espaco, achados } = banco()
  const e = espaco('Casa')
  for (let i = 1; i <= 60; i++) e.tarefa(`Relatório ${i}`)
  e.doc('Relatório anual')
  e.bookmark('Modelo de relatório', 'https://exemplo.com/modelo')
  const hits = achados('relatorio')
  assert.equal(hits.length, 50)
  // O corte tira das tarefas mais antigas; a ordem continua tarefas, docs, bookmarks.
  assert.deepEqual(hits.slice(0, 2), ['task: Relatório 60', 'task: Relatório 59'])
  assert.deepEqual(hits.slice(47), ['task: Relatório 13', 'doc: Relatório anual', 'bookmark: Modelo de relatório'])
})

test('trecho: até ~120 caracteres em volta da primeira palavra achada, com os acentos e sem Markdown', () => {
  const { espaco, buscar } = banco()
  const e = espaco('Casa')
  const antes = 'Parágrafo de abertura com várias palavras acentuadas, só para a posição não coincidir com a do texto sem acento. '.repeat(4)
  const depois = ' Depois vem mais texto que não cabe inteiro no trecho, e por isso ele termina com reticências.'.repeat(3)
  e.doc('Ata', `# Reunião\n\n${antes}\n\n- [x] **Decisão**: trocar o [fornecedor de café](https://exemplo.com/cafe) em \`março\`.\n${depois}`)
  e.doc('Curto', '## Título\n\n> citação com *café* e ~~nada~~ mais')
  e.doc('Café no título', 'O texto começa aqui e não fala da bebida.')

  const [titulo, curto, ata] = buscar('cafe').map((h) => h.snippet as string)
  assert.equal(titulo, 'O texto começa aqui e não fala da bebida.', 'achou só no título: começo do texto')
  assert.equal(curto, 'Título citação com café e nada mais')
  assert.match(ata, /^….*Decisão: trocar o fornecedor de café em março\. Depois vem.*…$/)
  assert.ok(ata.length <= 122, `${ata.length} caracteres`)
  assert.ok(!/[#*`\[\]]|https/.test(ata), ata)

  // Duas palavras: o trecho fica em volta da que aparece primeiro no texto.
  assert.match(buscar('reticencias fornecedor')[0].snippet, /fornecedor de café/)
  // Texto colado com acento decomposto (como vem do macOS) é achado e mostrado do mesmo jeito.
  e.tarefa('Decomposta', { description: `${'ação e reação '.repeat(20)}até a estação central`.normalize('NFD') })
  assert.match(buscar('estacao')[0].snippet, /até a estação central$/)
})

test('plain: a mesma função para servidor e tela', () => {
  assert.equal(plain('Revisão do ORÇAMENTO'), 'revisao do orcamento')
  assert.equal(plain('ação'.normalize('NFD')), 'acao')
})
