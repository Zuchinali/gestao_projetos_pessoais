import { Search as SearchIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { plain } from '../../shared/text.ts'
import type { SearchHit } from '../../shared/types.ts'
import { read, useNet } from '../api.ts'
import { recents, type Recent } from '../recents.ts'
import { go, itemRoute } from '../router.ts'
import { Dialog, toast } from '../ui.tsx'

/** O que a paleta lista sem perguntar ao servidor: um espaço ou uma ação. `kind` é a palavra escrita antes do nome. */
export type Command = { kind: 'espaço' | 'ação'; label: string; run: () => void }

const KIND: Record<SearchHit['kind'], string> = { task: 'tarefa', doc: 'doc', bookmark: 'bookmark' }
/**
 * O texto com as palavras procuradas em destaque. A comparação é sem acento nem caixa, e as posições só valem se tirar
 * os acentos não muda o tamanho do texto; se mudar, ele vai sem destaque.
 */
export function highlight(text: string, words: string[]): ReactNode {
  text = text.normalize('NFC')
  const flat = plain(text)
  if (flat.length !== text.length || !words.length) return text
  const on = new Array<boolean>(text.length).fill(false)
  for (const w of words) for (let i = flat.indexOf(w); i >= 0; i = flat.indexOf(w, i + 1)) on.fill(true, i, i + w.length)
  const out: ReactNode[] = []
  for (let i = 0, j; i < text.length; i = j) {
    for (j = i + 1; j < text.length && on[j] === on[i]; j++);
    out.push(on[i] ? <mark key={i}>{text.slice(i, j)}</mark> : text.slice(i, j))
  }
  return out
}

type Row = { kind: string; title: string; space?: string; snippet?: string; run: () => void }

/**
 * Busca em tudo e paleta de comandos (Ctrl+K e a lupa do topo). O campo é um combobox: o foco nunca sai dele, as setas
 * mudam a opção marcada (aria-activedescendant) e Enter a abre. Com o campo vazio aparecem os abertos há pouco e os `commands`; digitar os
 * filtra (sem acento nem caixa) e, com 2 letras ou mais, soma o que o servidor achar em tarefas, docs e bookmarks.
 */
export function SearchPalette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [text, setText] = useState('')
  /** A última resposta do servidor, com a pergunta que ela responde. */
  const [found, setFound] = useState<{ q: string; hits: SearchHit[] } | null>(null)
  const [active, setActive] = useState(0)
  const [recent, setRecent] = useState<Recent[]>([])
  useEffect(() => void recents().then(setRecent), [])
  const offline = useNet((n) => n.offline)
  const id = useId()
  const list = useRef<HTMLUListElement>(null)
  const q = text.trim()
  const asking = q.length >= 2

  // Espera a digitação parar e descarta a resposta de uma pergunta que já mudou. Sem conexão não pergunta: read()
  // insistiria para sempre a cada letra. Quando a conexão volta, `offline` muda e a pergunta atual é feita.
  useEffect(() => {
    if (!asking || offline) return
    let live = true
    const timer = setTimeout(() => {
      read<SearchHit[]>(`search?q=${encodeURIComponent(q)}`).then(
        (hits) => { if (live) setFound({ q, hits }) },
        (err: Error) => { if (live) toast(err.message, 'error') },
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, asking, offline])

  const words = plain(q).split(/\s+/).filter(Boolean)
  // Enquanto a resposta nova não chega, ficam os resultados da pergunta anterior: a lista não pisca a cada letra.
  const hits = asking && !offline && found ? found.hits : []
  const matching = commands.filter((c) => {
    const label = plain(c.label)
    return words.every((w) => label.includes(w))
  })
  const opened = q ? [] : recent
  /** Quantas linhas não dependem do servidor. */
  const local = opened.length + matching.length
  const rows: Row[] = [
    ...opened.map((r) => ({ kind: KIND[r.kind], title: r.title.trim() || 'Sem título', space: r.space, run: () => go(itemRoute(r.kind, r.space_id, r.id)) })),
    ...matching.map((c) => ({ kind: c.kind, title: c.label, run: c.run })),
    ...hits.map((h) => ({
      kind: KIND[h.kind], title: h.title.trim() || 'Sem título', space: h.space, snippet: h.snippet,
      run: () => go(itemRoute(h.kind, h.space_id, h.id)),
    })),
  ]
  const at = Math.min(active, rows.length - 1)
  const status = !asking
    ? ''
    : offline
      ? 'Sem conexão: a busca precisa do servidor.'
      : found?.q !== q
        ? 'Buscando…'
        : hits.length === 0
          ? `Nada encontrado para "${q}".`
          : hits.length === 1
            ? '1 resultado'
            : `${hits.length} resultados${hits.length >= 50 ? ' (os 50 primeiros)' : ''}`

  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' })
  }, [at])

  const choose = (row: Row) => {
    onClose()
    row.run()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (rows.length) setActive((at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length)
    } else if (e.key === 'Enter') {
      // Com a resposta nova a caminho, os resultados na tela são os da pergunta anterior: Enter não abre um deles (quem
      // digita e confirma em seguida abriria o que não casa com o texto). Os comandos já estão filtrados pelo texto novo.
      if (rows[at] && (at < local || found?.q === q)) choose(rows[at])
    } else if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) onClose() // o mesmo atalho que abriu
    else return
    e.preventDefault()
  }

  return (
    <Dialog title="Buscar" onClose={onClose} hideTitle>
      <div className="search-field">
        <SearchIcon size={16} aria-hidden />
        <input
          className="input" data-autofocus value={text} maxLength={200} placeholder="Buscar, ir para um espaço ou rodar uma ação"
          role="combobox" aria-label="Buscar em tudo" aria-autocomplete="list" aria-expanded={rows.length > 0}
          aria-controls={id} aria-activedescendant={rows.length ? `${id}-${at}` : undefined}
          autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go"
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {/* Sempre na página, para o leitor de tela ouvir quando a busca termina. */}
      <p className="search-status" role="status">{status}</p>
      <ul ref={list} id={id} className="search-list" role="listbox" aria-label="Resultados">
        {rows.map((r, i) => (
          <li
            key={i} id={`${id}-${i}`} className="search-row" role="option" aria-selected={i === at}
            onClick={() => choose(r)}
            // Só quando o mouse anda: a lista que rola debaixo dele parado não troca a opção marcada.
            onMouseMove={() => { if (i !== at) setActive(i) }}
          >
            <span className="search-kind">{r.kind}</span>
            <span className="search-main">
              <span className="search-title">{highlight(r.title, words)}</span>
              {r.space && <span className="search-space">{r.space}</span>}
              {r.snippet && <span className="search-snippet">{highlight(r.snippet, words)}</span>}
            </span>
          </li>
        ))}
      </ul>
      <p className="field-hint search-hint">As setas escolhem, Enter abre, Esc fecha.</p>
    </Dialog>
  )
}
