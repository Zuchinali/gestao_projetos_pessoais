import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { backupTo } from '../server/backup.ts'
import { openDb } from '../server/db.ts'
import { fileName, sniff } from '../server/files.ts'

const PASSWORD = 'senha-de-teste'
const MB = 1024 * 1024
const db = openDb(':memory:')
const server = createApp({ db, password: PASSWORD, dist: 'dist' })
let base = ''
let cookie = ''

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>')
const HTML = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>')
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const NO_FILE = { error: 'Este anexo não existe mais.' }

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, data: (await res.json()) as any }
}
const ok = async (method: string, path: string, body?: unknown) => {
  const r = await call(method, path, body)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return r.data
}
/** Envia um anexo como a tela envia: os bytes no corpo, dono e nome no endereço. */
async function enviar(kind: string, id: number | string, name: string, bytes: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/files?${new URLSearchParams({ kind, id: String(id), name })}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/octet-stream', ...headers },
    body: bytes,
  })
  return { status: res.status, data: (await res.json()) as any }
}
const anexar = async (kind: string, id: number, name: string, bytes: Uint8Array<ArrayBuffer>) => {
  const r = await enviar(kind, id, name, bytes)
  assert.equal(r.status, 200, JSON.stringify(r.data))
  return r.data
}
async function baixar(id: number) {
  const res = await fetch(`${base}/api/files/${id}`, { headers: { cookie } })
  return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
}
const listar = async (kind: string, id: number) => (await ok('GET', `files?kind=${kind}&id=${id}`)) as any[]
const guardados = () => (db.prepare('SELECT count(*) AS n FROM files').get() as { n: number }).n

/** Espaço novo com uma tarefa e um doc. */
async function cenario() {
  const space = await ok('POST', 'spaces', { name: 'Casa', color: '#2f6fde' })
  const { statuses } = await ok('GET', `spaces/${space.id}`)
  const tarefa = await ok('POST', 'tasks', { space_id: space.id, status_id: statuses[0].id, title: 'Com anexo' })
  const doc = await ok('POST', 'docs', { space_id: space.id, title: 'Notas' })
  const arquivosDaTarefa = async () => (await ok('GET', `spaces/${space.id}`)).tasks.find((t: any) => t.id === tarefa.id).files
  return { space, statuses: statuses as any[], tarefa, doc, arquivosDaTarefa }
}

before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const res = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  })
  assert.equal(res.status, 200)
  cookie = res.headers.get('set-cookie')!.split(';')[0]!
})
after(() => {
  server.close()
  server.closeAllConnections()
})

test('enviar e baixar: os bytes voltam idênticos, em tarefa e em doc, e a lista vem do mais antigo ao mais novo', async () => {
  const { tarefa, doc } = await cenario()
  const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256)) // todos os valores de byte, em mais de um pedaço
  const info = await anexar('task', tarefa.id, 'dados.bin', bytes)
  assert.deepEqual(
    { ...info, id: 0, created_at: '' },
    { id: 0, owner_kind: 'task', owner_id: tarefa.id, name: 'dados.bin', type: 'application/octet-stream', size: 70_000, created_at: '' },
  )
  assert.ok(info.id > 0)
  assert.match(info.created_at, ISO)

  const volta = await baixar(info.id)
  assert.equal(volta.status, 200)
  assert.ok(volta.bytes.equals(bytes))
  assert.equal(volta.headers.get('content-length'), '70000')
  assert.equal(volta.headers.get('cache-control'), 'private, no-cache')
  assert.equal(volta.headers.get('cross-origin-resource-policy'), 'same-origin')

  const foto = await anexar('task', tarefa.id, 'foto.png', PNG)
  assert.deepEqual(await listar('task', tarefa.id), [info, foto])
  const noDoc = await anexar('doc', doc.id, 'foto.png', PNG)
  assert.deepEqual(await listar('doc', doc.id), [noDoc])
  assert.ok((await baixar(noDoc.id)).bytes.equals(PNG))
  assert.equal(doc.id, tarefa.id, 'banco novo: a tarefa e o doc têm o mesmo número, e as listas acima não se misturaram')
})

