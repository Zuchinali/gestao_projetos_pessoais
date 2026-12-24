import DOMPurify from 'dompurify'
import { marked } from 'marked'

/**
 * Markdown → HTML seguro. Único lugar do app que gera HTML a partir de texto.
 * `checkable` deixa as caixas de "- [ ]" clicáveis; cada uma leva data-task com sua ordem no texto (0, 1, 2…).
 */
export function renderMarkdown(source: string, { checkable = false } = {}): string {
  const html = marked.parse(source, { gfm: true, breaks: true, async: false })
  const root = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select'],
    FORBID_ATTR: ['style'],
    SANITIZE_NAMED_PROPS: true,
  })
  const box = document.createElement('div')
  if (root) box.append(root)
  for (const a of box.querySelectorAll('a[href]')) {
    // Um link #ancora mudaria a rota do app, que também vive depois do #.
    if (a.getAttribute('href')!.startsWith('#')) a.removeAttribute('href')
    else {
      a.setAttribute('target', '_blank')
      a.setAttribute('rel', 'noopener noreferrer')
    }
  }
  let n = 0
  for (const input of box.querySelectorAll('input')) {
    if (input.getAttribute('type') !== 'checkbox') {
      input.remove()
      continue
    }
    input.toggleAttribute('disabled', !checkable)
    input.setAttribute('data-task', String(n++))
    input.setAttribute('aria-label', input.closest('li')?.textContent?.trim().slice(0, 80) || 'Item')
  }
  return box.innerHTML
}
