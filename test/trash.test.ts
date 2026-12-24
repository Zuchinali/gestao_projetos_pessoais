import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi, purgeTrash } from '../server/api.ts'
import { openDb } from '../server/db.ts'

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DIA = 86_400_000

/** Banco novo por teste, falando direto com a API (a mesma função que o servidor HTTP chama). */
function banco() {
  const db = openDb(':memory:')
  const api = createApi(db)
  const call = (method: string, path: string, body: Record<string, unknown> = {}, key = ''): any => {
    const [p, q] = path.split('?')
    return api(method, p!, new URLSearchParams(q), body, key)
  }
  const linhas = (sql: string, ...args: number[]) => db.prepare(sql).all(...args).map((r) => ({ ...r })) as any[]
  const linha = (tabela: string, id: number) => linhas(`SELECT * FROM ${tabela} WHERE id = ?`, id)[0]
  function espaco(name = 'Casa') {
    const { id } = call('POST', 'spaces', { name, color: '#2f6fde' })
    const colunas: number[] = call('GET', `spaces/${id}`).statuses.map((s: any) => s.id)
    return { id: id as number, colunas }
  }
  /** Doc com duas versões no histórico. */
  function docComHistorico(space_id: number) {
    const doc = call('POST', 'docs', { space_id, title: 'Notas' })
    call('PATCH', `docs/${doc.id}`, { content: 'primeira', rev: 1 })
    db.prepare("UPDATE doc_versions SET saved_at = '2020-01-01T00:00:00.000Z'").run()
    call('PATCH', `docs/${doc.id}`, { content: 'segunda', rev: 2 })
    return doc.id as number
  }
  const versoes = (docId: number) => linhas('SELECT title, content, saved_at FROM doc_versions WHERE doc_id = ? ORDER BY id', docId)
  return { db, call, linhas, linha, espaco, docComHistorico, versoes }
}
const erro = (status: number, message: string) => ({ status, message })
const NAO_ESTA = erro(404, 'Este item não está mais na lixeira.')

test('tarefa, doc e bookmark: excluir manda para a lixeira e restaurar devolve igual, com o mesmo id', () => {
  const { call, linha, espaco, docComHistorico, versoes } = banco()
  const { id: space_id, colunas } = espaco()
  const tarefa = call('POST', 'tasks', {
    space_id, status_id: colunas[2], title: 'Pagar a conta', description: 'até sexta', tags: ['casa'],
    subtasks: [{ id: 'a', title: 'boleto', done: true }], due_date: '2026-03-01', priority: 3,
  })
  call('POST', 'tasks', { space_id, status_id: colunas[2], title: 'outra' })
  const docId = docComHistorico(space_id)
  const bookmark = call('POST', 'bookmarks', { space_id, url: 'https://exemplo.com/a', title: 'Exemplo', description: 'd' })
  const historico = versoes(docId)
  assert.equal(historico.length, 2)

  for (const [tabela, kind, id, title] of [
    ['tasks', 'task', tarefa.id, 'Pagar a conta'], ['docs', 'doc', docId, 'Notas'], ['bookmarks', 'bookmark', bookmark.id, 'Exemplo'],
  ] as const) {
    const antes = linha(tabela, id)
    const { trash_id } = call('DELETE', `${tabela}/${id}`)
    assert.equal(linha(tabela, id), undefined)
    const [item, ...resto] = call('GET', 'trash')
    assert.deepEqual({ ...item, deleted_at: '' }, { id: trash_id, kind, space_id, space: 'Casa', title, deleted_at: '' })
    assert.match(item.deleted_at, ISO)
    assert.deepEqual(resto, [])

    assert.deepEqual(call('POST', `trash/${trash_id}/restore`), { kind, space_id, id })
    assert.deepEqual(linha(tabela, id), antes, `${kind} volta igual`)
    assert.deepEqual(call('GET', 'trash'), [])
  }
  assert.deepEqual(versoes(docId), historico, 'o histórico do doc volta junto')
  assert.equal(call('GET', `docs/${docId}`).content, 'segunda')
})