test('sem sessão nada de anexo responde, nem o envio é lido', async () => {
  const { tarefa } = await cenario()
  const { id } = await anexar('task', tarefa.id, 'a.txt', Buffer.from('oi'))
  const antes = guardados()
  for (const [method, path, body] of [
    ['POST', `files?kind=task&id=${tarefa.id}&name=x`, PNG],
    ['GET', `files?kind=task&id=${tarefa.id}`],
    ['GET', `files/${id}`],
    ['DELETE', `files/${id}`],
    ['POST', `files/${id}/restore`],
  ] as const) {
    const res = await fetch(`${base}/api/${path}`, { method, headers: { 'content-type': 'application/octet-stream' }, body })
    assert.equal(res.status, 401, `${method} ${path}`)
    assert.deepEqual(await res.json(), { error: 'Entre com a sua senha.' })
  }
  assert.equal(guardados(), antes)
  assert.equal((await baixar(id)).status, 200)
})

test('o navegador pergunta antes de cada uso: 304 com a etiqueta do anexo, 401 sem sessão, e os bytes de novo se o id voltar com outro arquivo', async () => {
  const { tarefa } = await cenario()
  const info = await anexar('task', tarefa.id, 'foto.png', PNG)
  const etag = (await baixar(info.id)).headers.get('etag')!
  assert.equal(etag, `"${info.id}-${info.created_at}"`)
  const pedir = (headers: Record<string, string>) => fetch(`${base}/api/files/${info.id}`, { headers })

  const igual = await pedir({ cookie, 'if-none-match': etag })
  assert.equal(igual.status, 304)
  assert.equal((await igual.arrayBuffer()).byteLength, 0)
  assert.equal(igual.headers.get('etag'), etag)
  assert.equal(igual.headers.get('cache-control'), 'private, no-cache')

  // Depois de sair (ou de a senha mudar), o que o navegador guardou não abre: a pergunta é recusada.
  assert.equal((await pedir({ 'if-none-match': etag })).status, 401)
  // Etiqueta de outro anexo, mesmo de número parecido, não vale.
  assert.equal((await pedir({ cookie, 'if-none-match': `"${info.id}${etag.slice(1)}` })).status, 200)

  // Backup restaurado: o mesmo id volta com um arquivo enviado em outra hora, e o navegador recebe os bytes novos.
  db.prepare("UPDATE files SET created_at = '2020-01-01T00:00:00.000Z', data = x'61' WHERE id = ?").run(info.id)
  const outro = await pedir({ cookie, 'if-none-match': etag })
  assert.equal(outro.status, 200)
  assert.equal(await outro.text(), 'a')

  // Removido: a pergunta dá 404, mesmo com a etiqueta certa.
  await ok('DELETE', `files/${info.id}`)
  assert.equal((await pedir({ cookie, 'if-none-match': outro.headers.get('etag')! })).status, 404)
})

test('envio com cara de formulário de outro site é recusado', async () => {
  const { tarefa } = await cenario()
  const antes = guardados()
  for (const tipo of ['text/plain', 'text/plain;charset=UTF-8', 'multipart/form-data; boundary=x', 'application/x-www-form-urlencoded']) {
    const r = await enviar('task', tarefa.id, 'a.txt', Buffer.from('oi'), { 'content-type': tipo })
    assert.deepEqual(r, { status: 415, data: { error: 'Envie o arquivo com Content-Type application/octet-stream.' } }, tipo)
  }
  // Sem tipo nenhum: http.request não inventa um, como o fetch faria.
  const semTipo = await cru(`POST /api/files?kind=task&id=${tarefa.id}&name=a HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Length: 2\r\nConnection: close\r\n\r\noi`)
  assert.match(semTipo, /^HTTP\/1\.1 415 /)
  assert.equal(guardados(), antes)
})

