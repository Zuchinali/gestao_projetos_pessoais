import {
  ArrowDown, ArrowUp, BookmarkIcon, Brain, Briefcase, ChartNoAxesGantt, CircleDollarSign, CloudAlert, Download, Dumbbell,
  FileText, FolderPlus, Gamepad2, Heart, House, LibraryBig, Lightbulb, LogOut, MenuIcon, MoreHorizontal, Palette, Pencil, Plane,
  Plus, Rocket, RotateCw, ShoppingCart, Sprout, SquareKanban, Target, Trash2, Wrench, type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Space, SpaceData } from '../shared/types.ts'
import { getNet, login, logout, read, useNet } from './api.ts'
import { today } from './dates.ts'
import { closeItem, go, href, TABS, useRoute, type Route, type Tab } from './router.ts'
import { useSpaces, useSpaceStore, type SpaceStore } from './store.ts'
import {
  ColorPicker, colorVar, confirmDialog, Dialog, EmptyState, Field, IconButton, Menu, nextColor, Overlays, recall, remember, reopen,
  SaveState, ThemeToggle,
} from './ui.tsx'
import { Board } from './views/Board.tsx'
import { Bookmarks } from './views/Bookmarks.tsx'
import { Docs } from './views/Docs.tsx'
import { Gantt } from './views/Gantt.tsx'
import { TaskPanel } from './views/TaskPanel.tsx'

const TAB_INFO: Record<Tab, { label: string; icon: typeof FileText }> = {
  quadro: { label: 'Quadro', icon: SquareKanban },
  gantt: { label: 'Gantt', icon: ChartNoAxesGantt },
  docs: { label: 'Docs', icon: FileText },
  bookmarks: { label: 'Bookmarks', icon: BookmarkIcon },
}
const LAST_SPACE = 'ultimo-espaco'

export function App() {
  const { locked } = useNet()
  return (
    <>
      <Shell />
      {/* Por cima, sem desmontar o app: se a sessão vencer no meio de um texto, ele continua lá. */}
      {locked && <Login />}
      <Overlays />
    </>
  )
}

function Login() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Uma janela modal aberta (painel da tarefa) ficaria por cima desta tela.
  const [host, setHost] = useState<HTMLDialogElement | null>(null)
  // Sessão vencida no meio de um texto: depois da senha, o foco volta para onde estava.
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(() => {
    host?.showModal()
    host?.querySelector('input')?.focus()
    return () => before?.focus?.()
  }, [host, before])
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const field = e.currentTarget.querySelector('input')!
    setBusy(true)
    const problem = await login(field.value)
    if (!problem) return
    setError(problem)
    setBusy(false)
    // O botão, desabilitado durante o envio, perdeu o foco: ele volta ao campo, com a senha selecionada para digitar por cima.
    field.focus()
    field.select()
  }
  return (
    <dialog ref={setHost} closedby="none" className="login-dialog" aria-label="Entrar" onCancel={(e) => e.preventDefault()} onClose={reopen}>
      <div className="login">
        <form onSubmit={submit}>
          <h1><span className="cursor">Projetos</span></h1>
          {/* O erro é o hint do Field: fica ligado ao campo (aria-describedby) e é lido quando aparece. */}
          <Field label="Senha" hint={error || undefined}>
            <input
              className="input" type="password" name="password" autoComplete="current-password" required
              aria-invalid={Boolean(error)} onChange={() => setError('')}
            />
          </Field>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
        </form>
      </div>
    </dialog>
  )
}

/** "$ carregando", só se demorar meio segundo: antes disso piscaria. Sem conexão, diz isso na hora. */
function Loading() {
  const { locked, offline } = useNet()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    // Com a tela de senha por cima o tempo não conta: recomeça depois de entrar.
    setSlow(false)
    if (locked) return
    const t = setTimeout(() => setSlow(true), 500)
    return () => clearTimeout(t)
  }, [locked])
  return (
    <div className="loading" role="status">
      {(slow || offline) && <p className="prompt">{offline ? 'sem conexão, tentando de novo' : 'carregando'}</p>}
    </div>
  )
}

/** A marca sozinha, igual à do index.html (que aparece antes do JavaScript), enquanto a lista de espaços não chega. */
function Boot() {
  return (
    <div className="boot">
      <h1><span className="cursor">Projetos</span></h1>
      <Loading />
    </div>
  )
}

