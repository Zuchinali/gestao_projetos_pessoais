import type { ClipboardEvent, DragEvent, KeyboardEvent } from 'react'
import type { FileInfo } from '../shared/types.ts'
import { fileUrl, isImage, uploadFile } from './files.ts'
import {
  continueList, fileMark, indentList, insertLink, insertMarks, pasteLink, swapMark, toggleWrap, uploadMark, type Edit,
} from './md-edit.ts'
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

/** De quem são os arquivos colados ou soltos no campo: o doc, ou a tarefa da descrição. */
export type FileOwner = { kind: FileInfo['owner_kind']; id: number }
/** Sem dono, ou com a tarefa ainda não criada no servidor (id provisório, negativo), não há onde guardar o arquivo. */
const canAttach = (owner?: FileOwner | null): owner is FileOwner => !!owner && owner.id > 0

/** Troca o marcador pelo resultado do envio sem tirar o foco nem a rolagem de onde estão. */
function settle(el: HTMLTextAreaElement, mark: string, result: string) {
  const edit = swapMark(el.value, el.selectionStart, el.selectionEnd, mark, result)
  if (!edit || !el.isConnected) return
  if (document.activeElement === el) {
    const top = el.scrollTop
    applyEdit(el, edit)
    el.scrollTop = top
  } else {
    // O foco está em outro campo (ou o texto está escondido, em "Visualizar"): execCommand escreveria lá, e
    // setSelectionRange pode puxar o foco para cá. 'preserve' mantém a seleção deste campo, mas deixaria o resultado
    // selecionado se o cursor estava no marcador (onde o envio o deixou): aí ele vai para o fim, como em swapMark.
    // O evento avisa o React como se fosse digitação.
    const after = edit.start === edit.from + edit.insert.length
    el.setRangeText(edit.insert, edit.from, edit.to, after ? 'end' : 'preserve')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

/**
 * Os envios desta aba, contados: o número faz de cada marcador um texto único. Duas colagens sobem ao mesmo tempo, e
 * com marcadores iguais o resultado que chegasse primeiro entraria no lugar do outro.
 */
let uploads = 0

/**
 * Envia os arquivos ao dono, um após o outro, e escreve cada um no cursor: imagem como ![nome](/api/files/<id>), o
 * resto como link [nome](/api/files/<id>). Enquanto sobe, fica no lugar um marcador ("![Enviando nome… 3]()"); se o envio
 * falha, o marcador some (o aviso de erro é o de uploadFile). O texto muda pelo próprio campo (onChange), então quem
 * grava é o rascunho de sempre. A promessa termina quando o último arquivo foi resolvido; nunca falha.
 * ponytail: o campo precisa continuar na tela até lá. Se ele sair antes (outro doc aberto, painel fechado), o marcador
 * fica no texto e o arquivo fica guardado sem ser citado; se incomodar, manter o campo montado até a promessa terminar.
 * ponytail: imagem tirada do texto continua guardada no servidor até o dono ser excluído de vez (ou, na tarefa, até ser
 * removida na lista de anexos); se o espaço em disco pesar, apagar os anexos de doc que o texto não cita mais.
 */
export async function attachFiles(el: HTMLTextAreaElement, owner: FileOwner, files: File[]): Promise<void> {
  const marks = files.map((file) => uploadMark(file.name, uploads++))
  runMd(el, (_, start, end) => insertMarks(start, end, marks))
  for (const [i, file] of files.entries()) {
    if (!el.isConnected) return // o campo saiu da tela: os arquivos que faltam não teriam onde entrar

    const info = await uploadFile(owner.kind, owner.id, file)
    settle(el, marks[i]!, info ? fileMark(info.name, fileUrl(info.id), isImage(info)) : '')
  }
}

/**
 * As ajudas de escrita de um <textarea> de Markdown (texto do doc, descrição da tarefa): lista que continua no Enter,
 * Tab e Shift+Tab recuam o item, Ctrl+B / I / K, e colar um endereço sobre a seleção faz o link.
 * Uso: <textarea onKeyDown={mdArea.onKeyDown} onPaste={mdArea.onPaste} />. Fora de um item de lista o Tab segue
 * movendo o foco.
 * Com o dono dos arquivos, colar ou soltar um arquivo o envia e o escreve no texto (attachFiles):
 *   onPaste={(e) => mdArea.onPaste(e, owner)} onDrop={(e) => mdArea.onDrop(e, owner)}
 *   onDragOver={(e) => mdArea.onDragOver(e, owner)} onDragLeave={mdArea.onDragLeave}
 * onPaste e onDrop devolvem a promessa de attachFiles quando enviam algo. Sem dono (ou com id provisório) tudo se
 * comporta como antes. Com arquivo por cima o campo ganha data-over="true"; o realce é do CSS de cada tela.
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
  onPaste(e: ClipboardEvent<HTMLTextAreaElement>, owner?: FileOwner | null) {
    const clip = e.clipboardData.getData('text/plain')
    const files = [...e.clipboardData.files]
    // Só quando não veio texto: Word e planilha põem uma imagem do trecho copiado junto com o texto, e ali vale o texto.
    if (!clip && files.length && canAttach(owner)) {
      e.preventDefault()
      return attachFiles(e.currentTarget, owner, files)
    }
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
  onDragOver(e: DragEvent<HTMLTextAreaElement>, owner?: FileOwner | null) {
    // Texto arrastado segue como sempre; só arquivo é aceito aqui.
    if (!canAttach(owner) || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    e.currentTarget.dataset.over = 'true'
  },
  onDragLeave(e: DragEvent<HTMLTextAreaElement>) {
    delete e.currentTarget.dataset.over
  },
  onDrop(e: DragEvent<HTMLTextAreaElement>, owner?: FileOwner | null) {
    delete e.currentTarget.dataset.over
    const files = [...e.dataTransfer.files]
    if (!files.length || !canAttach(owner)) return
    e.preventDefault()
    return attachFiles(e.currentTarget, owner, files)
  },
}