test('SVG com script e HTML só baixam: attachment, octet-stream, sandbox e nosniff', async () => {
  const { tarefa } = await cenario()
  for (const [name, bytes] of [['desenho.svg', SVG], ['pagina.html', HTML], ['recibo.pdf', Buffer.from('%PDF-1.7\n...')]] as const) {
    const info = await anexar('task', tarefa.id, name, bytes)
    assert.equal(info.type, 'application/octet-stream', name)
    const { headers, bytes: volta } = await baixar(info.id)
    assert.equal(headers.get('content-type'), 'application/octet-stream', name)
    assert.equal(headers.get('content-disposition'), `attachment; filename*=UTF-8''${name}`)
    assert.equal(headers.get('content-security-policy'), "default-src 'none'; sandbox")
    assert.equal(headers.get('x-content-type-options'), 'nosniff')
    assert.ok(volta.equals(bytes))
  }
})

test('o tipo sai do conteúdo: HTML que diz ser PNG só baixa, e PNG de verdade chamado x.html abre como imagem', async () => {
  const { tarefa } = await cenario()
  const falso = await enviar('task', tarefa.id, 'foto.png', HTML, { 'content-type': 'image/png' })
  assert.equal(falso.data.type, 'application/octet-stream')
  const baixado = await baixar(falso.data.id)
  assert.equal(baixado.headers.get('content-type'), 'application/octet-stream')
  assert.match(baixado.headers.get('content-disposition')!, /^attachment;/)

  const imagem = await enviar('task', tarefa.id, 'x.html', PNG, { 'content-type': 'text/html' })
  assert.equal(imagem.data.type, 'image/png')
  const aberta = await baixar(imagem.data.id)
  assert.equal(aberta.headers.get('content-type'), 'image/png')
  assert.equal(aberta.headers.get('content-disposition'), "inline; filename*=UTF-8''x.html")
  // Mesmo a imagem vai com as travas: aberta direto no endereço, não roda nada nem deixa o navegador adivinhar o tipo.
  assert.equal(aberta.headers.get('content-security-policy'), "default-src 'none'; sandbox")
  assert.equal(aberta.headers.get('x-content-type-options'), 'nosniff')
})

test('só PNG, JPEG, GIF e WebP são reconhecidos, pelos primeiros bytes', () => {
  const bytes = (s: string) => Buffer.from(s, 'latin1')
  assert.equal(sniff(PNG), 'image/png')
  assert.equal(sniff(bytes('\xff\xd8\xff\xe0\x00\x10JFIF')), 'image/jpeg')
  assert.equal(sniff(bytes('GIF89a\x01\x00')), 'image/gif')
  assert.equal(sniff(bytes('GIF87a\x01\x00')), 'image/gif')
  assert.equal(sniff(bytes('RIFF\x24\x00\x00\x00WEBPVP8 ')), 'image/webp')
  for (const outro of ['RIFF\x24\x00\x00\x00WAVEfmt ', 'GIF88a', '\x89PNG', ' \x89PNG\r\n\x1a\n', '<svg', '<?xml version="1.0"?><svg', 'BM', '%PDF-1.7', 'PK\x03\x04', '']) {
    assert.equal(sniff(bytes(outro)), 'application/octet-stream', JSON.stringify(outro))
  }
  // Um pedaço de um buffer maior é lido a partir do começo dele, não do buffer inteiro.
  assert.equal(sniff(Buffer.concat([Buffer.from('lixo'), PNG]).subarray(4)), 'image/png')
})

