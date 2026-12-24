import { Check, X } from 'lucide-react'
import {
  useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode, type SyntheticEvent,
} from 'react'
import { PALETTE, type Priority } from '../shared/types.ts'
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

export function ThemeToggle() {
  return (
    <IconButton
      label="Alternar tema" className="theme-toggle"
      onClick={() => {
        const { dataset } = document.documentElement
        dataset.theme = dataset.theme === 'light' ? 'dark' : 'light'
        remember('tema', dataset.theme)
      }}
    />
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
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
  const { pending, offline, full } = useNet()
  // Só aparece se demorar: piscar "Salvando…" a cada arraste distrai.
  const [slow, setSlow] = useState(false)
  const busy = pending > 0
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
      {offline ? (busy ? 'Sem conexão. Salvo assim que voltar.' : 'Sem conexão') : slow ? 'Salvando…' : ''}
    </span>
  )
}

/** O navegador às vezes fecha a janela sem deixar cancelar (dois Esc seguidos). Se ela ainda devia estar aberta, reabre. */
export const reopen = (e: SyntheticEvent<HTMLDialogElement>) => {
  const el = e.currentTarget
  if (e.target === el && el.isConnected && !el.open) el.showModal()
}

/** Janela modal nativa: prende o foco, fecha com Esc e com clique fora. `side` = painel lateral (tela cheia no celular). */
export function Dialog({ title, onClose, children, side = false, hideTitle = false }: {
  title: string; onClose: () => void; children: ReactNode; side?: boolean; hideTitle?: boolean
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
      aria-label={title}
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

export type MenuItem =
  | { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; checked?: boolean; disabled?: boolean }
  | 'separator'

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
              ) : (
                <button
                  key={i} type="button" className={item.danger ? 'menu-item danger' : 'menu-item'} disabled={item.disabled}
                  role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
                  onClick={() => { close(); button.current?.focus(); item.onSelect() }}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.checked && <Check size={16} aria-hidden className="menu-check" />}
                </button>
              ),
            )}
          </div>
        </div>
      )}
    </>
  )
}

// Avisos e confirmações podem ser chamados de qualquer lugar; <Overlays/> (montado uma vez no App) e cada Dialog os desenham.
type Toast = { id: number; text: string; kind: 'info' | 'error' }
type Confirm = { title: string; message: string; action: string; danger: boolean; resolve: (ok: boolean) => void }
let overlays: { toasts: Toast[]; confirm: Confirm | null } = { toasts: [], confirm: null }
const listeners = new Set<() => void>()
const setOverlays = (patch: Partial<typeof overlays>) => {
  overlays = { ...overlays, ...patch }
  listeners.forEach((l) => l())
}
let toastId = 0
const dismiss = (id: number) => setOverlays({ toasts: overlays.toasts.filter((t) => t.id !== id) })

export function toast(text: string, kind: Toast['kind'] = 'info') {
  if (overlays.toasts.some((t) => t.text === text)) return
  const id = ++toastId
  setOverlays({ toasts: [...overlays.toasts.slice(-2), { id, text, kind }] })
  setTimeout(() => dismiss(id), kind === 'error' ? 7000 : 3500)
}

/** `await confirmDialog({...})` → true se a pessoa confirmou. */
export function confirmDialog({ title, message, action, danger = true }: {
  title: string; message: string; action: string; danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => setOverlays({ confirm: { title, message, action, danger, resolve } }))
}

const useOverlays = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => void listeners.delete(l) }, () => overlays)

function Toasts() {
  const { toasts, confirm } = useOverlays()
  const host = useRef<HTMLDivElement>(null)
  // Reabrir o popover o leva para cima de qualquer janela modal aberta depois dele.
  useEffect(() => {
    const el = host.current!
    if (el.matches(':popover-open')) el.hidePopover()
    if (toasts.length) el.showPopover()
  }, [toasts, confirm])
  return (
    <div ref={host} popover="manual" className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span>{t.text}</span>
          <IconButton label="Dispensar" onClick={() => dismiss(t.id)}><X size={16} /></IconButton>
        </div>
      ))}
    </div>
  )
}

export function Overlays() {
  const { confirm } = useOverlays()
  const answer = (ok: boolean) => {
    confirm?.resolve(ok)
    setOverlays({ confirm: null })
  }
  return (
    <>
      {confirm && (
        <Dialog title={confirm.title} onClose={() => answer(false)}>
          <p className="confirm-text">{confirm.message}</p>
          <footer className="dialog-foot">
            <button type="button" className="btn" onClick={() => answer(false)}>Cancelar</button>
            <button type="button" className={confirm.danger ? 'btn btn-danger' : 'btn btn-primary'} data-autofocus onClick={() => answer(true)}>
              {confirm.action}
            </button>
          </footer>
        </Dialog>
      )}
      <Toasts />
    </>
  )
}