test('coluna: as tarefas vão para a outra coluna e a coluna restaurada volta vazia, no lugar em que estava', () => {
  const { call, espaco } = banco()
  const { id: space_id, colunas } = espaco()
  const [fazer, andamento, feito] = colunas
  const t = call('POST', 'tasks', { space_id, status_id: fazer, title: 'fica na outra' })
  const { trash_id } = call('DELETE', `statuses/${fazer}?move_to=${andamento}`)
  assert.deepEqual(call('GET', 'trash').map((i: any) => [i.kind, i.title]), [['status', 'A fazer']])

  assert.deepEqual(call('POST', `trash/${trash_id}/restore`), { kind: 'status', space_id, id: fazer })
  const { statuses, tasks } = call('GET', `spaces/${space_id}`)
  assert.deepEqual(statuses.map((s: any) => s.id), [fazer, andamento, feito])
  assert.deepEqual(tasks.map((x: any) => [x.id, x.status_id]), [[t.id, andamento]])

  // A do meio, vazia (na tela sai sem pergunta, e o "Desfazer" é a única rede): volta para o meio.
  call('POST', `tasks/${t.id}/move`, { status_id: fazer, before_id: null })
  call('POST', `trash/${call('DELETE', `statuses/${andamento}`).trash_id}/restore`)
  assert.deepEqual(call('GET', `spaces/${space_id}`).statuses.map((s: any) => s.name), ['A fazer', 'Em andamento', 'Concluído'])
})

test('espaço inteiro: vai e volta com tudo, e a lixeira diz quanto havia dentro', () => {
  const { call, linhas, espaco, docComHistorico } = banco()
  const outro = espaco('Outro')
  call('POST', 'tasks', { space_id: outro.id, status_id: outro.colunas[0], title: 'não é daqui' })
  const { id, colunas } = espaco('Trabalho')
  call('POST', 'statuses', { space_id: id, name: 'Revisão', color: '#64748b' })
  for (const [i, title] of ['a', 'b', 'c'].entries()) call('POST', 'tasks', { space_id: id, status_id: colunas[i], title, tags: [title] })
  docComHistorico(id)
  call('POST', 'docs', { space_id: id, title: 'Sem histórico' })
  call('POST', 'bookmarks', { space_id: id, url: 'https://exemplo.com', title: 'Exemplo' })

  const retrato = () => ({
    spaces: linhas('SELECT * FROM spaces ORDER BY id'),
    statuses: linhas('SELECT * FROM statuses ORDER BY id'),
    tasks: linhas('SELECT * FROM tasks ORDER BY id'),
    docs: linhas('SELECT * FROM docs ORDER BY id'),
    bookmarks: linhas('SELECT * FROM bookmarks ORDER BY id'),
    versoes: linhas('SELECT doc_id, title, content, saved_at FROM doc_versions ORDER BY id'),
  })
  const antes = retrato()
  assert.equal(antes.versoes.length, 2)

  const { trash_id } = call('DELETE', `spaces/${id}`)
  const depois = retrato()
  assert.deepEqual(
    Object.values(depois).map((l) => l.length),
    [1, 3, 1, 0, 0, 0],
    'só sobra o outro espaço, e nenhuma versão fica solta',
  )
  const [item] = call('GET', 'trash')
  assert.deepEqual(
    { ...item, deleted_at: '' },
    { id: trash_id, kind: 'space', space_id: id, space: null, title: 'Trabalho', deleted_at: '', counts: { statuses: 4, tasks: 3, docs: 2, bookmarks: 1 } },
  )

  assert.deepEqual(call('POST', `trash/${trash_id}/restore`), { kind: 'space', space_id: id, id })
  assert.deepEqual(retrato(), antes)
  assert.deepEqual(call('GET', 'trash'), [])
})

