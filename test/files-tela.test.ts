import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../server/app.ts'
import { openDb } from '../server/db.ts'

// Os anexos do lado da tela (src/files.ts) contra o servidor de verdade, com um navegador de mentira em volta.
// src/ui.tsx tem JSX, que o Node não lê: entra uma cópia só com o que files.ts e store.ts usam.
type Aviso = [texto: string, tipo: string, opcoes?: { action?: { label: string; run: () => Promise<void> } }]
const avisos: Aviso[] = []
Object.assign(globalThis, { avisos })
registerHooks({
  load: (url, context, nextLoad) =>
    url.endsWith('/src/ui.tsx')
      ? {
          format: 'module',
          shortCircuit: true,
          source: `
            export const toast = (...a) => void globalThis.avisos.push(a)
            export const copyText = async () => true`,
        }
      : nextLoad(url, context),
})

const fingir = (nome: string, value: unknown) => Object.defineProperty(globalThis, nome, { value, configurable: true, writable: true })
fingir('addEventListener', () => {})
fingir('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })

const SENHA = 'senha-de-teste'
const servidor = createApp({ db: openDb(':memory:'), password: SENHA, dist: 'dist' })
const rede = globalThis.fetch
let base = ''
let cookie = ''
let semRede = false
const pedidos: { method: string; url: string; tipo: string | null }[] = []
globalThis.fetch = async (input, init = {}) => {
  const headers = new Headers(init.headers)
  pedidos.push({ method: init.method ?? 'GET', url: String(input), tipo: headers.get('Content-Type') })
  if (semRede) throw new TypeError('fetch failed')
  headers.set('cookie', cookie)
  return rede(base + String(input), { ...init, headers })
}
async function direto(method: string, path: string, body?: unknown) {
  const res = await rede(`${base}/api/${path}`, {
    method,
    headers: { cookie, ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.equal(res.status, 200)
  return (await res.json()) as any
}
async function novaTarefa() {
  const espaco = await direto('POST', 'spaces', { name: 'Anexos', color: '#2f6fde', icon: '' })
  const { statuses } = await direto('GET', `spaces/${espaco.id}`)
  const tarefa = await direto('POST', 'tasks', { space_id: espaco.id, status_id: statuses[0].id, title: 'Com anexo' })
  return { ...tarefa, anexos: async (): Promise<number> => (await direto('GET', `spaces/${espaco.id}`)).tasks[0].files }
}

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
beforeEach(() => {
  avisos.length = pedidos.length = 0
  semRede = false
})
after(() => {
  servidor.close()
  servidor.closeAllConnections()
})

const { fileUrl, formatSize, isImage, listFiles, MAX_FILE, removeFile, uploadFile } = await import('../src/files.ts')

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

test('o tamanho em pt-BR: bytes, KB e MB, com vírgula e uma casa só abaixo de 10', () => {
  assert.equal(formatSize(0), '0 B')
  assert.equal(formatSize(820), '820 B')
  assert.equal(formatSize(1024), '1 KB')
  assert.equal(formatSize(1536), '1,5 KB')
  assert.equal(formatSize(340 * 1024), '340 KB')
  assert.equal(formatSize(2.44 * 1024 * 1024), '2,4 MB')
  assert.equal(formatSize(MAX_FILE), '10 MB')
})

test('imagem é o que o servidor reconheceu como imagem; o endereço dos bytes é /api/files/<id>', () => {
  assert.equal(isImage({ type: 'image/webp' }), true)
  assert.equal(isImage({ type: 'application/octet-stream' }), false)
  assert.equal(fileUrl(7), '/api/files/7')
})

test('arquivo acima de 10 MB é recusado antes de sair qualquer pedido', async () => {
  const grande = new File([new Uint8Array(MAX_FILE + 1)], 'grande.bin')
  assert.equal(await uploadFile('task', 1, grande), undefined)
  assert.deepEqual(avisos, [['O arquivo passa de 10 MB.', 'error']])
  assert.equal(pedidos.length, 0)
})

test('envia os bytes crus, sempre como application/octet-stream, com o nome no endereço; o anexo entra na lista e na contagem', async () => {
  const tarefa = await novaTarefa()
  // O tipo que o navegador dá ao arquivo não vai no pedido: com text/plain o servidor recusaria o envio.
  const foto = await uploadFile('task', tarefa.id, new File([PNG], 'foto de férias & cia.png', { type: 'image/png' }))
  const nota = await uploadFile('task', tarefa.id, new File(['oi'], 'nota.txt', { type: 'text/plain' }))
  assert.deepEqual(avisos, [])
  assert.deepEqual([foto!.name, foto!.type, foto!.size, isImage(foto!)], ['foto de férias & cia.png', 'image/png', PNG.length, true])
  assert.deepEqual([nota!.name, isImage(nota!)], ['nota.txt', false])
  assert.deepEqual(pedidos.map((p) => [p.method, p.tipo]), [['POST', 'application/octet-stream'], ['POST', 'application/octet-stream']])
  assert.equal(pedidos[0]!.url, `/api/files?kind=task&id=${tarefa.id}&name=foto%20de%20f%C3%A9rias%20%26%20cia.png`)
  assert.deepEqual((await listFiles('task', tarefa.id)).map((f) => f.id), [foto!.id, nota!.id])
  assert.equal(await tarefa.anexos(), 2)
})

test('recusa do servidor vira aviso com o motivo dele (arquivo vazio)', async () => {
  const tarefa = await novaTarefa()
  assert.equal(await uploadFile('task', tarefa.id, new File([], 'vazio.txt')), undefined)
  assert.deepEqual(avisos, [['Arquivo vazio.', 'error']])
})

test('sem conexão: "Anexos precisam de conexão.", na hora e sem ficar tentando', async () => {
  semRede = true
  assert.equal(await uploadFile('task', 1, new File([PNG], 'foto.png')), undefined)
  assert.deepEqual(avisos, [['Anexos precisam de conexão.', 'error']])
  assert.equal(pedidos.length, 1)
})

test('remover mostra "Anexo removido · Desfazer", e desfazer traz o anexo de volta', async () => {
  const tarefa = await novaTarefa()
  const foto = (await uploadFile('task', tarefa.id, new File([PNG], 'foto.png')))!
  assert.equal(await removeFile(foto), true)
  assert.deepEqual(await listFiles('task', tarefa.id), [])
  assert.equal(await tarefa.anexos(), 0)
  assert.equal(avisos.length, 1)
  const [texto, tipo, opcoes] = avisos[0]!
  assert.deepEqual([texto, tipo, opcoes!.action!.label], ['Anexo removido', 'info', 'Desfazer'])

  await opcoes!.action!.run()
  assert.deepEqual((await listFiles('task', tarefa.id)).map((f) => f.id), [foto.id])
  assert.equal(await tarefa.anexos(), 1)

  // Removido em outro aparelho nesse meio-tempo: remover aqui dá no que a pessoa queria, sem aviso de erro.
  await direto('DELETE', `files/${foto.id}`)
  avisos.length = 0
  assert.equal(await removeFile(foto), true)
  assert.deepEqual(avisos.map((a) => a[0]), ['Anexo removido'])
})
