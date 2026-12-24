import { BookmarkIcon, Copy, MoreHorizontal, Pencil, Plus, Search, SearchX, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Bookmark } from '../../shared/types.ts'
import { plain } from '../filter.ts'
import { toUrl } from '../md-edit.ts'
import type { SpaceStore } from '../store.ts'
import { confirmDialog, copyText, Dialog, EmptyState, Field, Menu } from '../ui.tsx'
import './Bookmarks.css'


const domainOf = (url: string) => new URL(url).hostname.replace(/^www\./, '')
/** http/https, "www." e a barra final não fazem um link ser outro. */
const linkKey = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

/** O que o diálogo edita: um bookmark existente, ou um novo (com o link colado, se houver). */
type Editing = { bookmark: Bookmark } | { url: string }

export function Bookmarks({ store }: { store: SpaceStore }) {
  const { bookmarks } = store.data
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Editing | null>(null)

  const found = useMemo(() => {
    const words = plain(query).split(/\s+/).filter(Boolean)
    return bookmarks.filter((b) => {
      const text = plain(`${b.title} ${b.description} ${b.url}`)
      return words.every((w) => text.includes(w))
    })
  }, [bookmarks, query])

  // Colar um link em qualquer lugar da tela já abre o diálogo preenchido.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const inField = (e.target as Element | null)?.closest?.('input, textarea, [contenteditable]')
      if (inField || document.querySelector('dialog[open]')) return
      const clip = e.clipboardData?.getData('text/plain').trim() ?? ''
      const url = /\s/.test(clip) ? null : toUrl(clip)
      if (!url) return
      e.preventDefault()
      setEditing({ url })
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [])

  /**
   * Sem pergunta: a store mostra "Bookmark excluído · Desfazer". O foco, que o menu acabou de devolver ao botão dele,
   * sumiria com o cartão e iria para o começo da página: vai para o link vizinho ou, sem vizinho, para "Novo bookmark".
   */
  function remove(b: Bookmark) {
    const card = document.activeElement?.closest('li')
    const near = (card?.nextElementSibling ?? card?.previousElementSibling)?.querySelector('a')
    void store.removeBookmark(b.id)
    requestAnimationFrame(() => (near ?? document.querySelector<HTMLElement>('.marks .btn-primary'))?.focus())
  }

  const newButton = (
    <button type="button" className="btn btn-primary" onClick={() => setEditing({ url: '' })}><Plus size={16} /> Novo bookmark</button>
  )

  return (
    <div className="marks">
      {bookmarks.length === 0 ? (
        <EmptyState icon={<BookmarkIcon size={24} />} title="Nenhum bookmark ainda">
          <p>Reúna aqui os links deste espaço. Você também pode colar um link direto nesta tela.</p>
          {newButton}
        </EmptyState>
      ) : (
        <>
          <div className="marks-bar">
            <div className="marks-search">
              <Search size={16} aria-hidden />
              <input
                className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar" aria-label="Buscar bookmarks"
              />
            </div>
            {newButton}
          </div>
          <p className="sr-only" role="status">{query.trim() && `${found.length} de ${bookmarks.length} bookmarks`}</p>
          {found.length === 0 ? (
            <EmptyState icon={<SearchX size={24} />} title="Nenhum resultado">
              <p>Nada combina com “{query.trim()}” no título, na descrição ou no link.</p>
              <button type="button" className="btn" onClick={() => setQuery('')}>Limpar busca</button>
            </EmptyState>
          ) : (
            <ul className="marks-grid">
              {found.map((b) => (
                <li key={b.id} className="marks-card">
                  <SiteIcon key={b.url} bookmark={b} />
                  <div className="marks-info">
                    <a className="marks-title" href={b.url} target="_blank" rel="noopener noreferrer">{b.title}</a>
                    <span className="marks-domain">{domainOf(b.url)}</span>
                    {b.description && <p className="marks-desc">{b.description}</p>}
                  </div>
                  <Menu
                    label={`Opções de ${b.title}`}
                    trigger={<MoreHorizontal size={16} />}
                    items={[
                      { label: 'Editar', icon: <Pencil size={16} />, onSelect: () => setEditing({ bookmark: b }) },
                      { label: 'Copiar link', icon: <Copy size={16} />, onSelect: () => void copyText(b.url) },
                      'separator',
                      { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, onSelect: () => remove(b) },
                    ]}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {editing && (
        <BookmarkDialog store={store} editing={editing} onClose={() => setEditing(null)} onCreated={() => setQuery('')} />
      )}
    </div>
  )
}

function SiteIcon({ bookmark: { url, title } }: { bookmark: Bookmark }) {
  const [failed, setFailed] = useState(false)
  const { host } = new URL(url)
  return failed ? (
    <span className="marks-icon" aria-hidden>{[...title.trim()][0]?.toUpperCase()}</span>
  ) : (
    <img
      className="marks-icon" src={`https://${host}/favicon.ico`} alt="" width={32} height={32}
      loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)}
    />
  )
}

function BookmarkDialog({ store, editing, onClose, onCreated }: {
  store: SpaceStore; editing: Editing; onClose: () => void; onCreated: () => void
}) {
  const current = 'bookmark' in editing ? editing.bookmark : null
  const [url, setUrl] = useState(current?.url ?? ('url' in editing ? editing.url : ''))
  const [title, setTitle] = useState(current?.title ?? '')
  const [description, setDescription] = useState(current?.description ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const urlInput = useRef<HTMLInputElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  // autoFocus não serve: o React foca antes de a janela abrir, e ao abrir o foco vai para o botão Fechar.
  const startOnTitle = useRef(Boolean(url) && !current)
  useEffect(() => (startOnTitle.current ? titleInput : urlInput).current!.focus(), [])

  const valid = toUrl(url)
  const twin = valid && store.data.bookmarks.find((b) => b.id !== current?.id && linkKey(b.url) === linkKey(valid))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!valid) {
      setError(url.trim() ? 'Este link não é válido. Use algo como exemplo.com ou https://exemplo.com.' : 'Informe o link.')
      urlInput.current!.focus()
      return
    }
    setBusy(true)
    const body = { url: valid, title: title.trim() || domainOf(valid), description: description.trim() }
    const saved = await (current ? store.updateBookmark(current.id, body) : store.createBookmark(body))
    setBusy(false)
    // Recusado: o aviso já apareceu e o que foi digitado continua aqui. Sem o campo, a janela já foi fechada.
    if (!saved || !urlInput.current) return
    if (!current) onCreated()
    onClose()
  }

  const started = useRef([url, title, description].join('\n'))
  const asking = useRef(false)
  async function leave() {
    // Enviando: o texto já está na fila e não se perde.
    if (busy || [url, title, description].join('\n') === started.current) return onClose()
    if (asking.current) return
    asking.current = true
    const ok = await confirmDialog({ title: 'Descartar este bookmark?', message: 'O que você digitou não foi salvo.', action: 'Descartar' })
    asking.current = false
    if (ok) onClose()
  }

  return (
    <Dialog title={current ? 'Editar bookmark' : 'Novo bookmark'} onClose={leave}>
      <form className="marks-form" noValidate onSubmit={submit}>
        <div className="marks-field">
          {/* O erro é o hint do Field: fica ligado ao campo e é lido na hora. Sem erro, o campo é descrito pelo aviso de link repetido. */}
          <Field label="Link" hint={error || undefined}>
            <input
              ref={urlInput} className="input" type="url" inputMode="url" value={url} maxLength={2000} placeholder="exemplo.com"
              autoCapitalize="none" autoComplete="off" spellCheck={false}
              onChange={(e) => { setUrl(e.target.value); setError('') }}
              aria-invalid={Boolean(error)} aria-describedby="marks-url-note"
            />
          </Field>
          <p id="marks-url-note" className="field-hint" role="status">{twin && `Este link já está neste espaço, em “${twin.title}”.`}</p>
        </div>
        <Field label="Título">
          <input
            ref={titleInput} className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300}
            placeholder={valid ? domainOf(valid) : 'Se ficar vazio, usa o domínio'} autoComplete="off"
          />
        </Field>
        <Field label="Descrição">
          <textarea className="input" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </Field>
        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={leave}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Salvando…' : current ? 'Salvar' : 'Criar bookmark'}</button>
        </footer>
      </form>
    </Dialog>
  )
}
