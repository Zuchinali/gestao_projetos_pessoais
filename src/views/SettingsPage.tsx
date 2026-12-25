import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, direct } from '../api.ts'
import { canPush, pushHour, pushOff, pushOn, pushResume, pushTest } from '../push.ts'
import { confirmDialog, copyText, Field, toast } from '../ui.tsx'

const HOURS = [5, 6, 7, 8, 9, 10, 11, 12]
const problem = (err: unknown) => toast(err instanceof ApiError ? err.message : 'Não deu: sem conexão com o servidor.', 'error')

/** O botão usado some quando o ajuste liga ou desliga: o foco fica na seção, em vez de cair no começo da página. */
function useKeepFocus() {
  const section = useRef<HTMLElement>(null)
  return { section, keepFocus: () => void setTimeout(() => document.activeElement === document.body && section.current?.focus()) }
}

/** A tela #/ajustes: o aviso da manhã (deste aparelho), o endereço do calendário e o acesso. */
export function SettingsPage() {
  return (
    <div className="trash">
      <Morning />
      <Calendar />
      <Access />
    </div>
  )
}

function Morning() {
  const [able, setAble] = useState<boolean | null>(null)
  const [hour, setHour] = useState(pushHour)
  const { section, keepFocus } = useKeepFocus()
  useEffect(() => void canPush().then(setAble), [])
  /** Quantos pedidos faltam: o campo mostra a hora escolhida, e só volta à guardada depois do último. */
  const running = useRef(0)
  async function run(work: () => Promise<unknown>) {
    running.current++
    try {
      await work()
    } catch (err) {
      if (err instanceof ApiError || err instanceof TypeError) problem(err)
      else toast('O navegador não deixou ligar o aviso neste aparelho.', 'error')
    }
    if (--running.current === 0) setHour(pushHour())
    keepFocus()
  }
  const turnOn = () => run(async () => {
    if ((await Notification.requestPermission()) !== 'granted') return toast('As notificações estão bloqueadas para este app. Libere nas configurações do navegador ou do celular.', 'error')
    await pushOn(8)
    toast('Aviso da manhã ligado neste aparelho.')
  })
  return (
    <section ref={section} tabIndex={-1} className="panel">
      <h2 className="prompt">Aviso da manhã</h2>
      <p>Uma notificação por dia, mesmo com o app fechado: “3 atrasadas e 2 para hoje”. Nos dias sem nada, não chega.</p>
      {able === false && <p className="muted">Este navegador não recebe avisos com o app fechado. No Android, funciona com o app instalado, aberto pelo endereço publicado.</p>}
      {able && hour === null && <div className="trash-actions"><button type="button" className="btn btn-primary" onClick={() => void turnOn()}>Ligar neste aparelho</button></div>}
      {able && hour !== null && (
        <>
          <Field label="Hora">
            <select className="input panel-short" value={hour} onChange={(e) => {
              const next = Number(e.target.value)
              setHour(next)
              void run(() => pushOn(next))
            }}>
              {[...new Set([...HOURS, hour])].map((h) => <option key={h} value={h}>{h}h</option>)}
            </select>
          </Field>
          <div className="trash-actions">
            <button type="button" className="btn" onClick={() => void run(pushTest)}>Enviar um teste</button>
            <button type="button" className="btn btn-ghost" onClick={() => void run(pushOff)}>Desligar</button>
          </div>
        </>
      )}
    </section>
  )
}