test('restaurar tarefa cuja coluna foi excluída: fim da primeira coluna não concluída, com a data de conclusão acertada', () => {
  const { call, linha, espaco } = banco()
  const { id: space_id, colunas } = espaco()
  const [fazer, andamento, feito] = colunas
  call('POST', 'tasks', { space_id, status_id: fazer, title: 'já estava' })
  const aberta = call('POST', 'tasks', { space_id, status_id: andamento, title: 'aberta' })
  const pronta = call('POST', 'tasks', { space_id, status_id: feito, title: 'pronta' })
  assert.match(pronta.done_at, ISO)
  const lixo = [aberta, pronta].map((t) => call('DELETE', `tasks/${t.id}`).trash_id)
  call('DELETE', `statuses/${andamento}`)
  call('DELETE', `statuses/${feito}`)

  assert.deepEqual(call('POST', `trash/${lixo[0]}/restore`), { kind: 'task', space_id, id: aberta.id })
  call('POST', `trash/${lixo[1]}/restore`)
  const titulos = call('GET', `spaces/${space_id}`).tasks.map((t: any) => [t.title, t.status_id, t.done_at])
  assert.deepEqual(titulos, [['já estava', fazer, null], ['aberta', fazer, null], ['pronta', fazer, null]])

  // Só sobrou coluna concluída: vai para a primeira, e passa a contar como concluída.
  const { trash_id } = call('DELETE', `tasks/${aberta.id}`)
  const nova = call('POST', 'statuses', { space_id, name: 'Feito', color: '#2c7d4f', done: true })
  call('DELETE', `statuses/${fazer}?move_to=${nova.id}`)
  call('POST', `trash/${trash_id}/restore`)
  const voltou = linha('tasks', aberta.id)
  assert.equal(voltou.status_id, nova.id)
  assert.equal(voltou.position, 2)
  assert.match(voltou.done_at, ISO)
})

test('item de espaço excluído: 409 e continua na lixeira; depois de restaurar o espaço, volta', () => {
  const { call, espaco } = banco()
  const { id: space_id, colunas } = espaco()
  const tarefa = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 't' })
  const bookmark = call('POST', 'bookmarks', { space_id, url: 'https://exemplo.com', title: 'b' })
  const daTarefa = call('DELETE', `tasks/${tarefa.id}`).trash_id
  const doBookmark = call('DELETE', `bookmarks/${bookmark.id}`).trash_id
  const doEspaco = call('DELETE', `spaces/${space_id}`).trash_id

  const primeiro = erro(409, 'O espaço deste item foi excluído. Restaure o espaço primeiro.')
  assert.throws(() => call('POST', `trash/${daTarefa}/restore`), primeiro)
  assert.throws(() => call('POST', `trash/${doBookmark}/restore`, {}, 'k-cedo'), primeiro)
  assert.deepEqual(call('GET', 'trash').map((i: any) => [i.id, i.space]), [[doEspaco, null], [doBookmark, null], [daTarefa, null]])

  call('POST', `trash/${doEspaco}/restore`)
  assert.deepEqual(call('POST', `trash/${daTarefa}/restore`), { kind: 'task', space_id, id: tarefa.id })
  // A recusa não ficou guardada: a mesma chave agora restaura.
  assert.deepEqual(call('POST', `trash/${doBookmark}/restore`, {}, 'k-cedo'), { kind: 'bookmark', space_id, id: bookmark.id })

  // Espaço apagado de vez: o item dele não tem para onde voltar, e fica na lixeira.
  const orfao = call('DELETE', `bookmarks/${bookmark.id}`).trash_id
  call('DELETE', `trash/${call('DELETE', `spaces/${space_id}`).trash_id}`)
  assert.throws(() => call('POST', `trash/${orfao}/restore`), erro(409, 'O espaço deste item não existe mais.'))
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.id), [orfao])
})

test('restaurar repetido com a mesma chave devolve a mesma resposta e não restaura duas vezes', () => {
  const { call, linhas, espaco } = banco()
  const { id: space_id, colunas } = espaco()
  const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'uma só' })
  const { trash_id } = call('DELETE', `tasks/${t.id}`, {}, 'k-excluir')
  assert.deepEqual(call('DELETE', `tasks/${t.id}`, {}, 'k-excluir'), { trash_id }, 'excluir repetido também')

  const primeira = call('POST', `trash/${trash_id}/restore`, {}, 'k-restaurar')
  // Entre a primeira e a repetição a tarefa foi excluída de novo: a repetição não mexe na entrada nova.
  const { trash_id: outra } = call('DELETE', `tasks/${t.id}`)
  assert.deepEqual(call('POST', `trash/${trash_id}/restore`, {}, 'k-restaurar'), primeira)
  assert.deepEqual(linhas('SELECT id FROM tasks'), [])
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.id), [outra])
  // Sem a chave, a entrada que já voltou não existe mais.
  assert.throws(() => call('POST', `trash/${trash_id}/restore`), NAO_ESTA)
})

