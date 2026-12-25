import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { chromium, type Browser, type Page } from 'playwright-core'
import { build } from 'vite'
import { fileMark, uploadMark } from '../src/md-edit.ts'
import { internalHref } from '../src/markdown.ts'

// Primeiro a decisão pura: o link é do app ou é de fora? Depois, renderMarkdown inteiro, que precisa de um navegador
// (o dompurify não limpa nada sem DOM): ver o fim do arquivo.
const APP = 'http://localhost:5173/#/e/1/quadro'
const inside = (href: string) => internalHref(href, APP)

test('link para tarefa ou doc do app vira o endereço de dentro (sem nova aba)', () => {
  assert.equal(inside('#/e/3/docs/7'), '#/e/3/docs/7')
  assert.equal(inside('http://localhost:5173/#/e/3/quadro/9'), '#/e/3/quadro/9')
  assert.equal(inside('HTTP://LOCALHOST:5173/#/e/3/quadro/9'), '#/e/3/quadro/9')
  assert.equal(internalHref('https://projetos.exemplo.com/#/e/2/gantt/4', 'https://projetos.exemplo.com/'), '#/e/2/gantt/4')
})

test('link de fora, mesmo parecido com o do app, continua sendo de fora', () => {
  for (const href of [
    'https://exemplo.com',
    'https://exemplo.com/#/e/3/docs/7',
    'http://localhost:3000/#/e/3/docs/7', // outra porta
    'https://localhost:5173/#/e/3/docs/7', // outro protocolo
    'http://localhost:5173.exemplo.com/#/e/3/docs/7',
    '//exemplo.com/#/e/3/docs/7',
    'http://localhost:5173/', // o app, mas sem item nenhum
    'mailto:alguem@exemplo.com',
  ]) assert.equal(inside(href), null, href)
})

test('âncora comum, endereço perigoso e endereço quebrado não passam por link do app', () => {
  for (const href of [
    '#titulo',
    '#/',
    '#e/3',
    '',
    'javascript:alert(1)',
    'javascript:alert(1)#/e/3/docs/7',
    'JaVaScRiPt:alert(1)//#/e/3',
    'data:text/html,<script>alert(1)</script>#/e/3',
    'vbscript:x#/e/3',
    'http://[',
  ]) assert.equal(inside(href), null, href)
  // Página aberta de um arquivo: a origem "null" não pode casar com a de um javascript:.
  assert.equal(internalHref('javascript:alert(1)#/e/3', 'file:///C:/app/index.html'), null)
})

// renderMarkdown num navegador de verdade (Edge ou Chrome já instalado; sem nenhum, estes testes são pulados). O
// módulo é empacotado em memória pelo Vite, sem tocar na pasta dist, e roda numa página em branco de um endereço de
// mentira: nenhum pedido sai para a rede.
let motivo = ''
async function abrir(): Promise<Browser | null> {
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel, headless: true })
    } catch (err) {
      motivo = String(err).split('\n')[0]!
    }
  }
  return null
}
const browser = await abrir()
const tela = { timeout: 60_000, skip: browser ? false : `Nem o Edge nem o Chrome abriram: ${motivo}` }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
let page!: Page

before(async () => {
  if (!browser) return
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: false, lib: { entry: resolve(import.meta.dirname, '../src/markdown.ts'), formats: ['iife'], name: 'md' } },
  })
  const { output } = [built].flat()[0] as { output: { code: string }[] }
  page = await browser.newPage()
  // O anexo 1 é uma imagem que existe; qualquer outro endereço responde 404, como um anexo excluído.
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div class="md"></div>' })
    if (pathname === '/api/files/1') return route.fulfill({ contentType: 'image/png', body: PNG })
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Este anexo não existe mais."}' })
  })
  await page.goto('http://app.test/')
  await page.addScriptTag({ content: output[0]!.code })
})
after(() => browser?.close())

/** Desenha o Markdown dentro de um .md, como as telas fazem, e devolve o HTML que ficou. */
const desenhar = (fonte: string) =>
  page.evaluate((s) => {
    const box = document.querySelector('.md')!
    box.innerHTML = (window as unknown as { md: { renderMarkdown: (s: string) => string } }).md.renderMarkdown(s)
    return box.innerHTML
  }, fonte)

test('imagem de anexo sobrevive à limpeza e carrega com loading="lazy"', tela, async () => {
  const html = await desenhar(fileMark('foto (1).png', '/api/files/1', true))
  assert.equal(html.trim(), '<p><img src="/api/files/1" alt="foto (1).png" loading="lazy"></p>')
  await page.waitForFunction(() => document.querySelector('img')?.complete)
  assert.equal(await page.evaluate(() => document.querySelector('img')!.naturalWidth), 1)
})

test('link de anexo abre fora do app, em outra aba, com noopener', tela, async () => {
  await desenhar(`${fileMark('ata.pdf', '/api/files/2', false)} e [um doc](#/e/1/docs/2)`)
  const links = await page.evaluate(() => [...document.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.target, a.rel]))
  assert.deepEqual(links, [['/api/files/2', '_blank', 'noopener noreferrer'], ['#/e/1/docs/2', '', '']])
})

test('imagem que não carrega dá lugar ao texto alternativo; o marcador de envio também', tela, async () => {
  await desenhar(`${fileMark('sumiu.png', '/api/files/404', true)}\n\n![](/api/files/405)\n\n${uploadMark('nova.png')}`)
  await page.waitForFunction(() => !document.querySelector('img'))
  const caixas = await page.evaluate(() => [...document.querySelectorAll('.md-noimg')].map((e) => e.textContent))
  assert.deepEqual(caixas, ['sumiu.png', 'Imagem', 'Enviando nova.png…'])
})

test('javascript: e onerror continuam barrados, venham do texto ou do nome de um arquivo', tela, async () => {
  const nome = '"><img src=x onerror="window.__xss=1"><script>window.__xss=1</script>](javascript:window.__xss=1) [x'
  await desenhar([
    '<img src=x onerror="window.__xss=1">',
    '[x](javascript:window.__xss=1)',
    '![x](javascript:window.__xss=1)',
    '<a href="/api/files/1" onclick="window.__xss=1">y</a>',
    fileMark(nome, '/api/files/404', true),
    fileMark(nome, '/api/files/2', false),
  ].join('\n\n'))
  const achado = await page.evaluate(() => ({
    eventos: [...document.querySelectorAll('.md *')].flatMap((e) => e.getAttributeNames().filter((a) => a.startsWith('on'))),
    enderecos: [...document.querySelectorAll('.md [href], .md [src]')].map((e) => e.getAttribute('href') ?? e.getAttribute('src')),
    scripts: document.querySelectorAll('.md script').length,
    // O nome do arquivo aparece inteiro, como texto.
    nome: [...document.querySelectorAll('a')].at(-1)!.textContent,
  }))
  assert.deepEqual(achado.eventos, [])
  assert.deepEqual(achado.scripts, 0)
  assert.equal(achado.nome, nome)
  for (const endereco of achado.enderecos) assert.doesNotMatch(endereco!, /^\s*javascript:/i)
  // As imagens que não existem já falharam: se algum onerror tivesse sobrado, teria rodado.
  await page.waitForFunction(() => [...document.images].every((img) => img.complete))
  assert.equal(await page.evaluate(() => (window as { __xss?: number }).__xss), undefined)
})