test('acima de 10 MB dá 413 e nada é gravado: tamanho declarado, corpo sem tamanho e tamanho declarado sem corpo', async () => {
  const { tarefa, arquivosDaTarefa } = await cenario()
  const antes = guardados()
  const GRANDE = { status: 413, data: { error: 'O arquivo passa de 10 MB.' } }

  assert.deepEqual(await enviar('task', tarefa.id, 'grande.bin', Buffer.alloc(10 * MB + 1, 1)), GRANDE)

  // Sem Content-Length (corpo em pedaços): só contando enquanto lê.
  let enviados = 0
  const pedacos = new ReadableStream<Uint8Array>({
    pull(c) {
      if ((enviados += MB) > 12 * MB) c.close()
      else c.enqueue(new Uint8Array(MB).fill(1))
    },
  })
  const res = await fetch(`${base}/api/files?kind=task&id=${tarefa.id}&name=grande.bin`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/octet-stream' },
    body: pedacos,
    duplex: 'half',
  } as RequestInit)
  assert.deepEqual({ status: res.status, data: await res.json() }, GRANDE)

  // Só o cabeçalho já basta para recusar: a resposta sai sem o corpo ter chegado.
  const soCabecalho = await cru(
    `POST /api/files?kind=task&id=${tarefa.id}&name=g HTTP/1.1\r\nHost: x\r\nCookie: ${cookie}\r\nContent-Type: application/octet-stream\r\nContent-Length: ${11 * MB}\r\n\r\nabc`,
    true,
  )
  assert.match(soCabecalho, /^HTTP\/1\.1 413 /)

  assert.equal(guardados(), antes)
  assert.equal(await arquivosDaTarefa(), 0)

  // Exatamente 10 MB cabe, e o JSON continua com o limite dele (9 MB), menor.
  const noLimite = await anexar('task', tarefa.id, 'no-limite.bin', Buffer.alloc(10 * MB, 7))
  assert.equal(noLimite.size, 10 * MB)
  assert.equal((await baixar(noLimite.id)).bytes.length, 10 * MB)
  const json = await call('POST', 'spaces', { name: 'x'.repeat(9_000_001), color: '#2f6fde' })
  assert.deepEqual(json, { status: 413, data: { error: 'Conteúdo grande demais.' } })
})

test('arquivo vazio é recusado', async () => {
  const { tarefa } = await cenario()
  assert.deepEqual(await enviar('task', tarefa.id, 'vazio.txt', Buffer.alloc(0)), { status: 400, data: { error: 'Arquivo vazio.' } })
})

test('nome: só o último pedaço do caminho, sem controle; no download vai codificado, nunca cru', async () => {
  const { tarefa } = await cenario()
  const nome = async (enviado: string) => (await anexar('task', tarefa.id, enviado, Buffer.from('x'))) as { id: number; name: string }

  const perigoso = await nome('C:\\Users\\eu\\../../relatório "final"\r\nX-Injetado: sim\x00\x7f.txt')
  assert.equal(perigoso.name, 'relatório "final"X-Injetado: sim.txt')
  const { headers } = await baixar(perigoso.id)
  assert.equal(headers.get('content-disposition'), "attachment; filename*=UTF-8''relat%C3%B3rio%20%22final%22X-Injetado%3A%20sim.txt")
  assert.equal(headers.get('x-injetado'), null)

  assert.equal((await nome('/etc/passwd')).name, 'passwd')
  assert.equal((await nome('pasta/')).name, 'arquivo')
  assert.equal((await nome('  \t ')).name, 'arquivo')
  assert.equal((await nome('')).name, 'arquivo')
  const semNome = await fetch(`${base}/api/files?kind=task&id=${tarefa.id}`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: 'x' })
  assert.equal(((await semNome.json()) as any).name, 'arquivo')

  // Aspas simples, parênteses e asterisco também não passam crus (RFC 5987).
  const pontuado = await nome("it's (1)*.txt")
  assert.equal((await baixar(pontuado.id)).headers.get('content-disposition'), "attachment; filename*=UTF-8''it%27s%20%281%29%2A.txt")

  // 200 caracteres inteiros: o corte nunca deixa meio emoji, que o cabeçalho do download não aceitaria.
  const longo = await nome('a'.repeat(199) + '😀😀.png')
  assert.equal(longo.name, 'a'.repeat(199) + '😀')
  assert.equal((await baixar(longo.id)).status, 200)
  assert.equal(fileName('ação/çã'.repeat(100)).length, 2)
})

