import { ArrowLeft, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocVersion, DocVersionContent } from '../../shared/types.ts'
import { read, useNet, writesIdle } from '../api.ts'
import { formatDue } from '../dates.ts'
import { renderMarkdown } from '../markdown.ts'
import { confirmDialog, Dialog } from '../ui.tsx'

/** "Hoje 14:32", "Ontem 09:05", "23 dez 18:40": o dia no formato curto do app, mais a hora. */
function formatMoment(iso: string): string {
  const at = new Date(iso)
  // O sueco escreve AAAA-MM-DD.
  return `${formatDue(at.toLocaleDateString('sv'))} ${at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
}
const formatSize = (n: number) => (n === 0 ? 'vazio' : n === 1 ? '1 caractere' : `${n.toLocaleString('pt-BR')} caracteres`)

/**
 * Lê `path` do servidor. undefined = ainda não veio (sem conexão, read() insiste até ela voltar); texto = o motivo de o
 * servidor ter recusado.
 */
function useRead<T extends object>(path: string | null): T | string | undefined {
  const [got, setGot] = useState<{ path: string; value: T | string }>()
  useEffect(() => {
    if (!path) return
    let live = true
    // Espera a fila: a gravação que saiu ao abrir o histórico pode ter guardado mais uma versão.
    void writesIdle()
      .then(() => read<T>(path))
      .then(
        (value) => { if (live) setGot({ path, value }) },
        (err: Error) => { if (live) setGot({ path, value: err.message }) },
      )
    return () => {
      live = false
    }
  }, [path])
  return got?.path === path ? got.value : undefined
}

/**
 * Janela "Histórico" de um doc: a lista das versões guardadas e, ao escolher uma, o texto dela em modo leitura, com
 * "Restaurar esta versão". Cada versão é o doc como esteve até aquele momento.
 * `title` é o título atual: só a versão que tinha outro mostra o dela. `onRestore` devolve se restaurou (aí a janela fecha).
 */
export function DocHistory({ docId, title, onRestore, onClose }: {
  docId: number; title: string; onRestore: (versionId: number) => Promise<boolean>; onClose: () => void
}) {
  const offline = useNet((n) => n.offline)
  const [picked, setPicked] = useState<DocVersion | null>(null)
  const [busy, setBusy] = useState(false)
  const versions = useRead<DocVersion[]>(`docs/${docId}/versions`)
  const version = useRead<DocVersionContent>(picked && `docs/${docId}/versions/${picked.id}`)
  const content = typeof version === 'object' ? version.content : null
  const html = useMemo(() => ({ __html: content ? renderMarkdown(content) : '' }), [content])

  // Trocar de passo tira da tela o botão que tinha o foco: ele vai para o "voltar" ou, na volta, para a versão que
  // estava aberta.
  const root = useRef<HTMLDivElement>(null)
  const last = useRef<number>(null)
  useEffect(() => {
    if (picked) last.current = picked.id
    root.current?.querySelector<HTMLElement>(picked ? '.history-bar button' : `[data-version="${last.current}"]`)?.focus()
  }, [picked])

  async function restore(v: DocVersion) {
    const ok = await confirmDialog({
      title: 'Restaurar esta versão?',
      message: 'O doc volta a ser como era nela. A versão atual fica guardada no histórico.',
      action: 'Restaurar',
      danger: false,
    })
    if (!ok) return
    setBusy(true)
    if (await onRestore(v.id)) onClose()
    else setBusy(false)
  }

  /** O que aparece no lugar do que ainda não veio. Sem conexão, quem fala é o aviso do topo. */
  const wait = (got: unknown) =>
    typeof got === 'string' ? (
      <p className="form-error" role="alert">{got}</p>
    ) : got === undefined && !offline ? (
      <p className="history-wait" role="status">Carregando…</p>
    ) : null

  return (
    <Dialog title="Histórico" onClose={onClose}>
      <div ref={root} className="history">
        {offline && <p className="history-offline" role="status">Sem conexão: o histórico precisa do servidor. Ele volta assim que a conexão voltar.</p>}
        {picked ? (
          <>
            <div className="history-bar">
              <button type="button" className="btn btn-ghost" onClick={() => setPicked(null)}><ArrowLeft size={16} /> Versões</button>
              <button type="button" className="btn btn-primary" disabled={busy || offline || content === null} onClick={() => void restore(picked)}>
                <RotateCcw size={16} /> {busy ? 'Restaurando…' : 'Restaurar esta versão'}
              </button>
            </div>
            <h3 className="history-meta">
              <time className="num" dateTime={picked.saved_at}>{formatMoment(picked.saved_at)}</time>
              <span>{formatSize(picked.size)}</span>
              {picked.title !== title && <span>{picked.title}</span>}
            </h3>
            {wait(version)}
            {content !== null && (
              // Com tabIndex, dá para rolar o texto pelo teclado.
              <div className="history-text" tabIndex={0} role="region" aria-label="Texto desta versão">
                {content.trim() ? <div className="md" dangerouslySetInnerHTML={html} /> : <p className="muted">Esta versão não tem texto.</p>}
              </div>
            )}
          </>
        ) : (
          <>
            {wait(versions)}
            {Array.isArray(versions) && (versions.length ? (
              <>
                <p className="muted">O doc como esteve até cada momento. Escolha uma versão para ver o texto.</p>
                <ul className="pick-list" aria-label="Versões">
                  {versions.map((v) => (
                    <li key={v.id}>
                      <button type="button" className="menu-item history-row" data-version={v.id} onClick={() => setPicked(v)}>
                        <time className="num" dateTime={v.saved_at}>{formatMoment(v.saved_at)}</time>
                        <span>{formatSize(v.size)}</span>
                        {v.title !== title && <span className="history-title">{v.title}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted">Ainda não há versões guardadas. O histórico guarda uma versão a cada 10 minutos de edição.</p>
            ))}
          </>
        )}
      </div>
    </Dialog>
  )
}
