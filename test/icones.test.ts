import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { inflateSync } from 'node:zlib'

const ler = (caminho: string) => readFileSync(new URL(`../${caminho}`, import.meta.url))
const hex = (bytes: Uint8Array) => '#' + Buffer.from(bytes).toString('hex')

// --bg e --accent de src/styles.css: [clara, escura].
const token = (nome: string) => {
  const m = ler('src/styles.css').toString().match(new RegExp(`--${nome}: light-dark\\((#\\w{6}), (#\\w{6})\\)`))
  assert.ok(m, `--${nome} não está mais em light-dark(#clara, #escura): ajuste este teste e public/theme.js`)
  return [m[1]!, m[2]!] as const
}
const [bgClaro, bgEscuro] = token('bg')

const ICONES = { 'icon-192.png': 192, 'icon-512.png': 512, 'icon-maskable-512.png': 512, 'apple-touch-icon-180.png': 180 }

test('os ícones existem, têm assinatura PNG e o tamanho certo no IHDR', () => {
  for (const [nome, lado] of Object.entries(ICONES)) {
    const png = ler(`public/icons/${nome}`)
    assert.equal(png.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n', nome)
    assert.equal(png.subarray(12, 16).toString('latin1'), 'IHDR', nome)
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [lado, lado], nome)
  }
})

test('o ícone repete as cores do tema escuro: fundo --bg e barra --accent', () => {
  const png = ler('public/icons/icon-192.png')
  // Depois da assinatura (8) e do IHDR (25) vem o único IDAT: tamanho, nome, dados.
  assert.equal(png.subarray(37, 41).toString('latin1'), 'IDAT')
  const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
  const cor = (x: number, y: number) => hex(pixels.subarray(y * (192 * 4 + 1) + 1 + x * 4, y * (192 * 4 + 1) + 4 + x * 4))
  assert.equal(pixels.length, 192 * (192 * 4 + 1))
  assert.equal(cor(96, 96), token('accent')[1])
  assert.equal(cor(96, 12), bgEscuro)
})

test('o manifest instala "Projetos" com as cores do tema escuro e ícones que existem', () => {
  const manifest = JSON.parse(ler('public/manifest.webmanifest').toString())
  assert.partialDeepStrictEqual(manifest, {
    name: 'Projetos', short_name: 'Projetos', lang: 'pt-BR', start_url: '/', scope: '/', display: 'standalone',
    background_color: bgEscuro, theme_color: bgEscuro,
  })
  for (const icone of manifest.icons) {
    const lado = ICONES[icone.src.replace('/icons/', '') as keyof typeof ICONES]
    assert.equal(icone.sizes, `${lado}x${lado}`, icone.src)
  }
  assert.equal(manifest.icons.filter((i: { purpose: string }) => i.purpose === 'maskable').length, 1)
})

test('a cor da barra do navegador acompanha o --bg dos dois temas', () => {
  const tema = ler('public/theme.js').toString()
  assert.ok(tema.includes(`light: '${bgClaro}'`) && tema.includes(`dark: '${bgEscuro}'`), 'public/theme.js com cores diferentes do --bg')
  const html = ler('index.html').toString()
  assert.ok(html.includes(`<meta name="theme-color" content="${bgEscuro}" />`))
  // O meta precisa existir quando o theme.js roda.
  assert.ok(html.indexOf('name="theme-color"') < html.indexOf('src="/theme.js"'))
  for (const arquivo of ['/manifest.webmanifest', '/icons/apple-touch-icon-180.png']) assert.ok(html.includes(`href="${arquivo}"`), arquivo)
})
