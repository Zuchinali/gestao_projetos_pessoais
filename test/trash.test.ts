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

/** Anexa pela API, como o servidor faz depois de ler o corpo do envio, e devolve o id do anexo. */
function anexos(call: ReturnType<typeof banco>['call'], linhas: ReturnType<typeof banco>['linhas']) {
  const anexar = (kind: 'task' | 'doc', id: number, name: string): number =>
    call('POST', `files?kind=${kind}&id=${id}&name=${name}`, { data: Buffer.from(name) }).id
  const guardados = (): string[] => linhas('SELECT name FROM files ORDER BY id').map((f) => f.name)
  return { anexar, guardados }
}

test('anexos: lixeira, restauração e coluna excluída não mexem em nenhum; a tarefa volta com os dela', () => {
  const { call, linhas, espaco } = banco()
  const { anexar } = anexos(call, linhas)
  const { id: space_id, colunas } = espaco()
  const tarefa = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'com anexos' })
  const doc = call('POST', 'docs', { space_id, title: 'Notas' })
  anexar('task', tarefa.id, 't1')
  const removido = anexar('task', tarefa.id, 't2-removido')
  anexar('doc', doc.id, 'd1')
  call('DELETE', `files/${removido}`)
  const retrato = () => linhas('SELECT id, owner_kind, owner_id, name, type, size, created_at, deleted_at, data FROM files ORDER BY id')
  const antes = retrato()
  assert.equal(antes.length, 3)
  const daTarefa = () => call('GET', `spaces/${space_id}`).tasks.find((t: any) => t.id === tarefa.id).files

  // Coluna excluída: as tarefas mudam de coluna, os anexos seguem com elas.
  call('DELETE', `statuses/${colunas[0]}?move_to=${colunas[1]}`)
  assert.deepEqual(retrato(), antes)
  assert.equal(daTarefa(), 1)

  for (const path of [`tasks/${tarefa.id}`, `docs/${doc.id}`, `spaces/${space_id}`]) {
    const { trash_id } = call('DELETE', path)
    assert.deepEqual(retrato(), antes, `${path} na lixeira`)
    call('POST', `trash/${trash_id}/restore`)
    assert.deepEqual(retrato(), antes, `${path} de volta`)
  }
  assert.equal(daTarefa(), 1)
  assert.deepEqual(call('GET', `files?kind=task&id=${tarefa.id}`).map((f: any) => f.name), ['t1'])
  assert.deepEqual(call('GET', `files?kind=doc&id=${doc.id}`).map((f: any) => f.name), ['d1'])
  // O removido continua podendo voltar.
  assert.equal(call('POST', `files/${removido}/restore`).name, 't2-removido')
})

test('anexos: sair da lixeira de vez apaga só os de quem estava dentro (tarefa, doc, espaço inteiro, esvaziar)', () => {
  const { call, linhas, espaco } = banco()
  const { anexar, guardados } = anexos(call, linhas)
  const a = espaco('A')
  const b = espaco('B')
  const tarefa = (e: typeof a, title: string) => call('POST', 'tasks', { space_id: e.id, status_id: e.colunas[0], title }).id as number
  const doc = (e: typeof a, title: string) => call('POST', 'docs', { space_id: e.id, title }).id as number
  const [t1, t2, t3] = [tarefa(a, 't1'), tarefa(a, 't2'), tarefa(b, 't3')]
  const [d1, d2, d3] = [doc(a, 'd1'), doc(a, 'd2'), doc(b, 'd3')]
  assert.deepEqual([t1, t2, t3], [d1, d2, d3], 'tarefas e docs com os mesmos números: o tipo do dono é que separa')
  anexar('task', t1, 't1-a')
  call('DELETE', `files/${anexar('task', t1, 't1-removido')}`)
  anexar('task', t2, 't2-a')
  anexar('task', t3, 't3-a')
  anexar('doc', d1, 'd1-a')
  anexar('doc', d2, 'd2-a')
  anexar('doc', d3, 'd3-a')

  // Tarefa: vão os dela, inclusive o que já estava removido; o doc de mesmo número fica.
  call('DELETE', `trash/${call('DELETE', `tasks/${t1}`).trash_id}`)
  assert.deepEqual(guardados(), ['t2-a', 't3-a', 'd1-a', 'd2-a', 'd3-a'])

  // Doc.
  call('DELETE', `trash/${call('DELETE', `docs/${d1}`).trash_id}`)
  assert.deepEqual(guardados(), ['t2-a', 't3-a', 'd2-a', 'd3-a'])

  // Espaço inteiro: os das tarefas e dos docs de dentro. Coluna e bookmark na lixeira não têm anexo e saem sem erro.
  const coluna = call('POST', 'statuses', { space_id: a.id, name: 'Extra', color: '#64748b' })
  call('DELETE', `statuses/${coluna.id}`)
  call('DELETE', `bookmarks/${call('POST', 'bookmarks', { space_id: a.id, url: 'https://exemplo.com', title: 'b' }).id}`)
  const doEspaco = call('DELETE', `spaces/${b.id}`).trash_id
  assert.deepEqual(guardados(), ['t2-a', 't3-a', 'd2-a', 'd3-a'], 'na lixeira, tudo guardado')
  // Esvaziar só até onde a tela viu: o que entrou depois fica, com os anexos.
  const depois = call('DELETE', `tasks/${t2}`).trash_id
  call('DELETE', `trash?until=${doEspaco}`)
  assert.deepEqual(guardados(), ['t2-a', 'd2-a'])
  assert.deepEqual(call('GET', 'trash').map((i: any) => i.id), [depois])

  // A que ficou na lixeira ainda volta inteira.
  call('POST', `trash/${depois}/restore`)
  assert.deepEqual(call('GET', `files?kind=task&id=${t2}`).map((f: any) => f.name), ['t2-a'])
  assert.equal(call('GET', `spaces/${a.id}`).tasks[0].files, 1)
})

