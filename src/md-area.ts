import type { ClipboardEvent, KeyboardEvent } from 'react'
import { continueList, indentList, insertLink, pasteLink, toggleWrap, type Edit } from './md-edit.ts'
import { internalHref } from './markdown.ts'

/** Um comando de md-edit.ts sobre o texto e a seleção. null = não se aplica aqui, e a tecla faz o de sempre. */
export type MdCommand = (text: string, start: number, end: number) => Edit | null

/** Ctrl (ou ⌘) + a letra, em todo campo de Markdown. */
export const MD_KEYS = {
  b: (t, s, e) => toggleWrap(t, s, e, '**'),
  i: (t, s, e) => toggleWrap(t, s, e, '*'),
  k: insertLink,
} satisfies Record<string, MdCommand>

/** execCommand é antigo, mas é o único jeito de mexer no texto sem apagar o histórico do Ctrl+Z. */
function applyEdit(el: HTMLTextAreaElement, { from, to, insert, start, end }: Edit) {
  el.focus()
  el.setSelectionRange(from, to)
  const done =
    el.value.slice(from, to) === insert ||
    (insert ? document.execCommand('insertText', false, insert) : document.execCommand('delete'))
  if (!done) {
    el.setRangeText(insert, from, to)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  el.setSelectionRange(start, end)
}

/** Aplica o comando à seleção do campo. false = não se aplicava, e nada mudou. */
export function runMd(el: HTMLTextAreaElement, command: MdCommand): boolean {
  const edit = command(el.value, el.selectionStart, el.selectionEnd)
  if (edit) applyEdit(el, edit)
  return edit !== null
}

/**
 * As ajudas de escrita de um <textarea> de Markdown (texto do doc, descrição da tarefa): lista que continua no Enter,
 * Tab e Shift+Tab recuam o item, Ctrl+B / I / K, e colar um endereço sobre a seleção faz o link.
 * Uso: <textarea onKeyDown={mdArea.onKeyDown} onPaste={mdArea.onPaste} />. Fora de um item de lista o Tab segue
 * movendo o foco.
 */
export const mdArea = {
  onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.altKey) return
    const el = e.currentTarget
    const mod = e.ctrlKey || e.metaKey
    const key = e.key.toLowerCase()
    // O link sempre se aplica: Ctrl+K num campo de Markdown nunca chega a um atalho global (ele sai com defaultPrevented).
    const handled = mod
      ? !e.shiftKey && Object.hasOwn(MD_KEYS, key) && runMd(el, MD_KEYS[key as keyof typeof MD_KEYS])
      : e.key === 'Tab'
        ? runMd(el, (t, s, end) => indentList(t, s, end, e.shiftKey))
        : !e.shiftKey && e.key === 'Enter' && runMd(el, continueList)
    if (handled) e.preventDefault()
  },
  onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const clip = e.clipboardData.getData('text/plain')
    // Link do próprio app (o de "Copiar link") fica guardado só com o #: vale em qualquer endereço por onde o app abrir.
    const inner = internalHref(clip.trim(), location.href)
    const paste = (t: string, s: number, end: number) => {
      const edit = pasteLink(t, s, end, clip)
      if (!edit || !inner) return edit
      const insert = `[${t.slice(s, end)}](${inner})`
      return { ...edit, insert, start: s + insert.length, end: s + insert.length }
    }
    if (runMd(e.currentTarget, paste)) e.preventDefault()
  },
}
