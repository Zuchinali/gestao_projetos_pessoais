import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi } from '../server/api.ts'
import { openDb } from '../server/db.ts'

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

/** Banco novo por teste, com um doc vazio, falando direto com a API. */
function banco() {
  const db = openDb(':memory:')
  const api = createApi(db)
  const call = (method: string, path: string, body: Record<string, unknown> = {}, key = ''): any =>
    api(method, path, new URLSearchParams(), body, key)
  const space_id: number = call('POST', 'spaces', { name: 'Casa', color: '#2f6fde' }).id
  const id: number = call('POST', 'docs', { space_id, title: 'Notas' }).id
  let rev = 1
  /** Grava o doc como a tela faz, com o rev da vez. */
  const gravar = (mudanca: Record<string, unknown>) => (rev = call('PATCH', `docs/${id}`, { ...mudanca, rev }).rev as number)
  /** Faz de conta que a última versão foi guardada há `minutos`. */
  const envelhecer = (minutos: number) =>
    db.prepare('UPDATE doc_versions SET saved_at = ? WHERE id = (SELECT max(id) FROM doc_versions)')
      .run(new Date(Date.now() - minutos * 60_000).toISOString())
  /** Os textos guardados, do mais antigo ao mais novo. */
  const guardadas = () => db.prepare('SELECT content FROM doc_versions WHERE doc_id = ? ORDER BY id').all(id).map((v) => v.content)
  return { db, call, space_id, id, gravar, envelhecer, guardadas }
}
const erro = (status: number, message: string) => ({ status, message })

test('guarda a versão anterior na primeira gravação e depois só a cada 10 minutos', () => {
  const { gravar, envelhecer, guardadas } = banco()
  gravar({ content: 'um' })
  assert.deepEqual(guardadas(), [''], 'sem nenhuma versão guardada, guarda a de antes')
  gravar({ content: 'um dois' })
  gravar({ content: 'um dois três' })
  assert.deepEqual(guardadas(), [''], 'a última tem menos de 10 minutos')

  envelhecer(9)
  gravar({ content: 'quatro' })
  assert.deepEqual(guardadas(), [''])
  envelhecer(11)
  gravar({ content: 'cinco' })
  assert.deepEqual(guardadas(), ['', 'quatro'], 'passou de 10 minutos: guarda o que estava antes desta gravação')
  gravar({ content: 'seis' })
  assert.deepEqual(guardadas(), ['', 'quatro'])
})

test('mudar só o título também conta; gravar igual não guarda nada', () => {
  const { db, id, gravar, envelhecer } = banco()
  gravar({ content: 'texto' })
  envelhecer(11)
  gravar({ content: 'texto', title: 'Notas' })
  gravar({})
  assert.equal(db.prepare('SELECT count(*) AS n FROM doc_versions').get()!.n, 1, 'nada mudou: a janela de 10 minutos nem é olhada')
  gravar({ title: 'Diário' })
  const versoes = db.prepare('SELECT doc_id, title, content, saved_at FROM doc_versions ORDER BY id').all()
  assert.deepEqual(versoes.map((v) => [v.doc_id, v.title, v.content]), [[id, 'Notas', ''], [id, 'Notas', 'texto']])
  assert.match(versoes[1]!.saved_at as string, ISO)
})

test('texto que encolhe muito é guardado mesmo dentro dos 10 minutos', () => {
  const { gravar, guardadas } = banco()
  const x = (n: number) => 'x'.repeat(n)
  gravar({ content: x(1000) })
  assert.equal(guardadas().length, 1)
  const casos: [de: number, para: number, guarda: boolean][] = [
    [1000, 750, false], // perdeu 250, mas só 25%
    [1000, 699, true], // perdeu 301: mais de 30% e mais de 200
    [150, 0, false], // perdeu tudo, mas eram só 150 caracteres
    [250, 0, true],
    [1000, 700, false], // exatamente 30% não é "mais de 30%"
    [400, 200, false], // exatamente 200 não é "mais de 200"
    [400, 199, true],
  ]
  for (const [de, para, guarda] of casos) {
    gravar({ content: x(de) }) // o tamanho de partida
    const antes = guardadas().length
    gravar({ content: x(para) })
    assert.equal(guardadas().length - antes, Number(guarda), `${de} -> ${para}`)
    if (guarda) assert.equal(guardadas().at(-1), x(de))
  }
})