test('dono: precisa existir e estar fora da lixeira; id provisório (negativo) não é dono de nada', async () => {
  const { tarefa, doc } = await cenario()
  const antes = guardados()
  const NAO_EXISTE = { status: 404, data: { error: 'Este item não existe mais.' } }
  const SEM_DONO = { status: 400, data: { error: 'Diga de qual tarefa ou doc é o anexo.' } }

  assert.deepEqual(await enviar('task', 999_999, 'a.txt', PNG), NAO_EXISTE)
  assert.deepEqual(await enviar('doc', 999_999, 'a.txt', PNG), NAO_EXISTE)
  assert.deepEqual(await enviar('task', -3, 'a.txt', PNG), NAO_EXISTE)
  assert.deepEqual(await listar('task', -3), [])
  for (const [kind, id] of [['space', tarefa.id], ['', tarefa.id], ['tasks', tarefa.id], ['task', ''], ['task', '1.5'], ['task', 'abc'], ['__proto__', 1]] as const) {
    assert.deepEqual(await enviar(kind, id, 'a.txt', PNG), SEM_DONO, `${kind} ${id}`)
    assert.deepEqual(await call('GET', `files?kind=${kind}&id=${id}`), SEM_DONO, `${kind} ${id}`)
  }

  const daTarefa = await anexar('task', tarefa.id, 'a.txt', PNG)
  const doDoc = await anexar('doc', doc.id, 'a.txt', PNG)
  const lixo = [await ok('DELETE', `tasks/${tarefa.id}`), await ok('DELETE', `docs/${doc.id}`)]
  assert.deepEqual(await enviar('task', tarefa.id, 'b.txt', PNG), NAO_EXISTE)
  assert.deepEqual(await enviar('doc', doc.id, 'b.txt', PNG), NAO_EXISTE)
  assert.equal(guardados(), antes + 2, 'os que já existiam continuam guardados, esperando o dono voltar')

  // Restaurado o dono, os anexos estão lá e ele volta a aceitar outros.
  for (const { trash_id } of lixo) await ok('POST', `trash/${trash_id}/restore`, {})
  assert.deepEqual(await listar('task', tarefa.id), [daTarefa])
  assert.deepEqual(await listar('doc', doc.id), [doDoc])
  await anexar('task', tarefa.id, 'b.txt', PNG)
})

test('limite de 50 anexos por dono, contando só os que não foram removidos', async () => {
  const { tarefa, doc, arquivosDaTarefa } = await cenario()
  const LIMITE = { status: 400, data: { error: 'Limite de 50 anexos.' } }
  const ids: number[] = []
  for (let i = 0; i < 50; i++) ids.push((await anexar('task', tarefa.id, `${i}.txt`, Buffer.from(String(i)))).id)
  assert.deepEqual(await enviar('task', tarefa.id, '51.txt', PNG), LIMITE)
  assert.equal(await arquivosDaTarefa(), 50)
  await anexar('doc', doc.id, 'outro dono.txt', PNG)

  await ok('DELETE', `files/${ids[0]}`)
  await anexar('task', tarefa.id, 'no lugar do removido.txt', PNG)
  // Desfazer a remoção agora passaria do limite.
  assert.deepEqual(await call('POST', `files/${ids[0]}/restore`, {}), LIMITE)
  assert.equal(await arquivosDaTarefa(), 50)
})

