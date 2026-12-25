import { marked, type Token, type Tokens } from 'marked'

/** Troca text[from, to) por `insert` e deixa selecionado [start, end), já contando no texto novo. */
export type Edit = { from: number; to: number; insert: string; start: number; end: number }

// citação · recuo · marcador (ou número e pontuação) · espaço · caixa de tarefa
const LIST = /^((?: {0,3}> ?)*)([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/
const QUOTE = /^(?: {0,3}> ?)*/

const lineStart = (text: string, pos: number) => text.lastIndexOf('\n', pos - 1) + 1
const lineEnd = (text: string, pos: number) => {
  const i = text.indexOf('\n', pos)
  return i < 0 ? text.length : i
}

/** Reescreve as linhas tocadas pela seleção. O cursor mantém a distância até o fim da linha dele. */
function editLines(text: string, start: number, end: number, change: (line: string) => string): Edit {
  const from = lineStart(text, start)
  // Uma seleção que termina no começo da linha seguinte não inclui essa linha.
  const to = lineEnd(text, end > start && text[end - 1] === '\n' ? end - 1 : end)
  const before = text.slice(from, to).split('\n')
  const after = before.map(change)
  const move = (pos: number) => {
    let a = from
    let b = from
    for (let i = 0; i < before.length; i++) {
      const was = before[i]!.length
      const now = after[i]!.length
      if (pos <= a + was) return b + Math.max(0, now - (a + was - pos))
      a += was + 1
      b += now + 1
    }
    return b
  }
  return { from, to, insert: after.join('\n'), start: move(start), end: move(end) }
}

/** Liga ou desliga **negrito**, *itálico* ou `código` na seleção. */
export function toggleWrap(text: string, start: number, end: number, mark: '**' | '*' | '`'): Edit {
  while (start < end && /\s/.test(text[start]!)) start++
  while (end > start && /\s/.test(text[end - 1]!)) end--
  const ch = mark[0]!
  const n = mark.length
  const run = (pos: number, step: 1 | -1) => {
    let count = 0
    while (text[step > 0 ? pos + count : pos - 1 - count] === ch) count++
    return count
  }
  // ***x*** é negrito e itálico ao mesmo tempo: o total de asteriscos diz o que já está ligado.
  const isOn = (count: number) => (mark === '*' ? count % 2 === 1 : count >= n)
  const inner = text.slice(start, end)

  if (isOn(Math.min(run(start, -1), run(end, 1)))) {
    return { from: start - n, to: end + n, insert: inner, start: start - n, end: end - n }
  }
  const inside = Math.min(run(start, 1), run(end, -1))
  if (inner.length > inside * 2 && isOn(inside)) {
    return { from: start, to: end, insert: inner.slice(n, -n), start, end: end - 2 * n }
  }
  return { from: start, to: end, insert: mark + inner + mark, start: start + n, end: end + n }
}

/** Código: na mesma linha usa `x`; em várias linhas, um bloco com cercas. */
export function toggleCode(text: string, start: number, end: number): Edit {
  if (!text.slice(start, end).includes('\n')) return toggleWrap(text, start, end, '`')
  const from = lineStart(text, start)
  const to = lineEnd(text, text[end - 1] === '\n' ? end - 1 : end)
  const body = text.slice(from, to)
  const fenced = /^```[^\n]*\n([\s\S]*)\n```$/.exec(body)
  if (fenced) return { from, to, insert: fenced[1]!, start: from, end: from + fenced[1]!.length }
  return { from, to, insert: `\`\`\`\n${body}\n\`\`\``, start: from + 4, end: from + 4 + body.length }
}

export type LineKind = 'heading' | 'list' | 'task' | 'quote'

/** Liga ou desliga o tipo das linhas selecionadas. Título alterna entre os níveis 1, 2, 3 e nenhum. */
export function toggleLines(text: string, start: number, end: number, kind: LineKind): Edit {
  const from = lineStart(text, start)
  const lines = text.slice(from, lineEnd(text, end)).split('\n')
  const filled = lines.filter((l) => l.trim())
  const skip = (line: string) => lines.length > 1 && !line.trim()

  if (kind === 'heading') {
    const level = /^(#{1,6}) /.exec(filled[0] ?? '')?.[1]!.length ?? 0
    const prefix = level >= 3 ? '' : `${'#'.repeat(level + 1)} `
    return editLines(text, start, end, (l) => (skip(l) ? l : prefix + l.replace(/^#{1,6} +/, '')))
  }
  if (kind === 'quote') {
    const on = filled.length > 0 && filled.every((l) => l.startsWith('>'))
    return editLines(text, start, end, (l) => (on ? l.replace(/^> ?/, '') : skip(l) ? l : `> ${l}`))
  }
  const isKind = (l: string) => {
    const m = LIST.exec(l)
    return Boolean(m && (kind === 'task' ? m[7] : m[3] && !m[7]))
  }
  const marker = filled.length > 0 && filled.every(isKind) ? '' : kind === 'task' ? '- [ ] ' : '- '
  return editLines(text, start, end, (l) => {
    if (skip(l)) return l
    const m = LIST.exec(l)
    const head = m ? m[1]! + m[2]! : /^((?: {0,3}> ?)*)[ \t]*/.exec(l)![0]
    return head + marker + l.slice(m ? m[0].length : head.length)
  })
}

/** Link com o endereço (ou o texto, se nada estava selecionado) pronto para ser digitado por cima. */
export function insertLink(text: string, start: number, end: number): Edit {
  const label = text.slice(start, end)
  if (isUrl(label)) return { from: start, to: end, insert: `[](${linkTarget(label)})`, start: start + 1, end: start + 1 }
  if (!label) return { from: start, to: end, insert: '[texto](url)', start: start + 1, end: start + 6 }
  return { from: start, to: end, insert: `[${label}](url)`, start: end + 3, end: end + 6 }
}

/** Colar um endereço sobre um texto selecionado. null = colar normal. */
export function pasteLink(text: string, start: number, end: number, clip: string): Edit | null {
  const label = text.slice(start, end)
  if (!label.trim() || label.includes('\n') || !isUrl(clip) || isUrl(label)) return null
  const insert = `[${label}](${linkTarget(clip)})`
  return { from: start, to: end, insert, start: start + insert.length, end: start + insert.length }
}

const isUrl = (s: string) => /^https?:\/\/\S+$/i.test(s.trim()) && URL.canParse(s.trim())
const linkTarget = (s: string) => s.trim().replaceAll('(', '%28').replaceAll(')', '%29')

/**
 * Nome de arquivo como texto de link ou de imagem. Com a barra na frente, nada nele abre ou fecha link, imagem, código
 * ou HTML; quebra de linha vira espaço. "_" e "~" ficam como estão: no máximo mudam o estilo de um pedaço do nome.
 */
export const escapeLabel = (name: string) => name.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\\[\]()<>&`*]/g, '\\$&')

/**
 * O que fica no texto enquanto o arquivo sobe. Sem endereço, a visualização mostra só a frase (markdown.ts).
 * `n` distingue os marcadores de envios com o mesmo nome (toda captura de tela colada se chama "image.png").
 */
export const uploadMark = (name: string, n = 0) => `![Enviando ${escapeLabel(name)}…${n ? ` ${n}` : ''}]()`

/** O arquivo já enviado: a imagem aparece no texto; qualquer outro tipo vira link. */
export const fileMark = (name: string, url: string, image: boolean) => `${image ? '!' : ''}[${escapeLabel(name)}](${url})`

/** Os marcadores no lugar da seleção, um por linha, com o cursor depois do último. */
export function insertMarks(start: number, end: number, marks: string[]): Edit {
  const insert = marks.join('\n')
  return { from: start, to: end, insert, start: start + insert.length, end: start + insert.length }
}

/**
 * Troca o marcador pelo resultado do envio ('' se falhou). A seleção fica onde estava, só deslocada pela diferença de
 * tamanho. null = o marcador não está mais no texto (foi apagado enquanto o arquivo subia): nada a fazer.
 */
export function swapMark(text: string, start: number, end: number, mark: string, result: string): Edit | null {
  const from = text.indexOf(mark)
  if (from < 0) return null
  const to = from + mark.length
  const move = (pos: number) => (pos <= from ? pos : pos >= to ? pos + result.length - mark.length : from + result.length)
  return { from, to, insert: result, start: move(start), end: move(end) }
}

/** Enter dentro de um item de lista: abre o próximo item, ou encerra a lista se o item está vazio. null = Enter normal. */
export function continueList(text: string, start: number, end: number): Edit | null {
  if (start !== end) return null
  const from = lineStart(text, start)
  const to = lineEnd(text, start)
  const m = LIST.exec(text.slice(from, to))
  if (!m || start < from + m[0].length) return null
  if (!text.slice(from + m[0].length, to).trim()) {
    const at = from + m[1]!.length
    return { from: at, to, insert: '', start: at, end: at }
  }
  const marker = m[3] ?? `${Number(m[4]) + 1}${m[5]}`
  const insert = `\n${m[1]}${m[2]}${marker}${m[6]}${m[7] ? '[ ] ' : ''}`
  return { from: start, to: start, insert, start: start + insert.length, end: start + insert.length }
}

/** Tab e Shift+Tab num item de lista. null = não é item (ou já está na margem): o Tab segue movendo o foco. */
export function indentList(text: string, start: number, end: number, outdent: boolean): Edit | null {
  const from = lineStart(text, start)
  const item = LIST.exec(text.slice(from, lineEnd(text, start)))
  if (!item) return null
  const indent = item[2]!.length
  if (outdent && !indent) return null

  // O item acima diz até onde ir: filho dele ao recuar, irmão dele ao voltar.
  let above: RegExpExecArray | null = null
  for (let to = from - 1; to >= 0; ) {
    const at = lineStart(text, to)
    const line = text.slice(at, to)
    const m = LIST.exec(line)
    if (m && (outdent ? m[2]!.length < indent : m[2]!.length <= indent)) {
      above = m
      break
    }
    if (!m && /^\S/.test(line)) break
    to = at - 1
  }
  const aboveIndent = above?.[2]!.length ?? 0
  const markerWidth = above ? (above[3] ?? above[4]! + above[5]!).length + 1 : 2
  const target = outdent ? aboveIndent : Math.max(indent, aboveIndent + markerWidth)
  const number = outdent && above?.[4] ? Number(above[4]) + 1 : 1

  let first = true
  return editLines(text, start, end, (line) => {
    if (!line.trim()) return line
    const quote = QUOTE.exec(line)![0]
    let rest = line.slice(quote.length)
    if (first && target !== indent) rest = rest.replace(/^([ \t]*)\d{1,9}(?=[.)])/, `$1${number}`)
    first = false
    if (target >= indent) return quote + ' '.repeat(target - indent) + rest
    const spaces = /^[ \t]*/.exec(rest)![0].length
    return quote + rest.slice(Math.min(spaces, indent - target))
  })
}

const HTML_CHECKBOX = /<input\b[^>]*\btype\s*=\s*["']?checkbox\b/gi

/**
 * Marca ou desmarca a n-ésima caixa do HTML gerado por renderMarkdown (data-task). Quem diz o que é caixa é o
 * próprio marked, então "- [ ]" dentro de código não conta. Os trechos aninhados perdem o recuo e o ">" no caminho,
 * mas nunca uma quebra de linha: por isso cada caixa é localizada pelo número da linha.
 */
export function toggleTask(source: string, n: number): string {
  const text = source.replace(/\r\n?/g, '\n')
  // Linha de cada caixa; -1 para as escritas como HTML puro, que aparecem na tela mas não têm "[ ]" para trocar.
  const boxes: number[] = []
  const walk = (tokens: Token[], line: number) => {
    for (const token of tokens) {
      if (token.type === 'checkbox') boxes.push(line)
      else if (token.type === 'html') {
        for (const _ of token.raw.replace(/<!--[\s\S]*?-->/g, '').matchAll(HTML_CHECKBOX)) boxes.push(-1)
      } else if (token.type === 'list') walk((token as Tokens.List).items, line)
      else if (token.type === 'table') {
        const { header, rows } = token as Tokens.Table
        for (const cell of [header, ...rows].flat()) walk(cell.tokens, line)
      } else if ('tokens' in token && token.tokens) walk(token.tokens, line)
      line += token.raw.split('\n').length - 1
    }
  }
  walk(marked.lexer(text, { gfm: true, breaks: true }), 0)

  const line = boxes[n]
  if (line === undefined || line < 0) return source
  const lines = text.split('\n')
  const flipped = lines[line]!.replace(
    /^((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)\[([ xX])\]/,
    (_, head: string, mark: string) => `${head}[${mark === ' ' ? 'x' : ' '}]`,
  )
  if (flipped === lines[line]) return source
  lines[line] = flipped
  return lines.join('\n')
}

/** Nome de arquivo aceito por Windows, macOS e Linux. */
export const fileName = (title: string) =>
  (title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/^\.+|[. ]+$/g, '') || 'doc') + '.md'

/** Endereço http/https completo, ou null. Aceita "exemplo.com" e completa com https://. */
export function toUrl(input: string): string | null {
  const s = input.trim()
  const hasScheme = /^https?:\/\//i.test(s)
  // "javascript:", "mailto:", "ftp://"…; "exemplo.com:8080" é porta, não esquema.
  if (!s || (!hasScheme && /^[a-z][a-z\d+.-]*:(?!\d)/i.test(s))) return null
  const full = hasScheme ? s : `https://${s}`
  if (!URL.canParse(full)) return null
  const url = new URL(full)
  if (!hasScheme && (url.username || !/\.|^localhost$/.test(url.hostname))) return null
  return url.href
}

/**
 * As linhas coladas no campo de subtarefa, uma por item: sai o marcador de lista ("- ", "* ", "1. ") e a caixa ("[x] "),
 * que diz se já está feita. Linha vazia não conta.
 */
export function pastedItems(clip: string): { title: string; done: boolean }[] {
  return clip.split(/\r?\n/).flatMap((line) => {
    const [, box, text] = /^\s*(?:(?:[-*+•]|\d+[.)])\s+)?(?:\[([ xX])\]\s+)?(.*)$/.exec(line)!
    const title = text!.trim().slice(0, 500)
    return title ? [{ title, done: Boolean(box?.trim()) }] : []
  })
}
