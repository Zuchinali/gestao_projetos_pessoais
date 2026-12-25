import { Check, Lock, Repeat as RepeatIcon, X } from 'lucide-react'
import {
  cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode, type SyntheticEvent,
} from 'react'
import { repeatLabel } from '../shared/repeat.ts'
import { PALETTE, type Priority, type Repeat } from '../shared/types.ts'
import { useNet } from './api.ts'

/**
 * As cores que a pessoa escolhe para espaços e colunas. O banco guarda o hex de PALETTE, que serve só de nome; o que
 * aparece é o par claro/escuro abaixo, no mesmo tom dos tokens do design system.
 */
const COLORS: Record<(typeof PALETTE)[number], [name: string, css: string]> = {
  '#64748b': ['Cinza', 'var(--ink-dim)'],
  '#2f6fde': ['Azul', 'light-dark(#1e40af, #60a5fa)'],
  '#0f7f8c': ['Ciano', 'light-dark(#155e75, #22d3ee)'],
  '#2c7d4f': ['Verde', 'var(--accent)'],
  '#a35f00': ['Âmbar', 'var(--amber)'],
  '#c2410c': ['Laranja', 'light-dark(#c2410c, #fb923c)'],
  '#c62f5b': ['Rosa', 'light-dark(#be185d, #f472b6)'],
  '#8a3fc4': ['Roxo', 'light-dark(#6b21a8, #c084fc)'],
}

/** Cor sugerida para o que nasce agora, já existindo `count`. Âmbar e verde ficam de fora: querem dizer "em andamento" e "concluído". */
const FREE = PALETTE.filter((c) => c !== '#a35f00' && c !== '#2c7d4f')
export const nextColor = (count: number) => FREE[(count + 1) % FREE.length]!

/** Passa uma cor de dado (status, espaço) para o CSS como --c. Veja .status e .dot em styles.css. */
export const colorVar = (c: string) => ({ '--c': COLORS[c as keyof typeof COLORS]?.[1] ?? 'var(--ink-dim)' }) as CSSProperties

export const PRIORITIES: { value: Priority; label: string; color: string }[] = [
  { value: 4, label: 'Urgente', color: 'var(--danger)' },
  { value: 3, label: 'Alta', color: 'var(--ink)' },
  { value: 2, label: 'Normal', color: 'var(--ink-dim)' },
  { value: 1, label: 'Baixa', color: 'var(--ink-faint)' },
  { value: 0, label: 'Sem prioridade', color: 'var(--ink-faint)' },
]

/** O ícone de "repete" do cartão e das linhas, com o intervalo no title e para o leitor de tela. Nada, se não repete. */
export function RepeatMark({ repeat }: { repeat: Repeat }) {
  const label = repeatLabel(repeat)
  if (!label) return null
  return (
    <span className="repeat-mark" title={`Repete: ${label}`}>
      <RepeatIcon size={14} aria-hidden />
      <span className="sr-only">Repete: {label}</span>
    </span>
  )
}

/** O selo de tarefa bloqueada: cadeado e a palavra. Quem decide se aparece é store.isBlocked(task). */
export function BlockedBadge() {
  return <span className="blocked-badge"><Lock size={14} aria-hidden />bloqueada</span>
}

/** localStorage que não derruba a tela: com o armazenamento cheio ou bloqueado, a preferência só não é lembrada. */
export function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // segue sem lembrar
  }
}
export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function IconButton({ label, className = '', ...props }: { label: string } & ComponentProps<'button'>) {
  return <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...props} />
}

/** Uma consulta de mídia que redesenha quem a usa quando a resposta muda. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (l) => {
      const m = matchMedia(query)
      m.addEventListener('change', l)
      return () => m.removeEventListener('change', l)
    },
    () => matchMedia(query).matches,
  )
}

type Theme = 'light' | 'dark'
/** null = automático: acompanha o sistema (public/theme.js faz isso quando não há escolha guardada). */
export function setTheme(theme: Theme | null) {
  // Fora da troca, que roda depois: o menu de temas se redesenha já e lê a escolha nova.
  if (theme) remember('tema', theme)
  else {
    try {
      localStorage.removeItem('tema')
    } catch {
      // armazenamento bloqueado: não havia escolha guardada
    }
  }
  const swap = () => {
    document.documentElement.dataset.theme = theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
  }
  // Onde o navegador sabe, a tela inteira esmaece de um tema para o outro, em vez de cada peça mudar no seu tempo.
  if (document.startViewTransition) document.startViewTransition(swap)
  else swap()
}