function Shell() {
  const route = useRoute()
  const { spaces, error, reload, create, update, move, remove } = useSpaces()
  const [editing, setEditing] = useState<Space | 'new' | null>(null)
  const [drawer, setDrawer] = useState(false)
  const space = spaces?.find((s) => s.id === route.spaceId)

  // Sem espaço na URL (ou um que não existe mais): abre o último usado, ou o primeiro.
  useEffect(() => {
    if (!spaces) return
    if (space) return remember(LAST_SPACE, String(space.id))
    const last = Number(recall(LAST_SPACE))
    const target = spaces.find((s) => s.id === last) ?? spaces[0]
    go(target ? { spaceId: target.id } : {}, { replace: true })
  }, [spaces, space])
  useEffect(() => setDrawer(false), [route.spaceId, route.tab])
  const nav = useRef<HTMLElement>(null)
  const view = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  // Gaveta de espaços do celular. Abrir põe uma entrada no histórico: o Voltar do aparelho fecha a gaveta em vez de
  // sair da tela. Fechar por outro caminho tira essa entrada.
  const openDrawer = () => {
    history.pushState({ drawer: true }, '')
    setDrawer(true)
  }
  const closeDrawer = () => {
    setDrawer(false)
    if (history.state?.drawer) history.back()
  }
  useEffect(() => {
    if (!drawer) return
    nav.current!.querySelector<HTMLElement>('.space-link, button')?.focus()
    const off = new AbortController()
    const opts = { signal: off.signal }
    addEventListener('popstate', () => setDrawer(false), opts)
    // O Esc dado num menu ou numa janela fecha só o menu ou a janela.
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement).closest('[popover], dialog')) closeDrawer()
    }, opts)
    // Celular deitado ou janela alargada: a barra lateral volta a ser fixa, e o resto não pode continuar travado.
    matchMedia('(min-width: 761px)').addEventListener('change', closeDrawer, opts)
    return () => {
      off.abort()
      toggle.current?.focus()
    }
  }, [drawer])
  // Com um espaço aberto, quem escreve o título da aba do navegador é o SpaceView.
  useEffect(() => {
    if (!space) document.title = 'Projetos'
  }, [space])

  async function save(values: Pick<Space, 'name' | 'color' | 'icon'>) {
    setEditing(null)
    if (editing === 'new') {
      const created = await create(values)
      // Criado pela gaveta: a entrada dela no histórico dá lugar à do espaço novo.
      if (created) go({ spaceId: created.id }, { replace: Boolean(history.state?.drawer) })
    } else if (editing) await update(editing.id, values)
  }
  async function confirmRemove(s: Space) {
    // O que vai junto, em números. A leitura que falha ou demora (sem conexão ela fica tentando) não segura a pergunta.
    const data = await Promise.race([
      read<SpaceData>(`spaces/${s.id}`).catch(() => null),
      new Promise<null>((r) => setTimeout(r, 2000, null)),
    ])
    // A sessão venceu e a tela de senha entrou: a pergunta não abre por cima dela. Depois de entrar, é pedir de novo.
    if (getNet().locked) return
    const count = (list: unknown[], one: string) => (list.length ? [`${list.length} ${one}${list.length > 1 ? 's' : ''}`] : [])
    const details = data ? [...count(data.tasks, 'tarefa'), ...count(data.docs, 'doc'), ...count(data.bookmarks, 'bookmark')] : []
    const ok = await confirmDialog({
      title: `Excluir "${s.name}"?`,
      message: details.length
        ? 'Serão apagados para sempre, junto com o espaço:'
        : data
          ? 'O espaço está vazio. Ele será apagado para sempre.'
          : 'As tarefas, os docs e os bookmarks deste espaço serão apagados para sempre.',
      details,
      action: 'Excluir espaço',
    })
    if (!ok) return
    // A linha some, e o foco com ela: ele passa para o espaço vizinho, em vez de cair no começo da página. No setTimeout,
    // porque só dá para focar depois de a janela da pergunta fechar e a linha sair da tela.
    const links = nav.current!.querySelectorAll<HTMLElement>('.space-link')
    const i = spaces!.findIndex((x) => x.id === s.id)
    const next = links[i + 1] ?? links[i - 1]
    setTimeout(() => next?.focus())
    await remove(s.id)
  }

  if (!spaces && !error) return <Boot />

  return (
    <div className="app">
      {/* O href é só o endereço atual: "#conteudo" trocaria a rota, que mora no #. */}
      <a
        className="btn skip" href={href(route)} inert={drawer}
        onClick={(e) => {
          e.preventDefault()
          // Focável só agora: com tabindex fixo, todo clique em área vazia deixaria o foco no <main> em vez do body.
          const v = view.current!
          v.tabIndex = -1
          v.focus()
          v.addEventListener('blur', () => v.removeAttribute('tabindex'), { once: true })
        }}
      >
        Pular para o conteúdo
      </a>
      <nav ref={nav} className={drawer ? 'sidebar open' : 'sidebar'} aria-label="Espaços">
        <div className="sidebar-head">
          <h2 className="prompt">Espaços</h2>
          <IconButton label="Novo espaço" onClick={() => setEditing('new')}><Plus size={18} /></IconButton>
        </div>
        <ul className="spaces">
          {spaces?.map((s, i) => (
            <li key={s.id} className={s.id === space?.id ? 'space-row active' : 'space-row'}>
              <a
                className="space-link" href={href({ spaceId: s.id, tab: route.tab })} aria-current={s.id === space?.id ? 'page' : undefined}
                onClick={(e) => {
                  if (!drawer) return
                  // A entrada da gaveta no histórico dá lugar à do espaço escolhido: o Voltar não passa por uma gaveta já fechada.
                  e.preventDefault()
                  if (s.id === space?.id) closeDrawer()
                  else go({ spaceId: s.id, tab: route.tab }, { replace: true })
                }}
              >
                <SpaceIcon space={s} />
                <span>{s.name}</span>
              </a>
              <Menu
                label={`Opções de ${s.name}`}
                trigger={<MoreHorizontal size={16} />}
                items={[
                  { label: 'Editar', icon: <Pencil size={16} />, onSelect: () => setEditing(s) },
                  { label: 'Mover para cima', icon: <ArrowUp size={16} />, disabled: i === 0, onSelect: () => move(s.id, spaces[i - 1]!.id) },
                  { label: 'Mover para baixo', icon: <ArrowDown size={16} />, disabled: i === spaces.length - 1, onSelect: () => move(s.id, spaces[i + 2]?.id ?? null) },
                  'separator',
                  { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, onSelect: () => confirmRemove(s) },
                ]}
              />
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
          <a className="btn btn-ghost" href="/api/backup" download={`projetos-${today()}.db`}><Download size={16} /> Baixar backup</a>
          <button type="button" className="btn btn-ghost" onClick={logout}><LogOut size={16} /> Sair</button>
        </div>
      </nav>
      <button type="button" className="scrim" aria-label="Fechar menu" onClick={closeDrawer} />

      {/* Com a gaveta aberta, o que está atrás dela não recebe foco nem é lido. */}
      <div className="main" inert={drawer}>
        <header className="topbar">
          <IconButton ref={toggle} label="Espaços" className="menu-toggle" aria-expanded={drawer} onClick={openDrawer}><MenuIcon size={20} /></IconButton>
          {space && (
            <>
              <div className="topbar-space">
                <SpaceIcon space={space} />
                <h1>{space.name}</h1>
              </div>
              <nav className="tabs" aria-label="Seções do espaço">
                {TABS.map((t) => {
                  const { label, icon: Icon } = TAB_INFO[t]
                  return (
                    <a key={t} className="tab" href={href({ spaceId: space.id, tab: t })} aria-current={t === route.tab ? 'page' : undefined}>
                      <Icon size={16} aria-hidden /> {label}
                    </a>
                  )
                })}
              </nav>
            </>
          )}
          <SaveState />
          <ThemeToggle />
        </header>
        <main ref={view} className="view">
          {space ? (
            <SpaceView key={space.id} space={space} route={route} onMissing={reload} />
          ) : !spaces ? (
            error && <LoadError message={error} retry={reload} />
          ) : (
            spaces.length === 0 && (
              <EmptyState icon={<FolderPlus size={24} />} title="Crie seu primeiro espaço">
                <p>Um espaço reúne o quadro, o Gantt, os docs e os bookmarks de um projeto ou de uma área da sua vida.</p>
                <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Novo espaço</button>
              </EmptyState>
            )
          )}
        </main>
      </div>

      {editing && <SpaceDialog space={editing === 'new' ? null : editing} count={spaces?.length ?? 0} onClose={() => setEditing(null)} onSave={save} />}
    </div>
  )
}

/** A leitura falhou e não há nada para mostrar: diz o motivo e deixa tentar de novo, em vez de a tela ficar vazia. */
function LoadError({ message, retry }: { message: string; retry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <div role="alert">
      <EmptyState icon={<CloudAlert size={24} />} title="Não foi possível carregar.">
        <p>{message}</p>
        <button
          type="button" className="btn btn-primary" disabled={busy}
          onClick={() => {
            setBusy(true)
            void retry().finally(() => setBusy(false))
          }}
        >
          <RotateCw size={16} /> {busy ? 'Tentando…' : 'Tentar de novo'}
        </button>
      </EmptyState>
    </div>
  )
}

function SpaceView({ space, route, onMissing }: { space: Space; route: Route; onMissing: () => void }) {
  const { data, ...actions } = useSpaceStore(space.id)
  const { missing, error, reload } = actions
  // Excluído em outro aparelho: com a lista de espaços em dia, o Shell abre outro em vez de a tela ficar vazia.
  useEffect(() => {
    if (missing) onMissing()
  }, [missing, onMissing])
  // O item aberto: o doc (docs) ou a tarefa (quadro e gantt). O nome dele abre o título da aba do navegador.
  const doc = route.tab === 'docs' ? data?.docs.find((d) => d.id === route.itemId) : undefined
  const task = route.tab === 'quadro' || route.tab === 'gantt' ? data?.tasks.find((t) => t.id === route.itemId) : undefined
  const item = doc ?? task
  const title = [item && (item.title.trim() || 'Sem título'), TAB_INFO[route.tab].label, space.name, 'Projetos'].filter(Boolean).join(' · ')
  useEffect(() => {
    document.title = title
  }, [title])
  if (!data) return error ? <LoadError message={error} retry={reload} /> : <Loading />
  const store: SpaceStore = { ...actions, data }
  const views = {
    quadro: () => <Board store={store} />,
    gantt: () => <Gantt store={store} />,
    docs: () => <Docs store={store} docId={route.itemId} />,
    bookmarks: () => <Bookmarks store={store} />,
  }
  return (
    <>
      {views[route.tab]()}
      {task && <TaskPanel key={task.id} store={store} task={task} onClose={() => closeItem(route)} />}
    </>
  )
}

function SpaceIcon({ space }: { space: Pick<Space, 'name' | 'color' | 'icon'> }) {
  const Icon = ICONS[space.icon]?.[1]
  return (
    <span className="space-icon" style={colorVar(space.color)} aria-hidden>
      {Icon ? <Icon size={14} /> : [...space.name.trim()][0]?.toUpperCase()}
    </span>
  )
}

/** O banco guarda o emoji, que serve só de nome; na tela ele vira um ícone de traço. */
const ICONS: Record<string, [name: string, icon: LucideIcon]> = {
  '🚀': ['Foguete', Rocket],
  '💼': ['Maleta', Briefcase],
  '🏠': ['Casa', House],
  '📚': ['Livros', LibraryBig],
  '💡': ['Lâmpada', Lightbulb],
  '🎯': ['Alvo', Target],
  '🎨': ['Paleta', Palette],
  '🛠️': ['Ferramenta', Wrench],
  '💰': ['Dinheiro', CircleDollarSign],
  '🧠': ['Cérebro', Brain],
  '🎮': ['Jogo', Gamepad2],
  '🏋️': ['Haltere', Dumbbell],
  '✈️': ['Avião', Plane],
  '🌱': ['Planta', Sprout],
  '🛒': ['Carrinho', ShoppingCart],
  '❤️': ['Coração', Heart],
}

function SpaceDialog({ space, count, onClose, onSave }: {
  space: Space | null; count: number; onClose: () => void; onSave: (v: Pick<Space, 'name' | 'color' | 'icon'>) => void
}) {
  const [name, setName] = useState(space?.name ?? '')
  const [color, setColor] = useState<string>(space?.color ?? nextColor(count))
  const [icon, setIcon] = useState(space?.icon ?? '')
  return (
    <Dialog title={space ? 'Editar espaço' : 'Novo espaço'} onClose={onClose}>
      <form
        className="dialog-body" style={{ padding: 0 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) onSave({ name: name.trim(), color, icon })
        }}
      >
        <Field label="Nome">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required data-autofocus placeholder="Ex.: Reforma da casa" />
        </Field>
        <div className="field">
          <span className="field-label">Cor</span>
          <ColorPicker value={color} onChange={setColor} />
        </div>
        <div className="field">
          <span className="field-label">Ícone (sem ícone, usa a primeira letra)</span>
          <div className="icon-grid">
            {Object.entries(ICONS).map(([i, [label, Icon]]) => (
              <button key={i} type="button" aria-label={label} title={label} aria-pressed={icon === i} onClick={() => setIcon(icon === i ? '' : i)}><Icon size={18} /></button>
            ))}
          </div>
        </div>
        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={!name.trim()}>{space ? 'Salvar' : 'Criar espaço'}</button>
        </footer>
      </form>
    </Dialog>
  )
}
