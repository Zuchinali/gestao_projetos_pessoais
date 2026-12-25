import DOMPurify from 'dompurify'
import { marked } from 'marked'

/**
 * O endereço dentro do app ("#/e/3/docs/7") quando o link aponta para uma tarefa ou um doc do próprio app, escrito só
 * com o # ou com o endereço inteiro (como sai de "Copiar link"); null para todo o resto. `base` é o endereço da página.
 */
export function internalHref(href: string, base: string): string | null {
  if (!URL.canParse(href, base)) return null
  const url = new URL(href, base)
  return /^https?:$/.test(url.protocol) && url.origin === new URL(base).origin && url.hash.startsWith('#/e/') ? url.hash : null
}

/** No lugar da imagem que não há (sem endereço, sem conexão, anexo excluído): o texto alternativo dela, numa caixa. */
function noImage(img: Element) {
  const box = document.createElement('span')
  box.className = 'md-noimg'
  box.textContent = img.getAttribute('alt') || 'Imagem'
  img.replaceWith(box)
}
// O evento "error" de uma imagem não sobe, mas desce: um ouvinte só, na captura, vale para todo .md do app (doc,
// histórico, descrição da tarefa). Sem `document` é o Node dos testes.
// ponytail: a imagem trocada não tenta de novo sozinha quando a conexão volta; ela reaparece quando o texto é
// redesenhado (editar, trocar de modo, reabrir). Se incomodar, redesenhar os .md ao voltar a conexão.
if (typeof document !== 'undefined') {
  document.addEventListener('error', ({ target }) => {
    if (target instanceof HTMLImageElement && target.closest('.md')) noImage(target)
  }, true)
}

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
    const href = a.getAttribute('href')!
    const inside = internalHref(href, location.href)
    // Tarefa ou doc do app: abre aqui mesmo, na mesma aba. Qualquer outro link #ancora mudaria a rota do app, que
    // também vive depois do #. Anexo (/api/files/<id>) não é rota do app: vai para outra aba como os links de fora, e
    // lá o servidor decide se mostra (imagem) ou baixa (o resto).
    if (inside) {
      a.setAttribute('href', inside)
      a.removeAttribute('target')
    } else if (href.startsWith('#')) a.removeAttribute('href')
    else {
      a.setAttribute('target', '_blank')
      a.setAttribute('rel', 'noopener noreferrer')
    }
  }
  for (const img of box.querySelectorAll('img')) {
    // Sem endereço não há o que carregar: é o marcador de arquivo ainda subindo ("![Enviando nome…]()", md-area.ts).
    if (!img.getAttribute('src')) noImage(img)
    else img.setAttribute('loading', 'lazy')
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