test('no doc só contam para o limite os anexos que o texto ainda cita, e nenhum é apagado por isso', async () => {
  const { doc } = await cenario()
  const LIMITE = { status: 400, data: { error: 'Limite de 50 anexos.' } }
  const ids: number[] = []
  for (let i = 0; i < 50; i++) ids.push((await anexar('doc', doc.id, `${i}.png`, PNG)).id)
  // Cinquenta imagens coladas e nenhuma no texto (apagadas, ou ainda não salvas): o doc não tem como removê-las, e segue aceitando.
  ids.push((await anexar('doc', doc.id, '50.png', PNG)).id)

  const citar = (quais: number[]) => quais.map((id) => `![foto](/api/files/${id})`).join('\n')
  const cheio = await ok('PATCH', `docs/${doc.id}`, { content: citar(ids.slice(0, 50)), rev: doc.rev })
  assert.deepEqual(await enviar('doc', doc.id, 'a mais.png', PNG), LIMITE)
  // Uma imagem sai do texto: abre a vaga. A última citada fecha o texto, sem nada depois do endereço.
  await ok('PATCH', `docs/${doc.id}`, { content: `${citar(ids.slice(1, 49))}\n/api/files/${ids[49]}`, rev: cheio.rev })
  await anexar('doc', doc.id, 'na vaga.png', PNG)
  assert.equal((await listar('doc', doc.id)).length, 52, 'o que saiu do texto continua guardado: o histórico ainda pode citar')
})

test('remover tem volta: some da lista, da contagem e do download; restaurar devolve; repetir não estraga', async () => {
  const { tarefa, arquivosDaTarefa } = await cenario()
  const a = await anexar('task', tarefa.id, 'a.txt', Buffer.from('a'))
  const b = await anexar('task', tarefa.id, 'b.txt', Buffer.from('b'))
  assert.equal(await arquivosDaTarefa(), 2)

  assert.equal(await ok('DELETE', `files/${a.id}`), null)
  assert.deepEqual(await listar('task', tarefa.id), [b])
  assert.equal(await arquivosDaTarefa(), 1)
  const some = await baixar(a.id)
  assert.equal(some.status, 404)
  assert.deepEqual(JSON.parse(some.bytes.toString()), NO_FILE)
  assert.equal(some.headers.get('cache-control'), 'no-store', 'o 404 não fica guardado no navegador')
  assert.deepEqual(await call('DELETE', `files/${a.id}`), { status: 404, data: NO_FILE })

  assert.deepEqual(await ok('POST', `files/${a.id}/restore`, {}), a)
  assert.deepEqual(await ok('POST', `files/${a.id}/restore`, {}), a, 'restaurar de novo não muda nada')
  assert.deepEqual(await listar('task', tarefa.id), [a, b])
  assert.equal(await arquivosDaTarefa(), 2)
  assert.ok((await baixar(a.id)).bytes.equals(Buffer.from('a')))

  // A mesma remoção reenviada (a resposta se perdeu) recebe a mesma resposta em vez de 404.
  const chave = { 'idempotency-key': 'remover-b' }
  assert.deepEqual(await call('DELETE', `files/${b.id}`, undefined, chave), { status: 200, data: null })
  assert.deepEqual(await call('DELETE', `files/${b.id}`, undefined, chave), { status: 200, data: null })

  // Dono na lixeira: não há para onde o anexo voltar.
  await ok('DELETE', `tasks/${tarefa.id}`)
  assert.deepEqual(await call('POST', `files/${b.id}/restore`, {}), { status: 404, data: { error: 'Este item não existe mais.' } })

  assert.deepEqual(await call('POST', 'files/999999/restore', {}), { status: 404, data: NO_FILE })
  assert.deepEqual(await call('DELETE', 'files/999999'), { status: 404, data: NO_FILE })
  assert.equal((await baixar(999_999)).status, 404)
  for (const [m, p] of [['GET', 'files/abc'], ['PATCH', `files/${a.id}`], ['POST', `files/${a.id}/outra`], ['GET', `files/${a.id}/restore`], ['DELETE', 'files?kind=task&id=1']] as const) {
    const r = await call(m, p, m === 'GET' || m === 'DELETE' ? undefined : {})
    assert.ok(r.status === 404 || r.status === 405, `${m} ${p}: ${r.status}`)
  }
})

