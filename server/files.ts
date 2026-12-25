// Anexos: o que não depende do banco. As rotas ficam em api.ts (tabela files) e a leitura do corpo em app.ts.
import type { ServerResponse } from 'node:http'

export const MAX_FILE = 10 * 1024 * 1024
export const TOO_BIG = 'O arquivo passa de 10 MB.'
export const MAX_FILES = 50

/** Os únicos tipos que o navegador mostra na tela. Todo o resto só baixa. */
const IMAGE = /^image\/(png|jpeg|gif|webp)$/

/**
 * O tipo pelos primeiros bytes, nunca pelo que o navegador declarou nem pelo nome. Só as quatro imagens que não
 * carregam script são reconhecidas; SVG, HTML, PDF e o que mais vier viram application/octet-stream.
 */
export function sniff(data: Uint8Array): string {
  const head = Buffer.from(data.buffer, data.byteOffset, Math.min(data.length, 12)).toString('latin1')
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (/^GIF8[79]a/.test(head)) return 'image/gif'
  if (/^RIFF[^]{4}WEBP/.test(head)) return 'image/webp'
  return 'application/octet-stream'
}

/** O nome como vai ser guardado: só o último pedaço do caminho, sem caracteres de controle, até 200 caracteres. */
export function fileName(raw: string): string {
  const last = raw.split(/[\\/]/).pop()!.replace(/\p{Cc}/gu, '').trim()
  // Corta por caractere inteiro: meio emoji no fim não é texto válido, e o cabeçalho do download não aceitaria.
  return [...last].slice(0, 200).join('').trim() || 'arquivo'
}

/**
 * Entrega os bytes de um anexo. O conteúdo veio de fora, então nunca roda como página do app: tipo fixo sem adivinhação
 * (nosniff), sem script nem acesso à sessão (CSP sandbox) e, fora as imagens, sempre como download.
 * O navegador guarda a resposta, mas pergunta antes de cada uso (no-cache + ETag): sem sessão a pergunta dá 401, e nada
 * do que já foi visto abre depois de sair. A etiqueta leva a hora do envio porque restaurar um backup faz os ids voltarem.
 * `ifNoneMatch`: o cabeçalho If-None-Match do pedido; se é a etiqueta deste anexo, vai só o 304, sem os bytes.
 * ponytail: os bytes são lidos do banco mesmo quando a resposta é 304; se pesar, perguntar só id e created_at antes.
 */
export function sendFile(res: ServerResponse, file: { id: number; created_at: string; name: string; type: string; data: Uint8Array }, ifNoneMatch = '') {
  const cache = { ETag: `"${file.id}-${file.created_at}"`, 'Cache-Control': 'private, no-cache' }
  if (ifNoneMatch.includes(cache.ETag)) return void res.writeHead(304, cache).end()
  // O nome só vai codificado (RFC 5987): nada de aspas, quebra de linha ou acento cru no cabeçalho.
  const name = encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  res.writeHead(200, {
    ...cache,
    'Content-Type': file.type,
    'Content-Length': file.data.length,
    'Content-Disposition': `${IMAGE.test(file.type) ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(file.data)
}