function Calendar() {
  /** undefined = ainda não se sabe; null = desligado. */
  const [path, setPath] = useState<string | null>()
  const { section, keepFocus } = useKeepFocus()
  useEffect(() => void direct<{ path: string | null }>('GET', 'calendar').then((r) => setPath(r.path), problem), [])
  const url = path && new URL(path, location.href).href
  const set = (on: boolean) => direct<{ path: string | null }>('POST', 'calendar', { on }).then((r) => setPath(r.path), problem).then(keepFocus)
  async function change(on: boolean) {
    const ok = await confirmDialog({
      title: on ? 'Trocar o endereço?' : 'Desligar o calendário?',
      message: `O endereço atual para de funcionar, e os prazos somem de onde ele foi adicionado.${on ? ' Depois é preciso adicionar o novo.' : ''}`,
      action: on ? 'Trocar endereço' : 'Desligar',
    })
    if (ok) await set(on)
  }
  return (
    <section ref={section} tabIndex={-1} className="panel">
      <h2 className="prompt">Prazos no calendário</h2>
      <p>Um endereço particular que mostra as tarefas com prazo no Google Agenda ou em outro calendário. É só leitura.</p>
      <p className="muted">Quem tiver o endereço lê os títulos e os prazos, sem senha. Se ele vazar, troque.</p>
      {path === null && <div className="trash-actions"><button type="button" className="btn btn-primary" onClick={() => void set(true)}>Criar endereço</button></div>}
      {url && (
        <>
          <Field label="Endereço"><input className="input" readOnly value={url} onFocus={(e) => e.target.select()} /></Field>
          <div className="trash-actions">
            <button type="button" className="btn btn-primary" onClick={async () => { if (await copyText(url)) toast('Endereço copiado.') }}>Copiar endereço</button>
            <button type="button" className="btn" onClick={() => void change(true)}>Trocar endereço</button>
            <button type="button" className="btn btn-ghost" onClick={() => void change(false)}>Desligar</button>
          </div>
          <ol className="steps">
            <li>No computador, abra <a href="https://calendar.google.com/calendar/r/settings/addbyurl" target="_blank" rel="noreferrer">Google Agenda → Adicionar por URL</a> (o app do celular não tem essa opção).</li>
            <li>Cole o endereço e confirme. Os prazos passam a aparecer também no celular.</li>
          </ol>
          <p className="muted">O Google relê o endereço quando quer, em geral algumas vezes por dia: uma tarefa nova pode demorar horas para aparecer lá.</p>
        </>
      )}
    </section>
  )
}

function Access() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const { current, next, again } = Object.fromEntries(new FormData(form)) as Record<string, string>
    if (next !== again) return setError('As duas senhas novas não são iguais.')
    setBusy(true)
    try {
      await direct('POST', 'password', { current, next })
      void pushResume() // o servidor esqueceu os avisos de todos; o deste aparelho continua
      form.reset()
      setError('')
      toast('Senha trocada. Os outros aparelhos vão pedir a nova.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sem conexão com o servidor.')
    }
    setBusy(false)
  }
  async function others() {
    const ok = await confirmDialog({
      title: 'Sair de todos os outros aparelhos?', message: 'Só este continua dentro. Nos outros, o app vai pedir a senha.', action: 'Sair dos outros', danger: false,
    })
    if (ok) await direct('POST', 'logout-others', {}).then(() => {
      void pushResume()
      toast('Os outros aparelhos saíram.')
    }, problem)
  }
  const field = (label: string, name: string, autoComplete: string) => (
    <Field label={label}><input className="input" type="password" name={name} autoComplete={autoComplete} required minLength={name === 'current' ? undefined : 12} maxLength={200} onChange={() => setError('')} /></Field>
  )
  return (
    <section className="panel">
      <h2 className="prompt">Senha e aparelhos</h2>
      <form className="panel-form" onSubmit={submit}>
        {field('Senha atual', 'current', 'current-password')}
        {field('Senha nova (12 caracteres ou mais)', 'next', 'new-password')}
        {field('Senha nova, de novo', 'again', 'new-password')}
        <p className="panel-error" role="alert">{error}</p>
        <div className="trash-actions">
          <button className="btn btn-primary" disabled={busy}>Trocar senha</button>
          <button type="button" className="btn" onClick={() => void others()}>Sair dos outros aparelhos</button>
        </div>
      </form>
      <p className="muted">Trocar a senha também tira os outros aparelhos. Se esquecer a nova, troque a APP_PASSWORD no painel da hospedagem: ela passa a valer no lugar.</p>
    </section>
  )
}