test('anexos: a limpeza de 30 dias leva os de quem saiu da lixeira e os removidos há mais de 30 dias', () => {
  const { db, call, linhas, espaco } = banco()
  const { anexar, guardados } = anexos(call, linhas)
  const { id: space_id, colunas } = espaco()
  const agora = new Date('2026-06-15T12:00:00.000Z')
  const haDias = (dias: number) => new Date(agora.getTime() - dias * DIA).toISOString()
  const tarefa = (title: string) => call('POST', 'tasks', { space_id, status_id: colunas[0], title }).id as number
  const [velha, quase, viva] = [tarefa('velha'), tarefa('quase'), tarefa('viva')]
  anexar('task', velha, 'da velha')
  anexar('task', quase, 'da quase')
  anexar('task', viva, 'vivo')
  const removidos = ['removido há 31 dias', 'removido há 29 dias'].map((name) => anexar('task', viva, name))
  for (const id of removidos) call('DELETE', `files/${id}`)
  db.prepare('UPDATE files SET deleted_at = ? WHERE id = ?').run(haDias(31), removidos[0]!)
  db.prepare('UPDATE files SET deleted_at = ? WHERE id = ?').run(haDias(29), removidos[1]!)
  const lixo = [velha, quase].map((id) => call('DELETE', `tasks/${id}`).trash_id as number)
  db.prepare('UPDATE trash SET deleted_at = ? WHERE id = ?').run(haDias(30.01), lixo[0]!)
  db.prepare('UPDATE trash SET deleted_at = ? WHERE id = ?').run(haDias(29.99), lixo[1]!)

  assert.equal(purgeTrash(db, agora), 1, 'conta os itens da lixeira, como antes')
  assert.deepEqual(guardados(), ['da quase', 'vivo', 'removido há 29 dias'])
  assert.equal(purgeTrash(db, agora), 0)
  assert.equal(call('POST', `files/${removidos[1]}/restore`).name, 'removido há 29 dias')
  assert.throws(() => call('POST', `files/${removidos[0]}/restore`), erro(404, 'Este anexo não existe mais.'))
})

test('anexos: o que uma tarefa ou um doc vivo ainda cita no texto fica quando o dono sai da lixeira de vez', () => {
  const { call, linhas, espaco } = banco()
  const { anexar, guardados } = anexos(call, linhas)
  const { id: space_id, colunas } = espaco()
  const semanal = call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'Conferir', due_date: '2026-06-01', repeat: 'week' })
  const [citado, noFim, parecido] = ['citado', 'no fim do texto', 'de número parecido'].map((name) => anexar('task', semanal.id, name))
  anexar('task', semanal.id, 'sem citação')
  call('PATCH', `tasks/${semanal.id}`, { description: `![check.png](/api/files/${citado}) e [ata](/api/files/${noFim})` })

  // Concluir cria a próxima com a mesma descrição: os endereços são os mesmos, e os anexos continuam sendo só da antiga.
  const [proxima] = call('POST', `tasks/${semanal.id}/move`, { status_id: colunas[2] }).next
  assert.match(proxima.description, new RegExp(`/api/files/${citado}\\)`))
  assert.equal(proxima.files, 0)
  // A próxima fica só com a imagem; o outro anexo é citado por um doc, no fim do texto; e um número parecido não é citação.
  call('PATCH', `tasks/${proxima.id}`, { description: `![check.png](/api/files/${citado})` })
  const doc = call('POST', 'docs', { space_id, title: 'Atas' })
  call('PATCH', `docs/${doc.id}`, { content: `a ata: /api/files/${noFim}`, rev: doc.rev })
  call('POST', 'tasks', { space_id, status_id: colunas[0], title: 'outra', description: `/api/files/${parecido}0 e /api/files/9${parecido}` })

  call('DELETE', `trash/${call('DELETE', `tasks/${semanal.id}`).trash_id}`)
  assert.deepEqual(guardados(), ['citado', 'no fim do texto'])
  assert.equal(call('GET', `files/${citado}`).name, 'citado', 'a imagem da tarefa atual continua abrindo')
  assert.equal(call('GET', `files/${noFim}`).name, 'no fim do texto')
  assert.throws(() => call('GET', `files/${parecido}`), erro(404, 'Este anexo não existe mais.'))
})