export const toggleTheme = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light')

export function ThemeMenu() {
  // Lido a cada abertura do menu, que redesenha: a escolha pode ter mudado em outra aba.
  const [, redraw] = useState(0)
  const chosen = recall('tema')
  const item = (label: string, theme: Theme | null) => ({
    label, checked: chosen === theme, onSelect: () => { setTheme(theme); redraw((n) => n + 1) },
  })
  return (
    <Menu label="Tema" className="icon-btn theme-toggle" trigger={null} items={[item('Claro', 'light'), item('Escuro', 'dark'), item('Automático', null)]} />
  )
}

/**
 * Rótulo em volta do campo. `hint` é a descrição do campo (aria-describedby). Com aria-invalid no campo, o hint é a
 * mensagem de erro: fica em --danger (styles.css) e é lido na hora em que aparece.
 */
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  const id = useId()
  const control = hint && isValidElement<ComponentProps<'input'>>(children) ? children : null
  const invalid = control?.props['aria-invalid']
  return (
    <div className="field">
      <label>
        <span className="field-label">{label}</span>
        {control ? cloneElement(control, { 'aria-describedby': id }) : children}
      </label>
      {/* Fora do <label>: dentro dele o hint entraria no nome do campo e seria lido duas vezes. */}
      {hint && <span id={id} className="field-hint" role={invalid === true || invalid === 'true' ? 'alert' : undefined}>{hint}</span>}
    </div>
  )
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span aria-hidden>{icon}</span>
      <h2>{title}</h2>
      {children}
    </div>
  )
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const name = useId()
  return (
    <div className="colors" role="radiogroup" aria-label="Cor">
      {Object.entries(COLORS).map(([c, [label]]) => (
        <label key={c} className="color" title={label} style={colorVar(c)}>
          <input type="radio" name={name} checked={value === c} onChange={() => onChange(c)} aria-label={label} />
          {value === c && <Check size={14} aria-hidden />}
        </label>
      ))}
    </div>
  )
}

export function SaveState() {
  const pending = useNet((n) => n.pending)
  const busy = pending > 0
  const offline = useNet((n) => n.offline)
  const full = useNet((n) => n.full)
  // Só aparece se demorar: piscar "Salvando…" a cada arraste distrai.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!busy) return setSlow(false)
    const t = setTimeout(() => setSlow(true), 600)
    return () => clearTimeout(t)
  }, [busy])
  // O que está na fila só existe nesta aba. Com a rede boa a gravação sai antes de dar tempo de ler: aí o aviso só piscaria.
  if (full && (offline || slow)) {
    return (
      <span key="full" className="save-state offline full" role="alert">
        Sem espaço neste aparelho: não feche esta aba até a conexão voltar.
      </span>
    )
  }
  return (
    <span className={offline ? 'save-state offline' : 'save-state'} role="status">
      {offline ? (busy ? `Sem conexão. ${pending} ${pending === 1 ? 'alteração' : 'alterações'} para enviar.` : 'Sem conexão') : slow ? 'Salvando…' : ''}
    </span>
  )
}

/** O navegador às vezes fecha a janela sem deixar cancelar (dois Esc seguidos). Se ela ainda devia estar aberta, reabre. */
export const reopen = (e: SyntheticEvent<HTMLDialogElement>) => {
  const el = e.currentTarget
  if (e.target === el && el.isConnected && !el.open) el.showModal()
}

/**
 * Janela modal nativa: prende o foco, fecha com Esc e com clique fora. `side` = painel lateral (tela cheia no celular).
 * `describedBy` = id do texto que o leitor de tela lê ao abrir; a janela vira um alerta (é a confirmação).
 */
