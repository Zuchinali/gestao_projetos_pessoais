import {
  ArrowLeft, Bold, CloudOff, Code, Columns2, Copy, CopyPlus, Download, Eye, FileText, FileUp, FileX, FolderInput, Heading, History as HistoryIcon, ImagePlus,
  Italic, Link, List, ListTodo, MoreHorizontal, Paperclip, Pencil, Pin, PinOff, Plus, Printer, TextQuote, Trash2,
} from 'lucide-react'
import {
  useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ChangeEvent, type MouseEvent,
} from 'react'
import { flushSync } from 'react-dom'
import type { Doc, DocMeta } from '../../shared/types.ts'
import { getNet, useNet, write } from '../api.ts'
import { formatDue, today } from '../dates.ts'
import { useDraft } from '../draft.ts'
import { plain } from '../filter.ts'
import { renderMarkdown } from '../markdown.ts'
import { attachFiles, MD_KEYS, mdArea, runMd, type FileOwner, type MdCommand } from '../md-area.ts'
import { fileName, toggleCode, toggleLines, toggleTask } from '../md-edit.ts'
import { go, href } from '../router.ts'
import { dropRecent } from '../recents.ts'
import { copyTitle, type SpaceStore } from '../store.ts'
import { confirmDialog, copyText, EmptyState, IconButton, Menu, recall, remember, showImage, toast, useMedia } from '../ui.tsx'
import { DocFiles } from './DocFiles.tsx'
import { DocHistory } from './DocHistory.tsx'
import { pickSpace } from './task-actions.tsx'
import { GrowText, oneLine } from './TaskPanel.tsx'
import './Docs.css'

const MAX_CONTENT = 2_000_000

/** UTF-8, UTF-16 com marca no início ou o ANSI do Bloco de Notas antigo. */
function decode(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes)
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' })

/** "14:32" se foi hoje; senão "Ontem" ou a data curta. */
function formatWhen(iso: string): string {
  const at = new Date(iso)
  const day = at.toLocaleDateString('sv') // o sueco escreve AAAA-MM-DD
  return day === today() ? at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : formatDue(day)
}