test('apagar de vez e esvaziar', () => {
  const { call, linhas, espaco, docComHistorico } = banco()
  const { id: space_id, colunas } = espaco()
  const lixo = ['a', 'b', 'c'].map((title) => {
    const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title })
    return call('DELETE', `tasks/${t.id}`).trash_id as number
  })
  lixo.push(call('DELETE', `docs/${docComHistorico(space_id)}`).trash_id)
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.id), lixo.toReversed(), 'do mais recente ao mais antigo')

  assert.equal(call('DELETE', `trash/${lixo[1]}`), null)
  assert.throws(() => call('POST', `trash/${lixo[1]}/restore`), NAO_ESTA)
  assert.throws(() => call('DELETE', `trash/${lixo[1]}`), NAO_ESTA)
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.title), ['Notas', 'c', 'a'])

  // Esvaziar apaga só até onde a tela viu: o que foi excluído depois (em outro aparelho, digamos) não vai junto.
  assert.throws(() => call('DELETE', 'trash'), erro(400, 'Diga até qual item esvaziar a lixeira.'))
  assert.throws(() => call('DELETE', 'trash?until=tudo'), erro(400, 'Diga até qual item esvaziar a lixeira.'))
  const visto = Math.max(...lixo)
  const depois = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'excluída depois' })
  const { trash_id: novo } = call('DELETE', `tasks/${depois.id}`)
  assert.equal(call('DELETE', `trash?until=${visto}`), null)
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.title), ['excluída depois'])
  assert.deepEqual(call('POST', `trash/${novo}/restore`), { kind: 'task', space_id, id: depois.id })
  call('DELETE', `tasks/${depois.id}`)
  assert.equal(call('DELETE', `trash?until=${novo + 1}`), null)
  assert.deepEqual(call('GET', 'trash'), [])
  assert.deepEqual(linhas('SELECT id FROM doc_versions'), [], 'as versões do doc somem com a entrada dele')
  assert.deepEqual(call('GET', `spaces/${space_id}`).tasks, [])

  for (const [m, p] of [['GET', 'trash/1'], ['POST', 'trash/abc/restore'], ['POST', 'trash/1/outra'], ['POST', 'trash'], ['DELETE', 'trash/1/restore']] as const) {
    assert.throws(() => call(m, p), erro(404, 'Rota não encontrada.'), `${m} ${p}`)
  }
})

test('limpeza: o que está na lixeira há mais de 30 dias some de vez, com as versões do doc', () => {
  const { db, call, linhas, espaco, docComHistorico } = banco()
  const { id: space_id, colunas } = espaco()
  const agora = new Date('2026-06-15T12:00:00.000Z')
  const haDias = (dias: number) => new Date(agora.getTime() - dias * DIA).toISOString()
  const envelhecer = (trashId: number, dias: number) => db.prepare('UPDATE trash SET deleted_at = ? WHERE id = ?').run(haDias(dias), trashId)

  const velho = call('DELETE', `docs/${docComHistorico(space_id)}`).trash_id
  const recente = docComHistorico(space_id)
  const quase = call('DELETE', `docs/${recente}`).trash_id
  const tarefa = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 't' })
  const deHoje = call('DELETE', `tasks/${tarefa.id}`).trash_id
  envelhecer(velho, 30.01)
  envelhecer(quase, 29.99)

  assert.equal(purgeTrash(db, agora), 1)
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.id), [deHoje, quase])
  assert.equal(purgeTrash(db, agora), 0)
  // O doc que ficou ainda volta com o histórico; o do que saiu não está em lugar nenhum.
  call('POST', `trash/${quase}/restore`)
  assert.deepEqual(linhas('SELECT DISTINCT doc_id FROM doc_versions'), [{ doc_id: recente }])
  assert.throws(() => call('POST', `trash/${velho}/restore`), NAO_ESTA)
})

