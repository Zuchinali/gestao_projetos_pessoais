import { Download, RotateCcw, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import type { BackupFile, Backups } from '../../shared/types.ts'
import { ApiError, direct, forgetReads, pendingWrites, upload, useNet } from '../api.ts'
import { formatDue, toDay, today } from '../dates.ts'
import { formatSize } from '../files.ts'
import { confirmDialog, toast } from '../ui.tsx'

/** O dia de uma cópia no fuso do aparelho. */
const dayOf = (at: string) => (at.length === 10 ? at : new Date(at).toLocaleDateString('sv'))
const KIND: Record<BackupFile['kind'], string> = { daily: 'cópia do dia', before: 'como estava antes de voltar a um backup', sent: 'enviada por você' }

/** "baixado há 3 dias": quando saiu do servidor a cópia mais nova. `late` = nunca, ou há mais de 14 dias. */
export function savedText(saved: string | null): { text: string; late: boolean } {
  if (!saved) return { text: 'nunca baixado', late: true }
  const n = toDay(today()) - toDay(dayOf(saved))
  return { text: n <= 0 ? 'baixado hoje' : n === 1 ? 'baixado há 1 dia' : `baixado há ${n} dias`, late: n > 14 }
}
const problem = (err: unknown) => toast(err instanceof ApiError ? err.message : 'Não deu: sem conexão com o servidor.', 'error')

/** A tela #/backups: baixar, voltar a uma cópia, e pôr de volta no servidor uma cópia que foi baixada. */
export function BackupsPage({ data, reload }: { data: Backups; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState('')
  const offline = useNet((n) => n.offline)
  const field = useRef<HTMLInputElement>(null)
  const { text, late } = savedText(data.saved)
  // O download é do navegador, e não avisa quando termina: a lista é relida pouco depois.
  const soon = () => void setTimeout(reload, 2500)

  async function restore(b: BackupFile) {
    if (pendingWrites() > 0) return toast('Ainda há alterações sendo enviadas. Espere um instante e tente de novo.')
    const when = b.at.length === 10 ? formatDue(b.at) : new Date(b.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    const ok = await confirmDialog({
      title: `Voltar para a cópia de ${when}?`,
      message: 'Espaços, tarefas, docs, bookmarks, anexos e caixa de entrada voltam a ser os dessa cópia, em todos os aparelhos.',
      details: ['O que foi feito depois dela sai da tela.', 'O estado de agora é guardado antes, nesta lista, e dá para voltar a ele.'],
      action: 'Voltar para esta cópia',
    })
    if (!ok) return
    setBusy('Voltando para a cópia…')
    try {
      await direct('POST', `backups/${b.file}/restore`, {})
      await forgetReads()
      location.assign('/')
    } catch (err) {
      problem(err)
      setBusy('')
      void reload()
    }
  }
  async function send(file: File) {
    setBusy('Enviando a cópia…')
    try {
      await upload('backups', file)
      await reload()
      toast('Cópia enviada. Para usá-la, escolha "Voltar para esta cópia".')
    } catch (err) {
      problem(err)
    }
    setBusy('')
  }

  return (
    <div className="trash">
      <section className="panel">
        <h2 className="prompt">Fora do servidor</h2>
        <p>As cópias diárias ficam no mesmo lugar que os dados. Baixe uma de vez em quando e guarde no computador ou na nuvem.</p>
        <p className={late ? 'panel-error' : 'muted'}>Último backup: {text}.</p>
        <div className="trash-actions">
          <a className="btn btn-primary" href="/api/backup" download={`projetos-${today()}.db`} onClick={soon}><Download size={16} /> Baixar backup de agora</a>
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => field.current!.click()}><Upload size={16} /> Enviar uma cópia baixada</button>
          <input
            ref={field} type="file" accept=".db" hidden aria-label="Arquivo do backup"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void send(file)
            }}
          />
        </div>
        <p className="muted" role="status">{busy || (offline && 'Sem conexão: baixar e voltar precisam dela.')}</p>
      </section>
      <section>
        <h2 className="prompt">Cópias no servidor</h2>
        {data.files.length === 0 && <p className="muted">Nenhuma cópia ainda. A primeira sai no dia em que o servidor sobe.</p>}
        <ul className="trash-list">
          {data.files.map((b) => {
            const day = dayOf(b.at)
            const time = b.at.length > 10 ? `, ${new Date(b.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''
            return (
              <li key={b.file} className="trash-row">
                <div className="trash-main">
                  <span className="trash-title">{formatDue(day)}{time}</span>
                  <span className="trash-meta">{KIND[b.kind]} · {formatSize(b.size)}</span>
                </div>
                <div className="trash-actions">
                  <a className="btn" aria-label={`Baixar: ${formatDue(day)}${time}`} href={`/api/backups/${b.file}`} download={b.file} onClick={soon}><Download size={16} /> Baixar</a>
                  <button type="button" className="btn" aria-label={`Voltar para esta cópia: ${formatDue(day)}${time}`} disabled={Boolean(busy)} onClick={() => void restore(b)}>
                    <RotateCcw size={16} /> Voltar para esta cópia
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