test('ficam só as 50 versões mais recentes de cada doc', () => {
  const { db, call, space_id, gravar, envelhecer, guardadas } = banco()
  const vizinho = call('POST', 'docs', { space_id, title: 'Vizinho' })
  call('PATCH', `docs/${vizinho.id}`, { content: 'do vizinho', rev: 1 })
  for (let i = 0; i <= 60; i++) {
    gravar({ content: `texto ${i}` })
    envelhecer(11)
  }
  const textos = guardadas()
  assert.equal(textos.length, 50)
  assert.deepEqual([textos[0], textos.at(-1)], ['texto 10', 'texto 59'])
  assert.equal(db.prepare('SELECT count(*) AS n FROM doc_versions WHERE doc_id = ?').get(vizinho.id)!.n, 1, 'o teto é por doc')
})

test('histórico: lista sem o texto, mostra uma versão e restaura guardando a atual', () => {
  const { call, space_id, id, gravar, envelhecer, guardadas } = banco()
  gravar({ content: 'versão boa, com acentuação' })
  envelhecer(11)
  gravar({ content: 'estraguei', title: 'Ops' })

  const lista = call('GET', `docs/${id}/versions`)
  assert.deepEqual(lista.map((v: any) => [v.title, v.size, v.content]), [['Notas', 26, undefined], ['Notas', 0, undefined]], 'da mais nova à mais antiga')
  assert.deepEqual(Object.keys(lista[0]), ['id', 'title', 'saved_at', 'size'])
  const boa = call('GET', `docs/${id}/versions/${lista[0].id}`)
  assert.deepEqual({ ...boa }, { ...lista[0], content: 'versão boa, com acentuação' })

  const doc = { ...call('POST', `docs/${id}/versions/${boa.id}/restore`, {}, 'k-versao') }
  assert.deepEqual([doc.title, doc.content, doc.rev], ['Notas', 'versão boa, com acentuação', 4])
  assert.deepEqual({ ...call('GET', `docs/${id}`) }, doc)
  assert.deepEqual(guardadas(), ['', 'versão boa, com acentuação', 'estraguei'], 'a que estava no lugar foi para o histórico')
  // Quem ainda tinha o doc de antes recebe o conflito de sempre, em vez de passar por cima da versão restaurada.
  assert.throws(() => call('PATCH', `docs/${id}`, { content: 'por cima', rev: 3 }), erro(409, 'Este doc foi alterado em outro lugar.'))

  // Repetida com a mesma chave, e restaurar o que já é o texto atual: nada muda.
  assert.deepEqual(call('POST', `docs/${id}/versions/${boa.id}/restore`, {}, 'k-versao'), doc)
  assert.deepEqual({ ...call('POST', `docs/${id}/versions/${boa.id}/restore`) }, doc)
  assert.equal(guardadas().length, 3)

  const outro = call('POST', 'docs', { space_id, title: 'Outro' })
  const nada = erro(404, 'Esta versão não existe mais.')
  assert.throws(() => call('GET', `docs/${outro.id}/versions/${boa.id}`), nada, 'versão de outro doc')
  assert.throws(() => call('POST', `docs/${outro.id}/versions/${boa.id}/restore`), nada)
  assert.throws(() => call('GET', `docs/${id}/versions/999999`), nada)
  assert.throws(() => call('GET', 'docs/999999/versions'), erro(404, 'Este item não existe mais.'))
  for (const [m, p] of [['GET', `docs/${id}/versions/x`], ['POST', `docs/${id}/versions`], ['GET', `docs/${id}/versions/1/restore`], ['POST', `docs/${id}/versions/1/restore/x`], ['GET', `tasks/${id}/versions`]] as const) {
    assert.throws(() => call(m, p), erro(404, 'Rota não encontrada.'), `${m} ${p}`)
  }
})