test('envio repetido com a mesma chave não guarda o arquivo duas vezes', async () => {
  const { tarefa } = await cenario()
  const chave = { 'idempotency-key': 'envio-1' }
  const primeiro = await enviar('task', tarefa.id, 'a.txt', Buffer.from('a'), chave)
  assert.deepEqual(await enviar('task', tarefa.id, 'a.txt', Buffer.from('a'), chave), primeiro)
  assert.deepEqual(await listar('task', tarefa.id), [primeiro.data])
})

test('a contagem de anexos acompanha a tarefa em toda resposta; a cópia de uma tarefa nasce sem anexos', async () => {
  const { space, statuses, tarefa } = await cenario()
  assert.equal(tarefa.files, 0)
  await anexar('task', tarefa.id, 'a.png', PNG)
  await anexar('task', tarefa.id, 'b.png', PNG)
  const removido = await anexar('task', tarefa.id, 'c.png', PNG)
  await ok('DELETE', `files/${removido.id}`)

  assert.equal((await ok('PATCH', `tasks/${tarefa.id}`, { title: 'Renomeada', due_date: '2026-01-01' })).files, 2)
  assert.equal((await ok('POST', `tasks/${tarefa.id}/move`, { status_id: statuses[1].id })).files, 2)
  const agenda = await ok('GET', 'agenda')
  assert.equal([...agenda.overdue, ...agenda.today, ...agenda.week].find((t: any) => t.id === tarefa.id).files, 2)

  // Duplicar é criar outra com os mesmos campos: o que a tela mandar em `files` não vale, e os anexos não são copiados.
  const copia = await ok('POST', 'tasks', { ...tarefa, title: 'Cópia', files: 2 })
  assert.equal(copia.files, 0)
  assert.equal((await ok('PATCH', `tasks/${copia.id}`, { files: 9 })).files, 0)
  assert.deepEqual(await listar('task', copia.id), [])
  const lidas = (await ok('GET', `spaces/${space.id}`)).tasks.map((t: any) => [t.title, t.files])
  assert.deepEqual(lidas.sort(), [['Cópia', 0], ['Renomeada', 2]])

  // Mover de espaço: os anexos seguem a tarefa.
  const outro = await ok('POST', 'spaces', { name: 'Outro', color: '#2f6fde' })
  assert.equal((await ok('POST', `tasks/${tarefa.id}/move-space`, { space_id: outro.id })).files, 2)
  assert.equal((await ok('GET', `spaces/${outro.id}`)).tasks[0].files, 2)
  assert.equal((await listar('task', tarefa.id)).length, 2)
})

test('anexo sobrevive ao backup: a cópia do banco leva os bytes junto', async () => {
  const { tarefa } = await cenario()
  const info = await anexar('task', tarefa.id, 'foto.png', PNG)
  const pasta = mkdtempSync(join(tmpdir(), 'projetos-anexos-'))
  try {
    backupTo(db, join(pasta, 'copia.db'))
    const copia = openDb(join(pasta, 'copia.db'))
    const restaurado = createApp({ db: copia, password: PASSWORD, dist: 'dist' })
    await new Promise<void>((r) => restaurado.listen(0, '127.0.0.1', r))
    try {
      // A senha é a mesma, então a sessão vale também no servidor que abriu a cópia.
      const res = await fetch(`http://127.0.0.1:${(restaurado.address() as AddressInfo).port}/api/files/${info.id}`, { headers: { cookie } })
      assert.equal(res.headers.get('content-type'), 'image/png')
      assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG))
    } finally {
      restaurado.close()
      restaurado.closeAllConnections()
      copia.close()
    }
  } finally {
    rmSync(pasta, { recursive: true, force: true })
  }
})

/** Manda o pedido como está escrito e devolve o começo da resposta. `aberto`: não espera a conexão fechar. */
function cru(pedido: string, aberto = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo
    const socket = connect(port, '127.0.0.1', () => socket.write(pedido, 'latin1'))
    let resposta = ''
    socket.on('data', (d) => {
      resposta += d.toString('latin1')
      if (aberto) socket.destroy()
    })
    socket.on('close', () => resolve(resposta))
    socket.on('error', reject)
  })
}
