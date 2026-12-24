import assert from 'node:assert/strict'
import { test } from 'node:test'
import { marked } from 'marked'
import {
  continueList, fileName, indentList, insertLink, pasteLink, toggleCode, toggleLines, toggleTask, toggleWrap, toUrl,
  type Edit,
} from '../src/md-edit.ts'

/** "a [b] c" → texto e seleção; "a | c" → cursor. ‹ › marcam a seleção para não brigar com o Markdown. */
function at(marked: string): [string, number, number] {
  const start = marked.search(/[‹|]/)
  const text = marked.replace(/[‹›|]/g, '')
  const end = marked.includes('›') ? marked.indexOf('›') - 1 : start
  return [text, start, end]
}
function show(text: string, e: Edit | null): string | null {
  if (!e) return null
  const out = text.slice(0, e.from) + e.insert + text.slice(e.to)
  return e.start === e.end
    ? `${out.slice(0, e.start)}|${out.slice(e.start)}`
    : `${out.slice(0, e.start)}‹${out.slice(e.start, e.end)}›${out.slice(e.end)}`
}
const run = (input: string, fn: (t: string, s: number, e: number) => Edit | null) => {
  const [t, s, e] = at(input)
  return show(t, fn(t, s, e))
}

test('negrito, itálico e código ligam e desligam', () => {
  const bold = (i: string) => run(i, (t, s, e) => toggleWrap(t, s, e, '**'))
  const italic = (i: string) => run(i, (t, s, e) => toggleWrap(t, s, e, '*'))
  assert.equal(bold('um ‹dois› três'), 'um **‹dois›** três')
  assert.equal(bold('um ‹dois ›três'), 'um **‹dois›** três')
  assert.equal(bold('um **‹dois›** três'), 'um ‹dois› três')
  assert.equal(bold('um ‹**dois**› três'), 'um ‹dois› três')
  assert.equal(bold('a |b'), 'a **|**b')
  assert.equal(bold('a **|**b'), 'a |b')
  assert.equal(italic('**‹dois›**'), '***‹dois›***')
  assert.equal(italic('***‹dois›***'), '**‹dois›**')
  assert.equal(bold('*‹dois›*'), '***‹dois›***')
  assert.equal(run('‹x›', toggleCode), '`‹x›`')
  assert.equal(run('‹a\nb›', toggleCode), '```\n‹a\nb›\n```')
  assert.equal(run('‹```\na\nb\n```›', toggleCode), '‹a\nb›')
})

test('título, listas e citação valem para as linhas inteiras', () => {
  const lines = (i: string, kind: Parameters<typeof toggleLines>[3]) => run(i, (t, s, e) => toggleLines(t, s, e, kind))
  assert.equal(lines('ab|c', 'heading'), '# ab|c')
  assert.equal(lines('# ab|c', 'heading'), '## ab|c')
  assert.equal(lines('### ab|c', 'heading'), 'ab|c')
  assert.equal(lines('|', 'list'), '- |')
  assert.equal(lines('‹a\n\nb›\nc', 'list'), '- ‹a\n\n- b›\nc')
  assert.equal(lines('- ‹a\n- b›', 'list'), '‹a\nb›')
  assert.equal(lines('- ‹a\n- b›', 'task'), '- [ ] ‹a\n- [ ] b›')
  assert.equal(lines('- [x] ‹a›', 'list'), '- ‹a›')
  assert.equal(lines('  1. a|', 'task'), '  - [ ] a|')
  assert.equal(lines('‹a\nb›', 'quote'), '> ‹a\n> b›')
  assert.equal(lines('> ‹a\n> b›', 'quote'), '‹a\nb›')
})

test('links', () => {
  assert.equal(run('ver ‹isto›', insertLink), 'ver [isto](‹url›)')
  assert.equal(run('|', insertLink), '[‹texto›](url)')
  assert.equal(run('‹https://a.com›', insertLink), '[|](https://a.com)')
  const paste = (i: string, clip: string) => run(i, (t, s, e) => pasteLink(t, s, e, clip))
  assert.equal(paste('ver ‹isto› já', ' https://a.com/x_(y)\n'), 'ver [isto](https://a.com/x_%28y%29)| já')
  assert.equal(paste('ver |', 'https://a.com'), null)
  assert.equal(paste('‹isto›', 'texto comum'), null)
  assert.equal(paste('‹https://b.com›', 'https://a.com'), null)
})

test('Enter continua ou encerra a lista', () => {
  const enter = (i: string) => run(i, continueList)
  assert.equal(enter('- a|'), '- a\n- |')
  assert.equal(enter('* a|b'), '* a\n* |b')
  assert.equal(enter('  9. a|'), '  9. a\n  10. |')
  assert.equal(enter('- [x] a|'), '- [x] a\n- [ ] |')
  assert.equal(enter('> - a|'), '> - a\n> - |')
  assert.equal(enter('- a\n- |'), '- a\n|')
  assert.equal(enter('- a\n  - [ ] |'), '- a\n|')
  assert.equal(enter('|- a'), null)
  assert.equal(enter('texto|'), null)
  assert.equal(enter('- ‹a›'), null)
})