export function Dialog({ title, onClose, children, side = false, hideTitle = false, describedBy }: {
  title: string; onClose: () => void; children: ReactNode; side?: boolean; hideTitle?: boolean; describedBy?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const downOnBackdrop = useRef(false)
  useLayoutEffect(() => {
    const el = ref.current!
    const opener = document.activeElement as HTMLElement | null
    el.showModal()
    // autoFocus do React não serve aqui: ele age antes de a janela abrir.
    el.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    return () => {
      el.close()
      opener?.focus?.()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={side ? 'dialog dialog-side' : 'dialog'}
      aria-label={title} aria-describedby={describedBy} role={describedBy ? 'alertdialog' : undefined}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        onClose()
      }}
      onClose={reopen}
      // Só fecha se o clique começou e terminou fora: selecionar texto arrastando para fora não fecha.
      onPointerDown={(e) => (downOnBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnBackdrop.current) onClose()
      }}
    >
      <div className="dialog-body">
        {!hideTitle && (
          <header className="dialog-head">
            <h2>{title}</h2>
            <IconButton label="Fechar" onClick={onClose}><X size={18} /></IconButton>
          </header>
        )}
        {children}
      </div>
      {/* Com a janela aberta, tudo fora dela fica inerte, inclusive os avisos do App. */}
      <Toasts />
    </dialog>
  )
}

type MenuAction = { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; checked?: boolean; disabled?: boolean }
/** `group`: itens sob um rótulo ("Etiqueta", "Prioridade"), para dois itens de mesmo nome não se confundirem. */
export type MenuItem = MenuAction | 'separator' | { group: string; items: MenuAction[] }

/** Botão que abre uma lista de ações. Setas, Home/End, Esc e clique fora funcionam. `extra` entra no topo da lista. */
export function Menu({ label, trigger, items, className = 'icon-btn', extra, title }: {
  label: string; trigger: ReactNode; items: MenuItem[]; className?: string; extra?: (close: () => void) => ReactNode; title?: string
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  const close = () => pop.current?.hidePopover()

  useLayoutEffect(() => {
    const el = pop.current
    if (!open || !el) return
    // Ao fechar por Esc, Tab ou escolha, o navegador devolve o foco a quem o tinha na abertura. Nem todo navegador foca
    // o botão no clique (Safari): sem isto o foco voltaria para o começo da página.
    button.current!.focus({ preventScroll: true })
    el.showPopover()
    const b = button.current!.getBoundingClientRect()
    const { offsetWidth: w, offsetHeight: h } = el
    el.style.left = `${Math.max(8, Math.min(b.left, innerWidth - w - 8))}px`
    el.style.top = `${b.bottom + 4 + h > innerHeight - 8 ? Math.max(8, b.top - h - 4) : b.bottom + 4}px`
    const items = el.querySelector('[role=menu]')!
    const first = items.querySelector<HTMLElement>('[aria-checked=true]') ?? items.querySelector<HTMLElement>('button:not(:disabled)')
    first?.focus()
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === 'closed') setOpen(false)
    }
    el.addEventListener('toggle', onToggle)
    return () => el.removeEventListener('toggle', onToggle)
  }, [open])

  const row = (item: MenuAction, key: number) => (
    <button
      key={key} type="button" className={item.danger ? 'menu-item danger' : 'menu-item'} disabled={item.disabled}
      role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
      onClick={() => { close(); button.current?.focus(); item.onSelect() }}
    >
      {item.icon}
      <span>{item.label}</span>
      {item.checked && <Check size={16} aria-hidden className="menu-check" />}
    </button>
  )

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    const list = [...pop.current!.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)')]
    const i = list.indexOf(document.activeElement as HTMLElement)
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: list.length - 1 }[e.key]
    // Shift+Tab chega ao que está no topo (as cores da coluna).
    if (e.key === 'Tab' && !(e.shiftKey && extra)) close()
    if (next === undefined || !list.length) return
    e.preventDefault()
    list[(next + list.length) % list.length]!.focus()
  }

  return (
    <>
      <button
        ref={button} type="button" className={className} aria-label={label} title={title ?? label}
        aria-haspopup="menu" aria-expanded={open}
        // Ao apertar o botão, o próprio navegador já fecha o menu ("clique fora"): o clique que vem depois não pode reabrir.
        onPointerDown={() => { wasOpen.current = open }}
        onClick={(e) => {
          e.stopPropagation()
          // detail 0 = veio do teclado, sem pointerdown.
          setOpen(e.detail > 0 ? !wasOpen.current : !open)
        }}
      >
        {trigger}
      </button>
      {open && (
        <div ref={pop} popover="auto" className="menu" onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          {extra?.(close)}
          <div role="menu" aria-label={label}>
            {items.map((item, i) =>
              item === 'separator' ? (
                <hr key={i} />
              ) : 'group' in item ? (
                // O rótulo à vista é enfeite: o nome do grupo vai no aria-label, lido ao entrar nele.
                <div key={i} role="group" aria-label={item.group}>
                  <div className="menu-group" aria-hidden>{item.group}</div>
                  {item.items.map(row)}
                </div>
              ) : row(item, i),
            )}
          </div>
        </div>
      )}
    </>
  )
}