test('gravação atrasada para item que está na lixeira recebe 404; restaurado, a mesma gravação vale', () => {
  const { call, espaco } = banco()
  const { id: space_id, colunas } = espaco()
  const t = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'antes' })
  const doc = call('POST', 'docs', { space_id, title: 'Notas' })
  const lixo = [call('DELETE', `tasks/${t.id}`), call('DELETE', `docs/${doc.id}`)].map((r) => r.trash_id)

  const sumiu = erro(404, 'Este item não existe mais.')
  assert.throws(() => call('PATCH', `tasks/${t.id}`, { title: 'tarde demais' }, 'k-atrasada'), sumiu)
  assert.throws(() => call('POST', `tasks/${t.id}/move`, { status_id: colunas[1] }), sumiu)
  assert.throws(() => call('PATCH', `docs/${doc.id}`, { content: 'x', rev: 1 }), sumiu)
  assert.throws(() => call('GET', `docs/${doc.id}`), sumiu)
  assert.throws(() => call('GET', `docs/${doc.id}/versions`), sumiu)
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.title), ['Notas', 'antes'], 'a lixeira guarda como estava')

  for (const id of lixo) call('POST', `trash/${id}/restore`)
  assert.equal(call('PATCH', `tasks/${t.id}`, { title: 'agora sim' }, 'k-atrasada').title, 'agora sim')
})

test('id ocupado: o item volta com id novo, e o que é do espaço acompanha os ids novos', () => {
  const { db, call, linhas, linha, espaco, docComHistorico } = banco()
  const { id: space_id, colunas } = espaco('Original')
  const tarefa = call('POST', 'tasks', { space_id, status_id: colunas[1], title: 't' })
  const docId = docComHistorico(space_id)
  const bookmark = call('POST', 'bookmarks', { space_id, url: 'https://exemplo.com', title: 'b' })

  const doBookmark = call('DELETE', `bookmarks/${bookmark.id}`).trash_id
  db.prepare("INSERT INTO bookmarks (id, space_id, url, title) VALUES (?, ?, 'https://outro.com', 'intruso')").run(bookmark.id, space_id)
  const voltou = call('POST', `trash/${doBookmark}/restore`)
  assert.notEqual(voltou.id, bookmark.id)
  assert.deepEqual([linha('bookmarks', bookmark.id).title, linha('bookmarks', voltou.id).title], ['intruso', 'b'])

  // O SQLite não reaproveita id sozinho; aqui o banco é mexido por fora para ocupar os do espaço, da coluna, da tarefa e do doc.
  const doEspaco = call('DELETE', `spaces/${space_id}`).trash_id
  db.prepare("INSERT INTO spaces (id, name, color) VALUES (?, 'Intruso', '#000000')").run(space_id)
  db.prepare("INSERT INTO statuses (id, space_id, name, color) VALUES (?, ?, 'dele', '#000000')").run(colunas[1]!, space_id)
  db.prepare("INSERT INTO tasks (id, space_id, status_id, title) VALUES (?, ?, ?, 'dele')").run(tarefa.id, space_id, colunas[1]!)
  db.prepare("INSERT INTO docs (id, space_id, title) VALUES (?, ?, 'dele')").run(docId, space_id)

  const novo = call('POST', `trash/${doEspaco}/restore`)
  assert.notEqual(novo.id, space_id)
  assert.deepEqual(novo, { kind: 'space', space_id: novo.id, id: novo.id })
  const { statuses, tasks, docs, bookmarks } = call('GET', `spaces/${novo.id}`)
  assert.deepEqual(statuses.map((s: any) => s.name), ['A fazer', 'Em andamento', 'Concluído'])
  assert.deepEqual(tasks.map((t: any) => [t.title, t.status_id]), [['t', statuses[1].id]])
  assert.ok(!statuses.some((s: any) => s.id === colunas[1]) && tasks[0].id !== tarefa.id && docs[0].id !== docId)
  assert.deepEqual(bookmarks.map((b: any) => b.title), ['b', 'intruso'])
  assert.deepEqual(linhas('SELECT content FROM doc_versions WHERE doc_id = ? ORDER BY id', docs[0].id), [{ content: '' }, { content: 'primeira' }])
  assert.deepEqual(linhas('SELECT id FROM doc_versions WHERE doc_id = ?', docId), [])
  assert.deepEqual(call('GET', `spaces/${space_id}`).tasks.map((t: any) => t.title), ['dele'], 'o intruso não foi tocado')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})