test('Tab só recua item de lista', () => {
  const tab = (i: string) => run(i, (t, s, e) => indentList(t, s, e, false))
  const back = (i: string) => run(i, (t, s, e) => indentList(t, s, e, true))
  assert.equal(tab('texto|'), null)
  assert.equal(tab('- a\n- b|'), '- a\n  - b|')
  assert.equal(tab('1. a\n2. b|'), '1. a\n   1. b|')
  assert.equal(tab('- a\n  - b|'), '- a\n  - b|', 'sem irmão acima não há mais para onde recuar')
  assert.equal(tab('- a\n‹- b\n- c›'), '- a\n  ‹- b\n  - c›')
  assert.equal(back('- a|'), null)
  assert.equal(back('- a\n  - b|'), '- a\n- b|')
  assert.equal(back('1. a\n   1. b|'), '1. a\n2. b|')
  // O resultado precisa mesmo aninhar para o marked.
  for (const src of ['- a\n- b|', '1. a\n2. b|', '10. a\n- b|', '> - a\n> - b|']) {
    assert.match(marked.parse(tab(src)!.replace('|', ''), { async: false }), /<li>a\s*<[uo]l>/, src)
  }
})

/** Estado das caixas como o marked as desenha. */
const boxes = (src: string) =>
  [...marked.parse(src, { gfm: true, breaks: true, async: false }).matchAll(/<input[^>]*checkbox[^>]*>/g)].map((m) => m[0].includes('checked'))

test('marcar a caixa certa', () => {
  assert.equal(toggleTask('- [ ] a\n- [ ] b', 1), '- [ ] a\n- [x] b')
  assert.equal(toggleTask('- [X] a', 0), '- [ ] a')
  assert.equal(toggleTask('- [ ] a [ ] b', 0), '- [x] a [ ] b')
  assert.equal(toggleTask('1. [ ] a\r\n2. [ ] b', 1), '1. [ ] a\n2. [x] b')
  assert.equal(toggleTask('- [ ] a', 5), '- [ ] a')
  assert.equal(toggleTask('<input type="checkbox">\n\n- [ ] a', 0), '<input type="checkbox">\n\n- [ ] a')
  assert.equal(toggleTask('<input type="checkbox">\n\n- [ ] a', 1), '<input type="checkbox">\n\n- [x] a')
})

test('cada clique muda só a sua caixa, em qualquer estrutura', () => {
  const pieces = [
    '- [ ] a\n  - [X] b\n    1. [ ] c\n  - [ ] d\n- [x] e',
    '```\n- [ ] cerca\n```',
    '~~~md\n- [ ] cerca\n\n- [x] outra\n~~~',
    'par\n\n    - [ ] recuo\n',
    '> - [ ] citada\n>   - [x] dentro\n>\n> - [ ] solta',
    '> > 1. [ ] duas\npreguiçosa',
    '- [ ] com código\n\n  ```\n  - [ ] não\n  ```\n\n  - [ ] sim',
    '- [ ]\n- [ ] \n- [ ] depois de vazios',
    '1. [ ] n\n2) [x] outro\n\n\n3. [ ] longe',
    '- - [ ] duplo\n* [x] estrela\n+ [ ] mais',
    '-\n  [ ] linha de baixo\n- item\n\n      - [ ] código no item',
    '| a | b |\n|---|---|\n| [ ] | `- [ ] x` |',
    '# t\n- [ ] colado no título\nlinha solta\n[ref]: http://a.com\n- [x] fim\n***',
    '\t- [ ] tab\n\n-\t[ ] tab depois',
    'texto `- [ ] x`\n- [ ] após texto\n<div>\n- [ ] html\n</div>\n\n- [ ] após html',
  ]
  // Cada peça, e cada par de peças em sequência.
  for (const a of pieces) {
    for (const b of ['', ...pieces]) {
      const src = `${a}\n\n${b}`
      const before = boxes(src)
      before.forEach((checked, i) => {
        const after = boxes(toggleTask(src, i))
        assert.deepEqual(after, before.with(i, !checked), `caixa ${i} de:\n${src}`)
      })
    }
  }
})

test('nome de arquivo e endereço', () => {
  assert.equal(fileName('Plano: fase 1/2?'), 'Plano fase 1 2.md')
  assert.equal(fileName('../..'), 'doc.md')
  assert.equal(toUrl(' exemplo.com/a b '), 'https://exemplo.com/a%20b')
  assert.equal(toUrl('exemplo.com:8080'), 'https://exemplo.com:8080/')
  assert.equal(toUrl('HTTP://Exemplo.com'), 'http://exemplo.com/')
  assert.equal(toUrl('http://localhost:3000/x'), 'http://localhost:3000/x')
  for (const s of ['', 'teste', 'duas palavras', 'javascript:alert(1)', 'mailto:a@b.com', 'a@b.com', 'ftp://a.com', 'https://']) {
    assert.equal(toUrl(s), null, s)
  }
})