// Avisos e confirmações podem ser chamados de qualquer lugar; <Overlays/> (montado uma vez no App) e cada Dialog os desenham.
type ToastAction = { label: string; run: () => void }
type Toast = { id: number; text: string; kind: 'info' | 'error'; actions: ToastAction[]; sticky?: boolean }
type Confirm = { title: string; message: string; details?: string[]; action: string; danger: boolean; resolve: (ok: boolean) => void }
let overlays: { toasts: Toast[]; confirm: Confirm | null; image: { src: string; alt: string } | null; said: { id: number; text: string } } =
  { toasts: [], confirm: null, image: null, said: { id: 0, text: '' } }
const listeners = new Set<() => void>()
const setOverlays = (patch: Partial<typeof overlays>) => {
  overlays = { ...overlays, ...patch }
  listeners.forEach((l) => l())
}
let toastId = 0
const dismiss = (id: number) => setOverlays({ toasts: overlays.toasts.filter((t) => t.id !== id) })

/**
 * Aviso no pé da tela. O de erro fica até ser dispensado; os outros somem sozinhos, a não ser com `sticky` ("Nova
 * versão disponível"). `action` põe um botão no aviso ("Desfazer"): apertar roda `run` e fecha o aviso. Pode ser mais de um.
 */
export function toast(text: string, kind: Toast['kind'] = 'info', { action, sticky }: { action?: ToastAction | ToastAction[]; sticky?: boolean } = {}) {
  const actions = action ? [action].flat() : []
  // Com ação, cada aviso vale por si: dois "Tarefa excluída · Desfazer" seguidos desfazem coisas diferentes.
  if (!actions.length && overlays.toasts.some((t) => t.text === text)) return
  const id = ++toastId
  const shown = overlays.toasts
  // Cabem três. Sai primeiro o mais antigo dos que somem sozinhos; os que ficam até ser dispensados (erro e `sticky`)
  // só saem antes da hora se os três forem assim.
  const out = shown.length < 3 ? null : (shown.find((t) => t.kind !== 'error' && !t.sticky) ?? shown[0])
  setOverlays({ toasts: [...shown.filter((t) => t !== out), { id, text, kind, actions, sticky }] })
  if (kind === 'error' || sticky) return
  // Com o foco ou o mouse num aviso, nenhum some: o foco cairia no começo da página, e o clique, no que está por baixo.
  // (No toque não há mouse parado: o :hover fica preso no último toque.)
  const held = `.toast:focus-within${matchMedia('(hover: hover)').matches ? ', .toast:hover' : ''}`
  const expire = () => void (document.querySelector(held) ? setTimeout(expire, 1000) : dismiss(id))
  // Com ação, fica o tempo de alcançar o botão.
  setTimeout(expire, actions.length ? 8000 : 3500)
}

/** Copia para a área de transferência e avisa. false = não deu (o aviso de erro já apareceu). */
export async function copyText(text: string): Promise<boolean> {
  let ok = true
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Sem https (celular acessando pelo IP da casa) navigator.clipboard não existe: vale o jeito antigo.
    const area = document.createElement('textarea')
    area.value = text
    ;(document.querySelector('dialog[open]') ?? document.body).append(area)
    area.select()
    ok = document.execCommand('copy')
    area.remove()
  }
  if (ok) toast('Copiado.')
  else toast('Não deu para copiar.', 'error')
  return ok
}

