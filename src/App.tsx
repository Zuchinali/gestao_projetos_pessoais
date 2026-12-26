import {
  Archive, ArchiveRestore, ArrowDown, ArrowUp, BookmarkIcon, Brain, Briefcase, CalendarCheck, CalendarOff, ChartNoAxesGantt, CircleAlert, CircleDollarSign, CloudAlert, CornerDownRight, DatabaseBackup,
  Dumbbell, FileText, FolderPlus, Gamepad2, Heart, House, Inbox as InboxIcon, Keyboard, LibraryBig, Lightbulb, ListFilter, LogOut, MenuIcon,
  MoreHorizontal, Palette, PanelLeft, PanelLeftClose, Pencil, Plane, Plus, Rocket, RotateCw, Search, Settings, Share, ShoppingCart, Smartphone, Sprout, SquareKanban, Tag, Target, Trash2,
  Wrench, type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import type { Space, SpaceData, Task } from '../shared/types.ts'
import { copyForOffline, getNet, leaveLater, login, logout, readOrLast, useNet } from './api.ts'
import { today } from './dates.ts'
import { filterTasks, inherit, isFiltering, NO_FILTER, toggle, type TaskFilter } from './filter.ts'
import { installApp, useInstall, watchVersion } from './pwa.ts'
import { pushPause, pushResume, setBadge } from './push.ts'
import { useAgendaCount } from './reminders.ts'
import { addRecent, dropRecent } from './recents.ts'
import { closeItem, go, href, readLaunch, TABS, useRoute, type Page, type Route, type Tab } from './router.ts'
import { useAgenda, useBackups, useInbox, useSpaces, useSpaceStore, useTrash, type SpaceStore, type TaskViewProps } from './store.ts'
import {
  ColorPicker, colorVar, confirmDialog, Dialog, EmptyState, Field, IconButton, Menu, nextColor, Overlays, PRIORITIES, recall, remember,
  reopen, SaveState, ThemeMenu, toast, toggleTheme, useMedia,
} from './ui.tsx'
import { BackupsPage, savedText } from './views/BackupsPage.tsx'
import { Board } from './views/Board.tsx'
import { Bookmarks } from './views/Bookmarks.tsx'
import { Capture } from './views/Capture.tsx'
import { Docs } from './views/Docs.tsx'
import { Gantt } from './views/Gantt.tsx'
import { InboxPage } from './views/InboxPage.tsx'
import { NewTask } from './views/NewTask.tsx'
import { SearchPalette, type Command } from './views/Search.tsx'
import { SettingsPage } from './views/SettingsPage.tsx'
import { GANTT_TODAY, Shortcuts } from './views/Shortcuts.tsx'
import { TaskActionsHost } from './views/task-actions.tsx'
import { PriorityFlag, TaskPanel } from './views/TaskPanel.tsx'
import { Today } from './views/Today.tsx'
import { Trash } from './views/Trash.tsx'

const TAB_INFO: Record<Tab, { label: string; icon: typeof FileText }> = {
  quadro: { label: 'Quadro', icon: SquareKanban },
  gantt: { label: 'Gantt', icon: ChartNoAxesGantt },
  docs: { label: 'Docs', icon: FileText },
  bookmarks: { label: 'Bookmarks', icon: BookmarkIcon },
}
const PAGE_TITLE: Record<Page, string> = { hoje: 'Hoje', entrada: 'Caixa de entrada', lixeira: 'Lixeira', backups: 'Backups', ajustes: 'Ajustes' }
const LAST_SPACE = 'ultimo-espaco'
/** "recolhida" ou "fixa": a escolha da pessoa para a barra lateral. */
const SIDEBAR = 'barra'
/** A aba em que cada espaço foi deixado: é nela que ele abre de novo. */
const LAST_TAB = 'aba:'
const lastTab = (spaceId: number) => TABS.find((t) => t === recall(LAST_TAB + spaceId))

// Aberto por um atalho do ícone ou pelo "Compartilhar": o pedido é lido uma vez e sai do endereço, para recarregar não repetir.
const launch = readLaunch(new URL(location.href))
if (launch) history.replaceState(null, '', launch.action === 'tarefa' ? '/' : '/#/hoje')

// Uma vez por página, e por isso fora dos componentes. O aviso fica até ser dispensado e não recarrega sozinho: quem
// decide a hora é a pessoa (o que foi digitado e ainda não saiu continua guardado no aparelho).
watchVersion(() =>
  toast('Nova versão disponível', 'info', { sticky: true, action: { label: 'Recarregar', run: () => location.reload() } }),
)

/**
 * O botão "Sair". Com conexão, confirma e sai (entrar de novo pede a senha). Sem ela o servidor não tem como encerrar a sessão, e antes "Sair" não respondia:
 * agora pergunta, dizendo o que acontece de verdade (leaveLater, em api.ts) e quantas alterações ainda estão na fila.
 */
async function signOut() {
  if (!getNet().offline && navigator.onLine) {
    const sure = await confirmDialog({
      title: 'Sair?', message: 'Para entrar de novo neste aparelho vai ser preciso a senha. O que o app guardou aqui para abrir sem conexão é apagado.',
      action: 'Sair', danger: false,
    })
    if (!sure) return
  }
  // Quem saiu não recebe mais o aviso da manhã neste aparelho; ao entrar de novo ele volta (pushResume).
  const quiet = async () => {
    setBadge(0)
    await pushPause()
  }
  if (await logout(quiet)) return
  // A sessão venceu enquanto esperava: a tela de senha já está na frente, e a pergunta não abre por cima dela.
  if (getNet().locked) return
  const n = getNet().pending
  const ok = await confirmDialog({
    title: 'Sair sem conexão?',
    message:
      'O servidor não respondeu, e só ele encerra a sessão deste aparelho. Se você sair agora, a tela de senha entra, o que o app guardou aqui para abrir sem conexão é apagado e a sessão é encerrada quando o app voltar a ter conexão. Para entrar de novo é preciso conexão.',
    details: n
      ? [
          n === 1
            ? '1 alteração ainda não enviada continua guardada neste aparelho e é enviada quando a conexão voltar.'
            : `${n} alterações ainda não enviadas continuam guardadas neste aparelho e são enviadas quando a conexão voltar.`,
        ]
      : undefined,
    action: 'Sair mesmo assim',
    danger: false,
  })
  if (!ok) return
  leaveLater()
  void quiet().catch(() => {})
}

export function App() {
  const locked = useNet((n) => n.locked)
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
  const locked = useNet((n) => n.locked)
  const offline = useNet((n) => n.offline)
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
  const { spaces, fresh, error, reload, create, update, archive, move, remove } = useSpaces()
  const offline = useNet((n) => n.offline)
  const [editing, setEditing] = useState<Space | 'new' | null>(null)
  const [drawer, setDrawer] = useState(false)
  /** "Nova tarefa" abre a janela; "Novo doc" (da paleta) cria na hora. Os dois acontecem no SpaceView, que tem a store. */
  const [creating, setCreating] = useState<'task' | 'doc' | null>(launch?.action === 'tarefa' ? 'task' : null)
  /** A janela "Anotar": '' vazia, ou com o texto que veio do "Compartilhar". */
  const [capturing, setCapturing] = useState<string | null>(launch?.shared ?? null)
  const inbox = useInbox()
  const backups = useBackups()
  const [help, setHelp] = useState(false)
  /** A barra lateral como gaveta: na tela estreita, sempre; na larga, se a pessoa a recolheu (no celular deitado, já começa assim). */
  const narrow = useMedia('(max-width: 760px)')
  const lying = useMedia('(min-width: 761px) and (max-device-height: 480px), (min-width: 761px) and (max-device-width: 480px)')
  const [sidebar, setSidebar] = useState(() => recall(SIDEBAR))
  const collapsed = sidebar ? sidebar === 'recolhida' : lying
  const asDrawer = narrow || collapsed
  /** Celular em pé: as ações mais usadas ficam ao alcance do polegar, e saem do topo. */
  const bottomBar = useMedia('(max-width: 760px) and (min-device-height: 481px)')
  const [searching, setSearching] = useState(launch?.action === 'buscar')
  /** Muda quando um espaço é excluído: se a Lixeira é a tela aberta, ela relê a lista, que não saberia do item novo. */
  const [trashRev, setTrashRev] = useState(0)
  const space = spaces?.find((s) => s.id === route.spaceId)
  const active = spaces?.filter((s) => !s.archived) ?? []
  const archived = spaces?.filter((s) => s.archived) ?? []
  /** Onde a "Nova tarefa" pode criar: arquivado, só o que está aberto. */
  const targets = spaces?.filter((s) => !s.archived || s.id === space?.id) ?? []
  /**
   * O espaço do endereço sobre o qual já há resposta: achado na lista, ou perguntado ao servidor e ausente. Pelo do
   * endereço de abertura responde a primeira leitura (`fresh`).
   */
  const [asked, setAsked] = useState(route.spaceId)
  /** Atrasadas + para hoje, ao lado de "Hoje" e no título da aba; `day` refaz a tela Hoje quando o dia vira. */
  const { count, day, late, counted } = useAgendaCount()
  const locked = useNet((n) => n.locked)
  // Antes da primeira leitura o número não se sabe: o que o aviso da manhã pôs no ícone fica.
  useEffect(() => {
    if (counted && !locked) setBadge(count)
  }, [count, counted, locked])
  useEffect(() => {
    if (locked) return
    // Depois de o service worker instalar e sem disputar com a abertura.
    const timer = setTimeout(pushResume, 5000)
    return () => clearTimeout(timer)
  }, [locked])

  // A cópia para usar sem conexão: um pouco depois de abrir, para não disputar com a tela, e na volta do foco.
  useEffect(() => {
    const timer = setTimeout(copyForOffline, 5000)
    addEventListener('focus', copyForOffline)
    return () => {
      clearTimeout(timer)
      removeEventListener('focus', copyForOffline)
    }
  }, [])

  // Sem espaço na URL (ou um que não existe mais): abre o último usado, ou o primeiro, na aba em que foi deixado.
  useEffect(() => {
    if (!spaces || route.page) return
    if (space) {
      setAsked(space.id)
      remember(LAST_SPACE, String(space.id))
      return remember(LAST_TAB + space.id, route.tab)
    }
    // A lista pode não conhecer o espaço criado em outro aparelho: é só a guardada neste, ou foi lida antes de ele
    // existir. O endereço fica como está até o servidor dizer se ele existe, perguntado uma vez por endereço (o que
    // sumiu da lista, excluído aqui ou fora, já tem resposta). Sem conexão a resposta não vem, e vale a lista que há.
    if (route.spaceId && !offline) {
      if (!fresh) return
      if (asked !== route.spaceId) {
        const id = route.spaceId
        return void reload().then(() => setAsked(id))
      }
    }
    const last = Number(recall(LAST_SPACE))
    const target = spaces.find((s) => s.id === last && !s.archived) ?? spaces.find((s) => !s.archived) ?? spaces[0]
    go(target ? { spaceId: target.id, tab: lastTab(target.id) } : {}, { replace: true })
  }, [spaces, space, route.tab, route.page, route.spaceId, fresh, offline, asked, reload])

  // Atalhos de uma tecla e o Ctrl+K: o único ouvinte de teclado do app (a lista que a pessoa vê está em views/Shortcuts.tsx).
  // Os de uma tecla não valem com o foco num campo nem com Ctrl, Alt ou Meta; nenhum vale com janela ou menu aberto, nem
  // se alguém já tratou a tecla.
  // AltGr passa: em alguns teclados é ele que escreve "/" e "?" (e o Windows o informa como Ctrl+Alt).
  const spaceId = space?.id
  const canCreate = targets.length > 0
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      // Cartão pego pelo teclado no Quadro: trocar de aba ou abrir janela no meio largaria o arraste.
      if (document.querySelector('dialog[open], .menu:popover-open, .bd-dragging')) return
      // Ctrl+K (ou ⌘K) abre a busca até com o foco num campo. Nos de Markdown ele faz o link (md-area.ts) e chega aqui
      // com defaultPrevented. Com a busca aberta, quem trata a tecla é ela.
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        return setSearching(true)
      }
      if (e.metaKey || ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph'))) return
      // Botão de opção e caixa de seleção não recebem texto: com o foco neles o atalho vale (o zoom do Gantt é feito deles).
      if ((e.target as Element).closest?.('input:not([type=radio], [type=checkbox]), textarea, select, [contenteditable]')) return
      const key = e.key.toLowerCase()
      const tab = TABS[Number(key) - 1]
      if (key === '?') setHelp(true)
      else if (key === '/') {
        // O campo de filtro (quadro e gantt) ou o de busca da aba: o único type="search" da tela. Onde não há campo
        // (Lixeira, poucos docs, nenhum bookmark), abre a busca em tudo.
        const field = document.querySelector<HTMLInputElement>('.view input[type=search]')
        if (field) {
          field.focus()
          field.select()
        } else setSearching(true)
      } else if (key === 'h') go({ page: 'hoje' })
      else if (key === 'n' && canCreate) setCreating('task')
      else if (key === 'i') setCapturing('')
      else if (!spaceId) return
      else if (tab) go({ spaceId, tab })
      else if (key === 't' && route.tab === 'gantt') dispatchEvent(new Event(GANTT_TODAY))
      else return
      e.preventDefault()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [spaceId, route.tab, canCreate])
  useEffect(() => setDrawer(false), [route.spaceId, route.tab, route.page])
  const install = useInstall()
  const [installHelp, setInstallHelp] = useState(false)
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
    nav.current!.querySelector<HTMLElement>('a, button')?.focus()
    const off = new AbortController()
    const opts = { signal: off.signal }
    addEventListener('popstate', () => setDrawer(false), opts)
    // O Esc dado num menu ou numa janela fecha só o menu ou a janela.
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement).closest('[popover], dialog')) closeDrawer()
    }, opts)
    return () => {
      off.abort()
      toggle.current?.focus()
    }
  }, [drawer])
  // Celular deitado ou janela alargada: a barra lateral volta a ser fixa, e o resto não pode continuar travado.
  useEffect(() => {
    if (!asDrawer && drawer) closeDrawer()
  }, [asDrawer])
  const pin = useRef<HTMLButtonElement>(null)
  function setCollapsed(on: boolean) {
    const choice = on ? 'recolhida' : 'fixa'
    remember(SIDEBAR, choice)
    setSidebar(choice)
    // O botão apertado some com a barra (ou o do topo, com a gaveta): o foco vai para o que ficou.
    setTimeout(() => (on ? toggle : pin).current?.focus())
  }
  // Com um espaço aberto, quem escreve o título da aba do navegador é o SpaceView. O contador só entra na tela Hoje.
  useEffect(() => {
    if (space) return
    const counted = route.page === 'hoje' && count > 0 ? `(${count}) ` : ''
    document.title = route.page ? `${counted}${PAGE_TITLE[route.page]} · Projetos` : 'Projetos'
  }, [space, route.page, count])
  /** Link de página na barra lateral. Na gaveta do celular, a entrada dela no histórico dá lugar à da página (como nos espaços). */
  const pageLink = (page: Page) => ({
    href: href({ page }),
    'aria-current': route.page === page ? ('page' as const) : undefined,
    onClick: (e: MouseEvent) => {
      if (!drawer) return
      e.preventDefault()
      if (route.page === page) closeDrawer()
      else go({ page }, { replace: true })
    },
  })

  /** A linha do espaço vai sair da lista: o foco passa para o vizinho, em vez de cair no começo da página. */
  function focusNeighbour(s: Space) {
    const links = nav.current!.querySelectorAll<HTMLElement>('.spaces:not(.archived) .space-link')
    const i = active.findIndex((x) => x.id === s.id)
    const next = links[i + 1] ?? links[i - 1] ?? nav.current!.querySelector<HTMLElement>('.today-link')
    // No setTimeout, porque só dá para focar depois de a janela da pergunta fechar e a linha sair da tela.
    setTimeout(() => next?.focus())
  }
  /** O que há no espaço. A leitura que falha ou demora (sem conexão ela fica tentando) não segura quem pergunta: null. */
  const peek = (s: Space) => Promise.race([
    readOrLast<SpaceData>(`spaces/${s.id}`).catch(() => null),
    new Promise<null>((r) => setTimeout(r, 2000, null)),
  ])
  /** A leitura antes de arquivar pode demorar: um segundo toque nesse meio-tempo não vale. */
  const archiving = useRef(false)
  async function setArchived(s: Space, on: boolean) {
    if (on) {
      if (archiving.current) return
      archiving.current = true
      const data = await peek(s)
      archiving.current = false
      if (getNet().locked) return
      const open = data?.tasks.filter((t) => !data.statuses.find((c) => c.id === t.status_id)?.done) ?? []
      const due = open.filter((t) => t.due_date).length
      if (open.length && !(await confirmDialog({
        title: `Arquivar "${s.name}"?`,
        message: `Ainda há ${open.length === 1 ? '1 tarefa aberta' : `${open.length} tarefas abertas`}${due ? `, ${due} com prazo` : ''}. ` +
          `Com o espaço arquivado, ${open.length === 1 ? 'ela não aparece' : 'elas não aparecem'} na tela Hoje, no aviso da manhã nem no calendário.`,
        action: 'Arquivar', danger: false,
      }))) return
    }
    // Quem já foi para outro lugar enquanto se lia fica onde está.
    const at = document.activeElement
    if (!at || at === document.body || nav.current?.contains(at)) focusNeighbour(s)
    void archive(s.id, on)
  }
  async function save(values: Pick<Space, 'name' | 'color' | 'icon'>) {
    setEditing(null)
    if (editing === 'new') {
      const created = await create(values)
      // Criado pela gaveta: a entrada dela no histórico dá lugar à do espaço novo.
      if (created) go({ spaceId: created.id }, { replace: Boolean(history.state?.drawer) })
    } else if (editing) await update(editing.id, values)
  }
  async function confirmRemove(s: Space) {
    // O que vai junto, em números. Sem conexão eles podem ser velhos, e a pergunta não pode dizer "vazio" sem saber.
    const seen = await peek(s)
    const data = getNet().offline ? null : seen
    // A sessão venceu e a tela de senha entrou: a pergunta não abre por cima dela. Depois de entrar, é pedir de novo.
    if (getNet().locked) return
    const count = (list: unknown[], one: string) => (list.length ? [`${list.length} ${one}${list.length > 1 ? 's' : ''}`] : [])
    const details = data ? [...count(data.tasks, 'tarefa'), ...count(data.docs, 'doc'), ...count(data.bookmarks, 'bookmark')] : []
    const ok = await confirmDialog({
      title: `Excluir "${s.name}"?`,
      message: details.length
        ? 'Vão para a lixeira, junto com o espaço, e ficam lá por 30 dias:'
        : data
          ? 'O espaço está vazio. Ele vai para a lixeira e fica lá por 30 dias.'
          : 'As tarefas, os docs e os bookmarks deste espaço vão com ele para a lixeira e ficam lá por 30 dias.',
      details,
      action: 'Excluir espaço',
    })
    if (!ok) return
    focusNeighbour(s)
    if (await remove(s.id)) setTrashRev((n) => n + 1)
  }

  /** O que a busca lista além dos resultados: os espaços e as ações. "Novo doc" é no espaço aberto. */
  const commands = (): Command[] => [
    ...(spaces ?? []).map((s) => ({ kind: 'espaço' as const, label: s.archived ? `${s.name} (arquivado)` : s.name, run: () => go({ spaceId: s.id, tab: lastTab(s.id) }) })),
    ...(canCreate ? [{ kind: 'ação' as const, label: 'Nova tarefa', run: () => setCreating('task') }] : []),
    ...(space ? [{ kind: 'ação' as const, label: 'Novo doc', run: () => setCreating('doc') }] : []),
    { kind: 'ação', label: 'Anotar', run: () => setCapturing('') },
    ...(Object.keys(PAGE_TITLE) as Page[]).map((page) => ({ kind: 'ação' as const, label: PAGE_TITLE[page], run: () => go({ page }) })),
    { kind: 'ação', label: 'Trocar tema', run: toggleTheme },
    { kind: 'ação', label: 'Atalhos', run: () => setHelp(true) },
  ]

  if (!spaces && !error) return <Boot />

  const copied = backups.data && savedText(backups.data.saved)
  /** Onde cai o que se cria fora de um espaço: o último usado, ou o primeiro. */
  const home = space?.id ?? targets.find((s) => s.id === Number(recall(LAST_SPACE)))?.id ?? targets[0]?.id
  const pages: Record<Page, () => ReactNode> = {
    hoje: () => <TodayPage key={day} />,
    lixeira: () => <TrashPage key={trashRev} onSpaceRestored={reload} />,
    entrada: () => inbox.items
      ? <InboxPage inbox={inbox} items={inbox.items} spaces={targets} spaceId={home} onCapture={() => setCapturing('')} />
      : inbox.error ? <LoadError message={inbox.error} retry={inbox.reload} /> : <Loading />,
    backups: () => backups.data
      ? <BackupsPage data={backups.data} reload={backups.reload} />
      : backups.error ? <LoadError message={backups.error} retry={backups.reload} /> : <Loading />,
    ajustes: () => <SettingsPage />,
  }

  const spaceRow = (s: Space) => {
    const i = active.indexOf(s)
    return (
      <li key={s.id} className={s.id === space?.id ? 'space-row active' : 'space-row'}>
        <a
          // Cada espaço abre na aba em que foi deixado da última vez.
          className="space-link" href={href({ spaceId: s.id, tab: s.id === space?.id ? route.tab : lastTab(s.id) })}
          aria-current={s.id === space?.id ? 'page' : undefined}
          onClick={(e) => {
            if (!drawer) return
            // A entrada da gaveta no histórico dá lugar à do espaço escolhido: o Voltar não passa por uma gaveta já fechada.
            e.preventDefault()
            if (s.id === space?.id) closeDrawer()
            else go({ spaceId: s.id, tab: lastTab(s.id) }, { replace: true })
          }}
        >
          <SpaceIcon space={s} />
          <span className="space-name">{s.name}</span>
          {!s.archived && Boolean(late[s.id]) && (
            <span className="nav-count late num" title="Atrasadas">{late[s.id]}<span className="sr-only"> {late[s.id] === 1 ? 'atrasada' : 'atrasadas'}</span></span>
          )}
        </a>
        <Menu
          label={`Opções de ${s.name}`}
          trigger={<MoreHorizontal size={16} />}
          items={[
            { label: 'Editar', icon: <Pencil size={16} />, onSelect: () => setEditing(s) },
            ...(s.archived
              ? [{ label: 'Desarquivar', icon: <ArchiveRestore size={16} />, onSelect: () => void setArchived(s, false) }]
              : [
                  { label: 'Mover para cima', icon: <ArrowUp size={16} />, disabled: i === 0, onSelect: () => void move(s.id, active[i - 1]!.id) },
                  { label: 'Mover para baixo', icon: <ArrowDown size={16} />, disabled: i === active.length - 1, onSelect: () => void move(s.id, active[i + 2]?.id ?? null) },
                  { label: 'Arquivar', icon: <Archive size={16} />, onSelect: () => void setArchived(s, true) },
                ]),
            'separator',
            { label: 'Excluir', icon: <Trash2 size={16} />, danger: true, onSelect: () => void confirmRemove(s) },
          ]}
        />
      </li>
    )
  }
  const menuButton = (props: { className?: string }) => (
    <IconButton ref={toggle} label="Espaços" aria-expanded={drawer} onClick={openDrawer} {...props}><MenuIcon size={20} /></IconButton>
  )

  return (
    <div className={asDrawer ? 'app gaveta' : 'app'}>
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
        <a className="today-link" title="Hoje (H)" aria-keyshortcuts="H" {...pageLink('hoje')}>
          <CalendarCheck size={16} aria-hidden />
          <span>Hoje</span>
          {count > 0 && <span className="nav-count num">{count}<span className="sr-only"> atrasadas ou para hoje</span></span>}
        </a>
        <a className="today-link" {...pageLink('entrada')}>
          <InboxIcon size={16} aria-hidden />
          <span>Caixa de entrada</span>
          {Boolean(inbox.items?.length) && <span className="nav-count num">{inbox.items!.length}<span className="sr-only"> para organizar</span></span>}
        </a>
        <div className="sidebar-head">
          <h2 className="prompt">Espaços</h2>
          <IconButton label="Novo espaço" onClick={() => setEditing('new')}><Plus size={18} /></IconButton>
        </div>
        <ul className="spaces">
          {active.map(spaceRow)}
          {archived.length > 0 && (
            <li>
              {/* Aberto se o espaço em uso é um deles: a linha dele tem de estar à vista. */}
              <details className="archived-group" open={space?.archived || undefined}>
                <summary>Arquivados ({archived.length})</summary>
                <ul className="spaces archived">{archived.map(spaceRow)}</ul>
              </details>
            </li>
          )}
        </ul>
        <div className="sidebar-foot">
          {!narrow && (
            <button ref={pin} type="button" className="btn btn-ghost" onClick={() => setCollapsed(!collapsed)}>
              {collapsed ? <><PanelLeft size={16} /> Fixar barra</> : <><PanelLeftClose size={16} /> Recolher barra</>}
            </button>
          )}
          <a className="btn btn-ghost" {...pageLink('lixeira')}><Trash2 size={16} /> Lixeira</a>
          <a className="btn btn-ghost" {...pageLink('backups')}>
            <DatabaseBackup size={16} /> Backups
            {copied && <span className={copied.late ? 'foot-note late' : 'foot-note'}>{copied.text}</span>}
          </a>
          <a className="btn btn-ghost" {...pageLink('ajustes')}><Settings size={16} /> Ajustes</a>
          {install && (
            <button type="button" className="btn btn-ghost" onClick={() => (install === 'ios' ? setInstallHelp(true) : installApp())}>
              <Smartphone size={16} /> Instalar app
            </button>
          )}
          <button type="button" className="btn btn-ghost keys-link" title="Atalhos de teclado (?)" onClick={() => setHelp(true)}><Keyboard size={16} /> Atalhos</button>
          <button type="button" className="btn btn-ghost" onClick={() => void signOut()}><LogOut size={16} /> Sair</button>
        </div>
      </nav>
      <button type="button" className="scrim" aria-label="Fechar menu" onClick={closeDrawer} />

      {/* Com a gaveta aberta, o que está atrás dela não recebe foco nem é lido. */}
      <div className="main" inert={drawer}>
        <header className="topbar">
          {asDrawer && !bottomBar && menuButton({})}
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
          {route.page && <div className="topbar-space"><h1>{PAGE_TITLE[route.page]}</h1></div>}
          <SaveState />
          {!bottomBar && (
            <IconButton label="Buscar" title="Buscar (Ctrl+K)" aria-keyshortcuts="Control+K" onClick={() => setSearching(true)}>
              <Search size={18} />
            </IconButton>
          )}
          {canCreate && !bottomBar && (
            <button
              type="button" className="btn new-task" aria-label="Nova tarefa" title="Nova tarefa (N)" aria-keyshortcuts="N"
              onClick={() => setCreating('task')}
            >
              <Plus size={16} /><span>Nova tarefa</span>
            </button>
          )}
          {!bottomBar && (
            <IconButton label="Anotar" title="Anotar na caixa de entrada (I)" aria-keyshortcuts="I" onClick={() => setCapturing('')}><Lightbulb size={18} /></IconButton>
          )}
          <ThemeMenu />
        </header>
        <main ref={view} className="view">
          {route.page ? (
            pages[route.page]()
          ) : space ? (
            <SpaceView
              key={space.id} space={space} spaces={targets} route={route} onMissing={reload}
              creating={creating} onCreated={() => setCreating(null)}
            />
          ) : !spaces ? (
            error && <LoadError message={error} retry={reload} />
          ) : spaces.length === 0 ? (
            <EmptyState icon={<FolderPlus size={24} />} title="Crie seu primeiro espaço">
              <p>Um espaço reúne o quadro, o Gantt, os docs e os bookmarks de um projeto ou de uma área da sua vida.</p>
              <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Novo espaço</button>
            </EmptyState>
          ) : (
            // O espaço do endereço não está na lista: até o servidor responder, pode ser um criado em outro aparelho.
            <Loading />
          )}
        </main>
        {bottomBar && (
          <nav className="bottom-bar" aria-label="Ações">
            <a className="icon-btn" aria-label="Hoje" title="Hoje" {...pageLink('hoje')}><CalendarCheck size={20} aria-hidden /></a>
            {menuButton({})}
            <IconButton label="Buscar" onClick={() => setSearching(true)}><Search size={20} /></IconButton>
            <IconButton label="Anotar" onClick={() => setCapturing('')}><Lightbulb size={20} /></IconButton>
            {canCreate && <IconButton label="Nova tarefa" onClick={() => setCreating('task')}><Plus size={22} /></IconButton>}
          </nav>
        )}
      </div>

      {editing && <SpaceDialog space={editing === 'new' ? null : editing} count={spaces?.length ?? 0} onClose={() => setEditing(null)} onSave={save} />}
      {help && <Shortcuts onClose={() => setHelp(false)} />}
      {installHelp && <InstallHelp onClose={() => setInstallHelp(false)} />}
      {/* Com um espaço aberto, quem abre a janela é o SpaceView, que tem a store: o cartão aparece na hora. */}
      {creating === 'task' && !space && canCreate && (
        <NewTask
          spaces={targets} spaceId={home!}
          due={route.page === 'hoje' ? today() : ''} onClose={() => setCreating(null)}
        />
      )}
      {capturing !== null && <Capture inbox={inbox} spaces={targets} spaceId={home} shared={capturing} onClose={() => setCapturing(null)} />}
      {searching && <SearchPalette commands={commands()} onClose={() => setSearching(false)} />}
      <TaskActionsHost spaces={spaces ?? []} />
    </div>
  )
}