export function Docs({ store, docId }: { store: SpaceStore; docId: number | null }) {
  const { spaceId, createDoc, data: { docs } } = store
  // Celular deitado: uma coisa por vez, como em pé. Pelo tamanho do aparelho (device-*), e não o da janela: no tablet, o
  // teclado aberto encolhe a janela, e a lista sumiria com o campo em uso. O iPhone não troca as medidas ao deitar: daí as duas.
  const wide = useMedia('(min-width: 761px) and (min-device-width: 481px) and (min-device-height: 481px)')
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  // Os fixados primeiro. Depois por título: ordenada por alteração, a lista pularia a cada gravação automática.
  const sorted = useMemo(() => docs.toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || collator.compare(a.title, b.title) || a.id - b.id), [docs])
  // Filtro por título, sem acento nem caixa. Com poucos docs o campo só ocuparia lugar (e some junto com o filtro).
  const [query, setQuery] = useState('')
  const canFilter = docs.length > 8
  const shown = useMemo(() => {
    const words = canFilter ? plain(query).split(/\s+/).filter(Boolean) : []
    if (!words.length) return sorted
    return sorted.filter((d) => {
      const title = plain(d.title)
      return words.every((w) => title.includes(w))
    })
  }, [sorted, canFilter, query])

  const latestId = docs[0]?.id
  useEffect(() => {
    if (wide && docId === null && latestId) go({ spaceId, tab: 'docs', itemId: latestId }, { replace: true })
  }, [wide, docId, latestId, spaceId])

  async function addDoc() {
    setBusy(true)
    const doc = await createDoc({ title: 'Sem título' })
    setBusy(false)
    if (!doc) return
    go({ spaceId, tab: 'docs', itemId: doc.id })
  }

  async function importFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])]
    e.target.value = '' // permite escolher o mesmo arquivo de novo
    setBusy(true)
    let last: DocMeta | undefined
    let count = 0
    for (const file of files) {
      try {
        // Nenhum caractere ocupa mais de 4 bytes: acima disso nem vale a pena ler.
        const content = file.size > MAX_CONTENT * 4 ? null : decode(await file.arrayBuffer()).replace(/\r\n?/g, '\n')
        if (content === null || content.length > MAX_CONTENT) {
          toast(`"${file.name}" passa do limite de 2 milhões de caracteres.`, 'error')
          continue
        }
        const title = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 300) || 'Sem título'
        const doc = await createDoc({ title, content })
        if (doc) {
          last = doc
          count++
        }
      } catch {
        toast(`Não deu para ler "${file.name}".`, 'error')
      }
    }
    setBusy(false)
    if (count > 1) toast(`${count} docs importados.`)
    if (last) go({ spaceId, tab: 'docs', itemId: last.id })
  }

  const newButton = (
    <button type="button" className="btn btn-primary" disabled={busy} onClick={addDoc}><Plus size={16} /> Novo doc</button>
  )
  const picker = (
    <input ref={fileInput} type="file" hidden multiple accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={importFiles} />
  )

  if (!docs.length && docId === null) {
    return (
      <EmptyState icon={<FileText size={24} />} title="Nenhum doc ainda">
        <p>Guarde notas, atas e planos em Markdown. O texto é salvo enquanto você digita.</p>
        <div className="docs-empty-actions">
          {newButton}
          <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current!.click()}><FileUp size={16} /> Importar .md</button>
        </div>
        {picker}
      </EmptyState>
    )
  }

  return (
    <div className={wide ? 'docs docs-wide' : 'docs'}>
      {(wide || docId === null) && (
        <nav className="docs-side" aria-label="Docs">
          <div className="docs-side-head">
            {newButton}
            <IconButton label="Importar arquivos .md" disabled={busy} onClick={() => fileInput.current!.click()}><FileUp size={18} /></IconButton>
            {picker}
          </div>
          {canFilter && (
            <div className="docs-filter">
              {/* O único type="search" da tela: é ele que a tecla "/" foca (ouvinte de atalhos do App). */}
              <input
                className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder="Filtrar por título" aria-label="Filtrar docs por título"
              />
              <p className="sr-only" role="status">{query.trim() && `${shown.length} de ${docs.length} docs`}</p>
            </div>
          )}
          {sorted.length > 0 && !shown.length ? (
            <p className="docs-none muted">Nenhum doc com “{query.trim()}” no título.</p>
          ) : (
            <ul className="docs-list">
              {shown.map((d) => (
                <li key={d.id}>
                  <a className="docs-item" href={href({ spaceId, tab: 'docs', itemId: d.id })} aria-current={d.id === docId ? 'page' : undefined}>
                    <span className="docs-item-title">{d.pinned && <Pin size={13} aria-hidden />}{d.title}{d.pinned && <span className="sr-only"> (fixado)</span>}</span>
                    <time className="docs-item-when num" dateTime={d.updated_at}>{formatWhen(d.updated_at)}</time>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </nav>
      )}
      {docId !== null && <DocPane key={docId} store={store} id={docId} wide={wide} />}
    </div>
  )
}

function DocPane({ store, id, wide }: { store: SpaceStore; id: number; wide: boolean }) {
  // undefined = carregando; null = não abriu
  const [doc, setDoc] = useState<Doc | null>()
  const [attempt, setAttempt] = useState(0)
  const { spaceId } = store
  const loadDoc = useRef(store.loadDoc)
  const listed = store.data.docs.some((d) => d.id === id)
  const offline = useNet((n) => n.offline)
  useEffect(() => {
    let stale = false
    void loadDoc.current(id).then(async (d) => {
      // O doc existe e a lista desta tela não o tem: foi criado em outro aparelho (e aberto pela busca, que pergunta ao
      // servidor). A lista é relida antes de o editor abrir; sem ela, ele daria o doc por excluído e não gravaria.
      if (d && !listed) await store.reload()
      if (stale) return
      // Mudou de espaço: o endereço antigo (link copiado, abertos há pouco) leva ao lugar novo.
      if (d && d.space_id !== spaceId) return go({ spaceId: d.space_id, tab: 'docs', itemId: id }, { replace: true })
      if (!d && !listed) void dropRecent({ kind: 'doc', id })
      setDoc(d)
    })
    return () => {
      stale = true
    }
  }, [id, spaceId, attempt])

  // Recém-criado e ainda intocado, venha do botão "Novo doc" ou da paleta: abre em Editar, com o título selecionado.
  // Qualquer edição sobe o rev; o doc importado traz o nome do arquivo.
  if (doc) return <Editor store={store} doc={doc} isNew={doc.rev === 1 && !doc.content && doc.title === 'Sem título'} wide={wide} />
  // Sem conexão e nada veio: este aparelho não tem cópia do doc (com cópia, loadDoc já teria respondido). A leitura
  // segue esperando a conexão, e o doc abre sozinho quando ela voltar; o botão só tenta na hora.
  if (doc === undefined && offline) {
    return (
      <div className="docs-offline">
        <EmptyState icon={<CloudOff size={24} />} title="Sem conexão">
          <p role="status">Este doc ainda não foi aberto neste aparelho. Ele aparece quando a conexão voltar.</p>
          <div className="docs-empty-actions">
            <button type="button" className="btn btn-primary" onClick={() => setAttempt(attempt + 1)}>Tentar de novo</button>
            {!wide && <button type="button" className="btn" onClick={() => go({ spaceId, tab: 'docs' }, { replace: true })}>Ver os docs</button>}
          </div>
        </EmptyState>
      </div>
    )
  }
  if (doc === undefined) return <p className="docs-loading" role="status">Carregando…</p>
  return (
    <EmptyState icon={<FileX size={24} />} title={listed ? 'Não deu para abrir este doc' : 'Este doc não existe mais'}>
      <div className="docs-empty-actions">
        {listed && (
          <button type="button" className="btn btn-primary" onClick={() => { setDoc(undefined); setAttempt(attempt + 1) }}>Tentar de novo</button>
        )}
        {(!wide || !listed) && (
          <button type="button" className="btn" onClick={() => go({ spaceId, tab: 'docs' }, { replace: true })}>Ver os docs</button>
        )}
      </div>
    </EmptyState>
  )
}

type Mode = 'edit' | 'split' | 'view'
const MODES: { value: Mode; label: string; icon: typeof Eye }[] = [
  { value: 'edit', label: 'Editar', icon: Pencil },
  { value: 'split', label: 'Dividido', icon: Columns2 },
  { value: 'view', label: 'Visualizar', icon: Eye },
]
const MODE_KEY = 'modo-docs'

// Os atalhos de teclado (key) e o que cada um faz moram em md-area.ts, que a descrição da tarefa também usa.
const COMMANDS: { label: string; icon: typeof Bold; key?: keyof typeof MD_KEYS; run: MdCommand }[] = [
  { label: 'Negrito', icon: Bold, key: 'b', run: MD_KEYS.b },
  { label: 'Itálico', icon: Italic, key: 'i', run: MD_KEYS.i },
  { label: 'Título', icon: Heading, run: (t, s, e) => toggleLines(t, s, e, 'heading') },
  { label: 'Lista', icon: List, run: (t, s, e) => toggleLines(t, s, e, 'list') },
  { label: 'Lista de tarefas', icon: ListTodo, run: (t, s, e) => toggleLines(t, s, e, 'task') },
  { label: 'Link', icon: Link, key: 'k', run: MD_KEYS.k },
  { label: 'Código', icon: Code, run: toggleCode },
  { label: 'Citação', icon: TextQuote, run: (t, s, e) => toggleLines(t, s, e, 'quote') },
]
const MOD = /Mac|iP(hone|ad)/.test(navigator.userAgent) ? '⌘' : 'Ctrl+'

function Editor({ store, doc, isNew, wide }: { store: SpaceStore; doc: Doc; isNew: boolean; wide: boolean }) {
  const { id } = doc
  const { spaceId } = store
  const meta = store.data.docs.find((d) => d.id === id)
  const gone = !meta

  const alive = useRef(true)
  const discard = useRef(false)
  const rescued = useRef(false)
  const syncing = useRef<Promise<void>>(null)
  const latest = useRef({ title: doc.title, content: doc.content, clean: true, gone })
  const conflictRef = useRef<Doc>(null)
  const [conflict, setConflictState] = useState<Doc | null>(null)
  const setConflict = (theirs: Doc | null) => {
    conflictRef.current = theirs
    setConflictState(theirs)
  }

  /** Sumiu da lista: antes de dizer que foi excluído, confere se só mudou de espaço em outro aparelho. */
  const [deleted, setDeleted] = useState(false)
  useEffect(() => {
    setDeleted(false)
    if (!gone || discard.current) return
    let live = true
    void store.loadDoc(id).then((d) => {
      if (!live) return
      if (d && d.space_id !== spaceId) go({ spaceId: d.space_id, tab: 'docs', itemId: id }, { replace: true })
      else setDeleted(true)
    })
    return () => {
      live = false
    }
  }, [gone])

  // Precisa vir antes dos useDraft: ao sair da tela eles gravam o que falta, e save() tem de saber que já não há
  // onde mostrar um conflito.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  /** A tela fechou e o servidor não aceitou o texto: guarda numa cópia em vez de perder. */
  function rescue() {
    const { title, content } = latest.current
    const theirs = conflictRef.current
    if (rescued.current || discard.current || (theirs?.title === title.trim() && theirs.content === content)) return
    rescued.current = true
    const name = copyTitle(title)
    void store.createDoc({ title: name, content }).then((copy) => {
      if (copy) toast(`O doc original mudou em outro aparelho. Seu texto ficou em "${name}".`)
    })
  }

  async function save(patch: { title?: string; content?: string }): Promise<boolean> {
    if (syncing.current) await syncing.current
    // Com conflito aberto ou doc excluído, insistir só repetiria o erro.
    const result = conflictRef.current || latest.current.gone ? null : await store.saveDoc(id, patch)
    if (result?.ok) return true
    if (!alive.current) {
      if (result?.conflict) conflictRef.current = result.conflict
      rescue()
    } else if (result?.conflict) setConflict(result.conflict)
    else if (result) void store.reload() // talvez tenha sido excluído em outro aparelho
    return false
  }

  const title = useDraft(doc.title, (text) => save({ title: text.trim() }), { required: true })
  const content = useDraft(doc.content, (text) => save({ content: text }))
  const clean = title.state === 'saved' && content.state === 'saved'
  useLayoutEffect(() => {
    latest.current = { title: title.text, content: content.text, clean, gone }
  })

  // Mudou em outro aparelho e aqui não há nada pendente: traz o texto novo em silêncio.
  const listRev = meta?.rev ?? 0
  useEffect(() => {
    if (!clean || conflict || syncing.current || listRev <= (store.knownRev(id) ?? Infinity)) return
    const sync = async () => {
      const theirs = await store.loadDoc(id)
      if (!theirs) return
      const mine = latest.current
      if (mine.clean) {
        title.reset(theirs.title)
        content.reset(theirs.content)
      } else if (mine.title.trim() !== theirs.title || mine.content !== theirs.content) {
        // Você começou a digitar enquanto a versão nova chegava. loadDoc já adotou a versão dela, então salvar
        // agora passaria por cima: quem decide é você.
        setConflict(theirs)
      }
    }
    syncing.current = sync().finally(() => {
      syncing.current = null
    })
  }, [listRev, clean, conflict])

  function keepMine() {
    if (!conflict) return
    store.keepMine(conflict)
    setConflict(null)
    // A base passa a ser a versão do servidor; só o que difere dela é gravado.
    for (const [draft, theirs] of [[title, conflict.title], [content, conflict.content]] as const) {
      const mine = draft.text
      draft.reset(theirs)
      draft.setText(mine)
      void draft.flush()
    }
  }
  async function takeTheirs() {
    const ok = await confirmDialog({
      title: 'Usar a outra versão?',
      message: 'O texto que está nesta tela será descartado. Se quiser guardá-lo, copie antes.',
      action: 'Usar a outra versão',
    })
    const theirs = conflictRef.current
    if (!ok || !theirs || !alive.current) return
    store.keepMine(theirs)
    setConflict(null)
    title.reset(theirs.title)
    content.reset(theirs.content)
  }
  async function saveAsNew() {
    const copy = await store.createDoc({ title: title.text.trim() || 'Sem título', content: content.text })
    if (!copy) return
    discard.current = true
    go({ spaceId, tab: 'docs', itemId: copy.id }, { replace: true })
  }

  function flushAll() {
    void title.flush()
    void content.flush()
  }
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      void title.flush()
      void content.flush()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [title.flush, content.flush])

  function download() {
    const url = URL.createObjectURL(new Blob([content.text], { type: 'text/markdown;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = fileName(title.text)
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  /** Sem confirmação: o doc vai para a lixeira, e a store mostra "Doc excluído · Desfazer". */
  function remove() {
    // Grava antes de excluir: é o texto gravado que vai para a lixeira, e é ele que o "Desfazer" traz de volta.
    flushAll()
    discard.current = true
    // A lista precisa já estar sem este doc quando a rota mudar, senão ele seria reaberto como o mais recente.
    flushSync(() => void store.removeDoc(id))
    // Sai do doc que não existe mais: no celular fica a lista; na tela larga, Docs abre o mais recente dos que sobraram.
    go({ spaceId, tab: 'docs' }, { replace: true })
  }

  /** Cópia deste texto, no mesmo espaço. ponytail: as imagens são as do original; excluído de vez, elas somem das duas. */
  async function duplicate() {
    const copy = await store.createDoc({ title: `${(title.text.trim() || 'Sem título').slice(0, 290)} (cópia)`, content: content.text })
    if (!copy) return
    toast('Doc duplicado.')
    if (alive.current) go({ spaceId, tab: 'docs', itemId: copy.id })
  }
  const move = () => pickSpace({
    from: spaceId,
    text: `“${title.text.trim() || 'Sem título'}” vai para o espaço escolhido, com os anexos e o histórico.`,
    move: async (to) => {
      // O texto da tela é gravado antes: depois de mudar de espaço, este editor não existe mais.
      if (!latest.current.clean && getNet().offline) toast('Sem conexão: o doc muda de espaço quando ela voltar.')
      await Promise.all([title.flush(), content.flush()])
      if (conflictRef.current || latest.current.gone) return
      // Conferido agora: num campo pode ter entrado texto enquanto a gravação do outro viajava.
      if (!title.settled() || !content.settled()) return void toast('O doc não foi movido: ainda há texto não salvo nele. Tente de novo.', 'error')
      discard.current = true
      let moved: Promise<unknown>
      flushSync(() => { moved = store.moveDocToSpace(id, to.id) })
      if (alive.current) go({ spaceId, tab: 'docs' }, { replace: true })
      if (await moved!) {
        toast(`Movido para ${to.name}`, 'info', { action: { label: 'Abrir', run: () => go({ spaceId: to.id, tab: 'docs', itemId: id }) } })
      }
    },
  })

  const [files, setFiles] = useState(false)
  const [history, setHistory] = useState(false)
  function openHistory() {
    // O que está na tela é gravado antes: só o que o servidor já tem fica guardado quando uma versão é restaurada.
    flushAll()
    setHistory(true)
  }
  /** Troca o doc pela versão escolhida (a atual vai para o histórico, no servidor). false = não restaurou; o aviso já apareceu. */
  async function restoreVersion(versionId: number): Promise<boolean> {
    if (!latest.current.clean || conflictRef.current || latest.current.gone) {
      toast('Ainda há texto não salvo neste doc. Feche o histórico, espere aparecer "Salvo" e tente de novo.', 'error')
      return false
    }
    let restored: Doc
    try {
      restored = await write<Doc>('POST', `docs/${id}/versions/${versionId}/restore`, () => ({}))
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Não deu para restaurar.', 'error')
      return false
    }
    if (!alive.current) return true
    if (latest.current.clean && !conflictRef.current) {
      // A tela passa a editar a versão que o servidor devolveu, com o rev dela: a próxima gravação não vira conflito.
      store.keepMine(restored)
      title.reset(restored.title)
      content.reset(restored.content)
      toast('Versão restaurada.')
    } else {
      // A resposta demorou (conexão caiu no meio), a janela foi fechada e você voltou a digitar: quem decide é você.
      setConflict(restored)
    }
    void store.reload() // a lista ainda mostra o título e a data de antes
    return true
  }

  const canSplit = useMedia('(min-width: 1100px)')
  const [savedMode, setSavedMode] = useState<Mode>(() => {
    const stored = MODES.find((m) => m.value === recall(MODE_KEY))?.value ?? 'edit'
    return isNew && stored === 'view' ? 'edit' : stored
  })
  const mode = savedMode === 'split' && !canSplit ? 'edit' : savedMode
  const pickMode = (next: Mode) => {
    remember(MODE_KEY, next)
    setSavedMode(next)
  }

  const titleInput = useRef<HTMLTextAreaElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  // Arquivo colado, solto ou escolhido no botão "Imagem" fica guardado neste doc e entra no texto (md-area.ts).
  const owner: FileOwner = { kind: 'doc', id }
  const imageInput = useRef<HTMLInputElement>(null)
  function pickImages(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])]
    e.target.value = '' // permite escolher a mesma imagem de novo
    if (files.length) void attachFiles(textarea.current!, owner, files)
  }
  useEffect(() => {
    if (!isNew) return
    titleInput.current!.focus()
    titleInput.current!.select()
  }, [isNew])

  /** Imprimir pede o texto pronto, e não o Markdown: em Editar, a visualização é montada só para o papel. */
  const [printing, setPrinting] = useState<false | 'menu' | 'navegador'>(false)
  const showPreview = mode !== 'edit' || printing
  const deferred = useDeferredValue(content.text)
  const html = useMemo(() => ({ __html: showPreview ? renderMarkdown(deferred, { checkable: true }) : '' }), [showPreview, deferred])
  const preview = useRef<HTMLDivElement>(null)
  const refocus = useRef<string>(null)
  // Ctrl+P: o navegador já está imprimindo, e a visualização tem de estar pronta quando este aviso termina.
  useEffect(() => {
    const before = () => flushSync(() => setPrinting((p) => p || 'navegador'))
    const done = () => setPrinting(false)
    addEventListener('beforeprint', before)
    addEventListener('afterprint', done)
    return () => {
      removeEventListener('beforeprint', before)
      removeEventListener('afterprint', done)
    }
  }, [])
  useEffect(() => {
    if (printing !== 'menu') return
    let live = true
    const images = [...(preview.current?.querySelectorAll('img') ?? [])]
    // decode() busca a imagem mesmo escondida; a que não carregar não segura a impressão.
    const ready = Promise.all(images.map((i) => ((i.loading = 'eager'), i.decode().catch(() => {}))))
    void Promise.race([ready, new Promise((r) => setTimeout(r, 8000))]).then(() => live && print())
    return () => {
      live = false
    }
  }, [printing])
  function onPreviewClick(e: MouseEvent) {
    const box = e.target as HTMLElement
    // Imagem que é um link segue o link.
    if (box instanceof HTMLImageElement && !box.closest('a')) return showImage(box.src, box.alt)
    const n = box.dataset.task
    if (n === undefined) return
    // Quem marca a caixa é o texto; ela é redesenhada a partir dele.
    e.preventDefault()
    if (deferred !== content.text) return
    refocus.current = n
    content.setText(toggleTask(content.text, Number(n)))
  }
  // O HTML novo troca a caixa clicada por outra: devolve o foco, para seguir pelo teclado.
  useLayoutEffect(() => {
    if (refocus.current === null) return
    preview.current?.querySelector<HTMLElement>(`[data-task="${refocus.current}"]`)?.focus({ preventScroll: true })
    refocus.current = null
  }, [html])

  const untitled = !title.text.trim()
  const states = [title.state, content.state]
  const failed = !conflict && !gone && states.includes('error')
  const status = conflict || gone || failed ? 'Não salvo' : states.includes('saving') ? 'Salvando…' : clean ? 'Salvo' : 'Não salvo'

  return (
    <article className="docs-doc" aria-label={title.text}>
      <div className="docs-bar">
        {!wide && (
          <a className="icon-btn" href={href({ spaceId, tab: 'docs' })} aria-label="Voltar para a lista" title="Voltar para a lista"><ArrowLeft size={18} /></a>
        )}
        <div className="segments" role="group" aria-label="Modo de exibição">
          {MODES.filter((m) => canSplit || m.value !== 'split').map(({ value, label, icon: Icon }) => (
            <button key={value} type="button" aria-pressed={mode === value} onClick={() => pickMode(value)}><Icon size={15} aria-hidden /> {label}</button>
          ))}
        </div>
        <span className={conflict || gone || failed ? 'docs-status unsaved' : 'docs-status'}>{status}</span>
        {failed && <button type="button" className="btn btn-ghost" onClick={flushAll}>Tentar de novo</button>}
        <Menu
          label="Opções do doc"
          trigger={<MoreHorizontal size={18} />}
          items={[
            { label: 'Histórico', icon: <HistoryIcon size={16} />, disabled: gone, onSelect: openHistory },
            { label: 'Anexos', icon: <Paperclip size={16} />, disabled: gone, onSelect: () => setFiles(true) },
            { label: meta?.pinned ? 'Desafixar' : 'Fixar no topo', icon: meta?.pinned ? <PinOff size={16} /> : <Pin size={16} />, disabled: gone, onSelect: () => void store.pinDoc(id, !meta?.pinned) },
            'separator',
            { label: 'Duplicar', icon: <CopyPlus size={16} />, onSelect: () => void duplicate() },
            { label: 'Copiar link', icon: <Link size={16} />, disabled: gone, onSelect: () => void copyText(new URL(href({ spaceId, tab: 'docs', itemId: id }), location.href).href) },
            { label: 'Mover para outro espaço…', icon: <FolderInput size={16} />, disabled: gone || Boolean(conflict), onSelect: move },
            'separator',
            { label: 'Imprimir', icon: <Printer size={16} />, disabled: !content.text.trim(), onSelect: () => setPrinting('menu') },
            { label: 'Baixar .md', icon: <Download size={16} />, onSelect: download },
            'separator',
            { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, disabled: gone, onSelect: remove },
          ]}
        />
      </div>

      {(conflict || (gone && deleted)) && (
        <div className="docs-notice" role="alert">
          <p>{gone ? 'Este doc foi excluído em outro aparelho.' : 'Este doc foi alterado em outro aparelho.'}</p>
          <div className="docs-notice-actions">
            {gone ? (
              <button type="button" className="btn btn-primary" onClick={saveAsNew}>Salvar como novo doc</button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={keepMine}>Ficar com o meu texto</button>
            )}
            <button type="button" className="btn" onClick={() => copyText(content.text)}><Copy size={16} /> Copiar o meu texto</button>
            {!gone && <button type="button" className="btn" onClick={takeTheirs}>Usar a outra versão</button>}
          </div>
        </div>
      )}

      {mode !== 'view' && (
        <div className="docs-tools" role="toolbar" aria-label="Formatação">
          {COMMANDS.map(({ label, icon: Icon, key, run: command }) => (
            <IconButton
              key={label} label={key ? `${label} (${MOD}${key.toUpperCase()})` : label}
              // Sem isto o clique tiraria o foco do texto (e fecharia o teclado do celular).
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => runMd(textarea.current!, command)}
            >
              <Icon size={17} />
            </IconButton>
          ))}
          {/* No celular não dá para colar nem arrastar: a imagem vem da galeria ou da câmera. */}
          <IconButton label="Imagem" onMouseDown={(e) => e.preventDefault()} onClick={() => imageInput.current!.click()}>
            <ImagePlus size={17} />
          </IconButton>
          <input ref={imageInput} type="file" hidden multiple accept="image/*" aria-label="Imagem" onChange={pickImages} />
        </div>
      )}

      <div className="docs-title">
        {/* Cresce com o texto: no celular, um título comum não cabe em uma linha. */}
        <GrowText
          ref={titleInput} label="Título do doc" value={title.text} onChange={(e) => title.setText(oneLine(e.target.value))} onBlur={title.flush}
          placeholder="Sem título" maxLength={300} autoComplete="off" enterKeyHint="next"
          aria-invalid={untitled} aria-describedby={untitled ? 'docs-title-note' : undefined}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            if (mode === 'view') e.currentTarget.blur()
            else textarea.current!.focus()
          }}
        />
        {untitled && <p id="docs-title-note" className="form-error" role="alert">Título vazio não é salvo: ao sair do campo, volta o anterior.</p>}
      </div>

      <div className="docs-panes">
        {/* Fica montada (só escondida) ao visualizar, para não perder o Ctrl+Z nem a posição. */}
        <textarea
          ref={textarea} className="docs-text" hidden={mode === 'view'} value={content.text}
          onChange={(e) => content.setText(e.target.value)} onBlur={content.flush} onKeyDown={mdArea.onKeyDown}
          onPaste={(e) => void mdArea.onPaste(e, owner)} onDrop={(e) => void mdArea.onDrop(e, owner)}
          onDragOver={(e) => mdArea.onDragOver(e, owner)} onDragLeave={mdArea.onDragLeave}
          aria-label="Texto do doc em Markdown" placeholder="Escreva em Markdown…"
        />
        {showPreview && (
          <div className={mode === 'edit' ? 'docs-preview paper' : 'docs-preview'} tabIndex={0} role="region" aria-label="Visualização">
            {deferred.trim() ? (
              <div ref={preview} className="md" onClick={onPreviewClick} dangerouslySetInnerHTML={html} />
            ) : (
              <p className="muted">Nada para mostrar ainda.</p>
            )}
          </div>
        )}
      </div>
      {files && <DocFiles docId={id} content={content.text} onClose={() => setFiles(false)} />}
      {history && (
        <DocHistory docId={id} title={title.text.trim()} onRestore={restoreVersion} onClose={() => setHistory(false)} />
      )}
    </article>
  )
}