/** Diz `text` ao leitor de tela sem mostrar nada: "Movida para Em andamento, posição 2 de 5". */
export function announce(text: string) {
  setOverlays({ said: { id: ++toastId, text } })
}

/** `await confirmDialog({...})` → true se a pessoa confirmou. `details` = linhas do que será apagado ("12 tarefas"). */
export function confirmDialog({ title, message, details, action, danger = true }: {
  title: string; message: string; details?: string[]; action: string; danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => setOverlays({ confirm: { title, message, details, action, danger, resolve } }))
}

/** Abre a imagem no tamanho da tela. Fecha com Esc, com o toque nela ou fora dela. */
export const showImage = (src: string, alt: string) => setOverlays({ image: { src, alt } })

const useOverlays = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => void listeners.delete(l) }, () => overlays)

/** Os avisos e a região dos anúncios de announce(). */
function Toasts() {
  const { toasts, confirm, said } = useOverlays()
  const host = useRef<HTMLDivElement>(null)
  // Cada janela aberta tem a sua cópia. O que já foi lido antes de esta existir não é lido de novo.
  const [since] = useState(toastId)
  useEffect(() => {
    const el = host.current!
    // Reabrir o popover o leva para cima de uma janela modal aberta depois dele. Sem janela por cima ele fica como
    // está: reabrir faria os avisos que já estão na tela entrarem de novo.
    const covered = !el.closest(':modal') && document.querySelector(':modal')
    if (el.matches(':popover-open')) {
      if (toasts.length && !covered) return
      el.hidePopover()
    }
    if (toasts.length) el.showPopover()
  }, [toasts, confirm])
  return (
    <>
      {/* A key troca o nó a cada anúncio: o mesmo texto duas vezes é lido duas vezes. top: 0 para não somar 1px de rolagem ao painel. */}
      <div className="sr-only" style={{ top: 0 }} aria-live="polite">
        {said.id > since && <span key={said.id}>{said.text}</span>}
      </div>
      <div ref={host} popover="manual" className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            {/* O papel fica só no texto, para o leitor de tela não ler junto os nomes dos botões. */}
            <span role={t.id <= since ? undefined : t.kind === 'error' ? 'alert' : 'status'}>{t.text}</span>
            {t.actions.map((a) => (
              <button key={a.label} type="button" className="btn toast-action" onClick={() => { dismiss(t.id); a.run() }}>{a.label}</button>
            ))}
            <IconButton label="Dispensar" onClick={() => dismiss(t.id)}><X size={16} /></IconButton>
          </div>
        ))}
      </div>
    </>
  )
}

export function Overlays() {
  const { confirm, image } = useOverlays()
  const text = useId()
  const closeImage = () => setOverlays({ image: null })
  const answer = (ok: boolean) => {
    confirm?.resolve(ok)
    setOverlays({ confirm: null })
  }
  return (
    <>
      {confirm && (
        <Dialog title={confirm.title} onClose={() => answer(false)} describedBy={text}>
          <div id={text} className="confirm-text">
            <p>{confirm.message}</p>
            {!!confirm.details?.length && <ul>{confirm.details.map((d, i) => <li key={i}>{d}</li>)}</ul>}
          </div>
          <footer className="dialog-foot">
            {/* O foco abre em Cancelar: um Enter a mais não apaga nada. */}
            <button type="button" className="btn" data-autofocus onClick={() => answer(false)}>Cancelar</button>
            <button type="button" className={confirm.danger ? 'btn btn-danger' : 'btn btn-primary'} onClick={() => answer(true)}>
              {confirm.action}
            </button>
          </footer>
        </Dialog>
      )}
      {image && (
        <Dialog title={image.alt || 'Imagem'} onClose={closeImage}>
          <img className="image-full" src={image.src} alt={image.alt} onClick={closeImage} />
        </Dialog>
      )}
      <Toasts />
    </>
  )
}