/** No iPhone e no iPad o site não pode abrir a instalação: a janela diz o caminho. */
function InstallHelp({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Instalar app" onClose={onClose}>
      <p>Na tela inicial, o Projetos abre em tela cheia, como os outros apps, e funciona sem conexão.</p>
      <ol className="steps">
        <li>Toque em <strong>Compartilhar</strong> <Share size={16} aria-hidden /> no navegador. Se não aparecer, toque antes em <strong>⋯</strong>.</li>
        <li>Role a lista e escolha <strong>Adicionar à Tela de Início</strong>.</li>
        <li>Toque em <strong>Adicionar</strong> e abra pelo ícone novo. A senha pode ser pedida de novo.</li>
      </ol>
    </Dialog>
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

/** A lixeira: enquanto a lista não chega, o mesmo "carregando" (ou o erro) das outras telas. */
function TrashPage({ onSpaceRestored }: { onSpaceRestored: () => Promise<void> }) {
  const { items, ...trash } = useTrash()
  if (!items) return trash.error ? <LoadError message={trash.error} retry={trash.reload} /> : <Loading />
  return <Trash trash={{ ...trash, items }} onSpaceRestored={onSpaceRestored} />
}

/** A tela Hoje, com o mesmo "carregando" (ou o erro) das outras. */
function TodayPage() {
  const { agenda, error, reload, complete, postpone } = useAgenda()
  if (!agenda) return error ? <LoadError message={error} retry={reload} /> : <Loading />
  return <Today agenda={agenda} complete={complete} postpone={postpone} />
}

function SpaceView({ space, spaces, route, creating, onCreated, onMissing }: {
  space: Space; spaces: Space[]; route: Route; creating: 'task' | 'doc' | null; onCreated: () => void; onMissing: () => void
}) {
  const opened = useSpaceStore(space.id)
  const { data, missing, error, reload, createDoc } = opened
  // "Novo doc" da paleta: cria e abre, como o botão da aba Docs. Espera o espaço carregar.
  const loaded = Boolean(data)
  useEffect(() => {
    if (creating !== 'doc' || !loaded) return
    onCreated()
    void createDoc({ title: 'Sem título' }).then((doc) => doc && go({ spaceId: space.id, tab: 'docs', itemId: doc.id }))
    // Só quando o pedido chega: createDoc e onCreated mudam de identidade a cada desenho.
  }, [creating, loaded])
  // Excluído em outro aparelho: com a lista de espaços em dia, o Shell abre outro em vez de a tela ficar vazia.
  useEffect(() => {
    if (missing) onMissing()
  }, [missing, onMissing])
  // O filtro vale para o Quadro e o Gantt deste espaço, e some ao trocar de espaço (o SpaceView é refeito).
  const [filter, setFilter] = useState(NO_FILTER)
  const shown = useMemo(() => (data ? filterTasks(data.tasks, data.statuses, filter) : []), [data, filter])
  // As etiquetas que o espaço usa, mais as do filtro que já não existem (para dar para desmarcar).
  const tags = useMemo(
    () => [...new Set([...(data?.tasks.flatMap((t) => t.tags) ?? []), ...filter.tags])].sort((a, b) => a.localeCompare(b)),
    [data, filter.tags],
  )
  const defaults = useMemo(() => inherit(filter), [filter])
  const hides = useCallback(
    (task: Task) => Boolean(data) && isFiltering(filter) && !filterTasks([...data!.tasks.filter((t) => t.id !== task.id), task], data!.statuses, filter).includes(task),
    [data, filter],
  )
  const onTag = useCallback((tag: string) => setFilter((f) => ({ ...f, tags: toggle(f.tags, tag) })), [])
  // O item aberto: o doc (docs) ou a tarefa (quadro e gantt). O nome dele abre o título da aba do navegador.
  const onTasks = route.tab === 'quadro' || route.tab === 'gantt'
  const doc = route.tab === 'docs' ? data?.docs.find((d) => d.id === route.itemId) : undefined
  const task = onTasks ? data?.tasks.find((t) => t.id === route.itemId) : undefined
  const item = doc ?? task
  const title = [item && (item.title.trim() || 'Sem título'), TAB_INFO[route.tab].label, space.name, 'Projetos'].filter(Boolean).join(' · ')
  useEffect(() => {
    document.title = title
  }, [title])
  // Os abertos há pouco, que a busca mostra antes de se digitar.
  const kind = doc ? 'doc' : 'task'
  useEffect(() => {
    if (item && item.id > 0) void addRecent({ kind, id: item.id, space_id: space.id, space: space.name, title: item.title })
  }, [kind, item?.id, item?.title, space.id, space.name])
  // A tarefa do endereço não está nos dados desta tela. Espera um instante (a recém-criada pode chegar ao endereço um
  // desenho antes de chegar aos dados) e relê o espaço: ela pode ter sido criada em outro aparelho, e a busca, que
  // pergunta ao servidor, a acha. Só se continuar faltando (excluída, ou levada para outro espaço) avisa e tira o item
  // do endereço. `checked` = o id que já foi conferido com o servidor.
  const absent = Boolean(data) && onTasks && route.itemId !== null && !task
  const [checked, setChecked] = useState<number | null>(null)
  const gone = absent && checked === route.itemId
  useEffect(() => {
    if (!absent) return
    const id = route.itemId
    let live = true
    const timer = setTimeout(() => {
      if (!gone) return void reload().then(() => live && setChecked(id))
      toast('Esta tarefa não existe mais.')
      void dropRecent({ kind: 'task', id: id! })
      go({ spaceId: space.id, tab: route.tab }, { replace: true })
    }, gone ? 0 : 200)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [absent, gone, route.itemId, space.id, route.tab])
  if (!data) return error ? <LoadError message={error} retry={reload} /> : <Loading />
  // O próprio objeto da store, que só muda quando o espaço muda: um objeto novo a cada desenho daqui (troca de rota,
  // gravação na fila) refaria o Quadro inteiro, que é memorizado.
  const store = opened as SpaceStore
  const taskView: TaskViewProps = { store, tasks: shown, filtering: isFiltering(filter), onTag, defaults, hides }
  const views = {
    quadro: () => <Board {...taskView} />,
    gantt: () => <Gantt {...taskView} />,
    docs: () => <Docs store={store} docId={route.itemId} />,
    bookmarks: () => <Bookmarks store={store} />,
  }
  return (
    <>
      {onTasks ? (
        // A key refaz a entrada suave ao trocar de aba, como nas outras telas.
        <div key={route.tab} className="tasks-view">
          <FilterBar filter={filter} onChange={setFilter} tags={tags} shown={shown.length} total={data.tasks.length} />
          {views[route.tab]()}
        </div>
      ) : (
        views[route.tab]()
      )}
      {task && <TaskPanel key={task.id} store={store} task={task} onClose={() => closeItem(route)} />}
      {creating === 'task' && (
        <NewTask store={store} spaces={spaces} spaceId={space.id} defaults={onTasks ? defaults : undefined} hides={onTasks ? hides : undefined} onClose={onCreated} />
      )}
    </>
  )
}

/** Acima do Quadro e do Gantt: texto, e um menu com etiquetas, prioridades, prazo e "só livres". */
function FilterBar({ filter, onChange, tags, shown, total }: {
  filter: TaskFilter; onChange: (f: TaskFilter) => void; tags: string[]; shown: number; total: number
}) {
  const field = useRef<HTMLInputElement>(null)
  const picked = filter.tags.length + filter.priorities.length + Number(filter.overdue) + Number(filter.noDue) + Number(filter.free)
  const on = isFiltering(filter)
  return (
    <div className="filter" role="search" aria-label="Filtrar tarefas">
      <div className="filter-text">
        <Search size={16} aria-hidden />
        <input
          ref={field} className="input" type="search" value={filter.text} placeholder="Filtrar tarefas"
          aria-label="Filtrar tarefas" aria-keyshortcuts="/" title="Filtrar por título, descrição, etiqueta ou subtarefa (/)"
          onChange={(e) => onChange({ ...filter, text: e.target.value })}
        />
      </div>
      <Menu
        label={picked ? `Filtrar: ${picked} ${picked === 1 ? 'ligado' : 'ligados'}` : 'Filtrar'} title="Filtrar por etiqueta, prioridade, prazo ou bloqueio"
        className={picked ? 'btn filter-on' : 'btn'}
        trigger={<><ListFilter size={16} /> Filtrar{picked > 0 && <span className="num">{picked}</span>}</>}
        // Com rótulo em cada grupo: a etiqueta "urgente" e a prioridade "Urgente" não se distinguem só pelo ícone.
        items={[
          ...(tags.length ? [{
            group: 'Etiqueta',
            items: tags.map((t) => ({
              label: t, icon: <Tag size={16} />, checked: filter.tags.includes(t),
              onSelect: () => onChange({ ...filter, tags: toggle(filter.tags, t) }),
            })),
          }, 'separator' as const] : []),
          {
            group: 'Prioridade',
            items: PRIORITIES.map((p) => ({
              label: p.label, icon: <PriorityFlag value={p.value} />, checked: filter.priorities.includes(p.value),
              onSelect: () => onChange({ ...filter, priorities: toggle(filter.priorities, p.value) }),
            })),
          },
          'separator',
          {
            group: 'Prazo',
            // Uma tarefa não é as duas coisas: ligar uma desliga a outra.
            items: [
              { label: 'Só atrasadas', icon: <CircleAlert size={16} />, checked: filter.overdue, onSelect: () => onChange({ ...filter, overdue: !filter.overdue, noDue: false }) },
              { label: 'Sem prazo', icon: <CalendarOff size={16} />, checked: filter.noDue, onSelect: () => onChange({ ...filter, noDue: !filter.noDue, overdue: false }) },
            ],
          },
          'separator',
          { label: 'Só livres (nada bloqueia)', icon: <CornerDownRight size={16} />, checked: filter.free, onSelect: () => onChange({ ...filter, free: !filter.free }) },
        ]}
      />
      {/* Sempre na página, para o leitor de tela ouvir quando o número muda. */}
      <span className="filter-count num" role="status">{on && `${shown} de ${total}`}<span className="sr-only">{on && ' tarefas'}</span></span>
      {on && (
        <button
          type="button" className="btn btn-ghost"
          onClick={() => {
            onChange(NO_FILTER)
            // O botão some: o foco vai para o campo, em vez de cair no começo da página.
            field.current!.focus()
          }}
        >
          Limpar
        </button>
      )}
    </div>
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
