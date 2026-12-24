import assert from 'node:assert/strict'
import { test } from 'node:test'
import { internalHref } from '../src/markdown.ts'

// renderMarkdown precisa de um navegador (o dompurify não limpa nada sem DOM): que "javascript:" e "onerror" saem
// inertes quem confere é o teste de tela (test/e2e). Aqui fica a decisão pura: o link é do app ou é de fora?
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
