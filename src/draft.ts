import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

export type DraftState = 'saved' | 'dirty' | 'saving' | 'error'

/**
 * Texto com salvamento automático que não perde o que foi digitado: salva `delay` ms após parar de digitar, ao
 * chamar flush() (use no onBlur), ao desmontar e ao esconder/fechar a aba.
 * Use com `key={id}` no componente, para o rascunho de um item nunca ser salvo em outro.
 * `value` que muda por fora (outro aparelho) é adotado só se não houver edição pendente.
 * `save` recebe também o texto de antes da edição. Devolve false se foi recusado: o texto fica na tela e a próxima
 * edição ou flush tenta de novo. Devolve um texto se o servidor acrescentou algo no fim (edição de outro aparelho).
 */
export function useDraft(
  value: string,
  save: (text: string, before: string) => Promise<boolean | string>,
  { delay = 700, required = false }: { delay?: number; required?: boolean } = {},
) {
  const [text, setTextState] = useState(value)
  const [state, setState] = useState<DraftState>('saved')
  const current = useRef(value)
  /** Último texto entregue para gravar, e o último que o servidor confirmou. */
  const saved = useRef(value)
  const confirmed = useRef(value)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const running = useRef<Promise<void>>(undefined)
  const saveRef = useRef(save)
  useEffect(() => {
    saveRef.current = save
  })

  const send = useCallback(async () => {
    const sent = current.current
    const previous = saved.current
    if (required && !sent.trim()) {
      current.current = previous
      setTextState(previous)
      setState('saved')
      return
    }
    saved.current = sent
    setState('saving')
    const ok = await saveRef.current(sent, previous)
    if (ok !== false) confirmed.current = sent
    else if (saved.current === sent) saved.current = confirmed.current
    // Se já há outra gravação a caminho, é a resposta dela que traz o acréscimo.
    if (typeof ok === 'string' && ok !== sent && saved.current === sent) {
      saved.current = confirmed.current = ok
      const field = document.activeElement
      const at = field instanceof HTMLTextAreaElement && field.value === current.current ? field.selectionStart : null
      current.current += ok.slice(sent.length)
      flushSync(() => setTextState(current.current))
      // Trocar o texto manda o cursor para o fim; quem está digitando continua de onde estava.
      if (at !== null) (field as HTMLTextAreaElement).setSelectionRange(at, at)
    }
    setState(ok === false ? 'error' : current.current === saved.current ? 'saved' : 'dirty')
  }, [required])
  /** Grava o que falta e espera a resposta, inclusive a de uma gravação já a caminho. */
  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    if (current.current !== saved.current) running.current = send()
    await running.current
  }, [send])
  /** O servidor já tem o texto da tela. */
  const settled = useCallback(() => current.current === confirmed.current, [])

  const setText = useCallback(
    (next: string) => {
      current.current = next
      setTextState(next)
      clearTimeout(timer.current)
      if (next === saved.current) return setState('saved')
      setState('dirty')
      if (required && !next.trim()) return
      timer.current = setTimeout(flush, delay)
    },
    [delay, flush, required],
  )

  /** Troca o texto pelo que veio do servidor, descartando a edição local. */
  const reset = useCallback((next: string) => {
    clearTimeout(timer.current)
    current.current = saved.current = confirmed.current = next
    setTextState(next)
    setState('saved')
  }, [])

  useEffect(() => {
    if (current.current === saved.current && value !== saved.current) reset(value)
  }, [value, reset])

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush()
    }
    const onUnload = (e: BeforeUnloadEvent) => {
      if (current.current !== saved.current) {
        void flush()
        e.preventDefault()
      }
    }
    document.addEventListener('visibilitychange', onHide)
    addEventListener('beforeunload', onUnload)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      removeEventListener('beforeunload', onUnload)
      void flush()
    }
  }, [flush])

  return { text, setText, flush, settled, reset, state }
}
