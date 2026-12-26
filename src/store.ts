import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Agenda, AgendaItem, Backups, Bookmark, Doc, DocMeta, InboxItem, Restored, Space, SpaceData, Status, Task, TrashItem, WithNext } from '../shared/types.ts'
import {
  ApiError, getNet, keepRead, lastRead, patchRead, pendingWrites, read, readOrLast, refusedText, restoreTrash, resumeWrites, undoDelete, write,
  writesIdle, type Saved, type Trashed,
} from './api.ts'
import { pushed, type Dates } from './blockers.ts'
import { duePatch, formatDate, formatDue, toDay, today, addDays } from './dates.ts'
import { moveBefore } from './order.ts'
import { dropRecent } from './recents.ts'
import { go, itemRoute } from './router.ts'
import { copyText, toast } from './ui.tsx'

/** O texto de um doc que não pôde entrar no original vira uma cópia, em vez de se perder. */
export const copyTitle = (title: string) => `${title.trim().slice(0, 280) || 'Sem título'} (minha versão)`

/**
 * O aviso de uma gravação que o servidor recusou. Na hora, basta o motivo: a pessoa acabou de fazer a alteração. Fora de
 * hora (retomada de outra sessão, ou recusada bem depois de feita, sem conexão) diz também de que item era. Se a
 * gravação levava um texto (descrição da tarefa, doc, anotação), o aviso, que fica até ser dispensado, deixa copiá-lo; se a cópia
 * falhar, ele volta.
 */
function refused(err: unknown, resumed?: Saved): undefined {
  const reason = err instanceof Error ? err.message : 'Não deu para salvar.'
  const saved = resumed ?? (err instanceof ApiError ? err.saved : undefined)
  const explain = saved && (resumed || (err as ApiError).late)
  const text = [saved?.body?.content, saved?.body?.description, saved?.body?.text].find((t) => typeof t === 'string' && t.trim()) as string | undefined
  const warn = () =>
    toast(explain ? refusedText(saved, reason) : reason, 'error', {
      action: text ? { label: 'Copiar o texto', run: async () => void ((await copyText(text)) || warn()) } : undefined,
    })
  warn()
  return undefined
}

resumeWrites((saved, err) => {
  const { method, path, body } = saved
  const status = err instanceof ApiError ? err.status : 0
  const theirs = status === 409 ? ((err as ApiError).data as Doc | undefined) : undefined
  if (path.startsWith('docs/') && theirs && typeof body?.content === 'string' && body.content !== theirs.content) {
    const title = copyTitle(theirs.title)
    write('POST', 'docs', () => ({ space_id: theirs.space_id, title, content: body.content })).then(
      () => toast(`O doc original mudou em outro aparelho. Seu texto ficou em "${title}".`),
      () => toast(`Não deu para guardar o seu texto de "${theirs.title}".`, 'error'),
    )
    // Excluir o que já não existe deu no que a pessoa queria: não há o que avisar.
  } else if (!(method === 'DELETE' && status === 404)) refused(err, saved)
})

type New<T, Optional extends keyof T = never> = Omit<T, 'id' | 'space_id' | 'position' | 'created_at' | 'done_at' | Optional> &
  Partial<Pick<T, Optional>>
export type NewTask = Pick<Task, 'status_id' | 'title'> & Partial<New<Task>>

/**
 * Tarefa como a tela a vê. `pending`: criada agora e ainda não gravada (sem conexão, fica assim até a fila enviar).
 * O id dela é provisório (negativo) e troca quando o servidor responde. Cartão pendente não abre, não é arrastado nem
 * serve de alvo de arraste; as ações da store sobre ele não fazem nada.
 */
export type LocalTask = Task & { pending?: true }
type Data = Omit<SpaceData, 'tasks'> & { tasks: LocalTask[] }

/**
 * Os ids provisórios descem a partir de menos-agora, e não de zero: o espaço guardado no aparelho (veja useResource)
 * pode reabrir com cartões pendentes de outra sessão, e um cartão novo com o mesmo id passaria por um deles. Esses
 * cartões reabertos são inertes como todo pendente (não abrem, não arrastam, e `real` não os conhece: nenhuma gravação
 * sai em nome deles); somem quando a fila retomada esvazia e o espaço é relido.
 */
let tempId = -Date.now()
/** Id provisório → id que o servidor deu. */
const born = new Map<number, number>()
/**
 * Nenhum id provisório vai ao servidor: vira o de verdade, ou null se a tarefa não nasceu (recusada). Chamado dentro do
 * corpo da gravação, que a fila avalia na hora do envio: a criação está sempre antes na fila, então já respondeu.
 * ponytail: a cópia guardada no aparelho é feita ao enfileirar, ainda sem o id de verdade. Se a aba fechar sem conexão
 * com um arraste para "antes de um cartão pendente" na fila, a retomada manda before_id nulo e o cartão vai para o fim
 * da coluna. Para acertar, a retomada precisaria trocar o id provisório pelo da criação retomada.
 */
const real = (id: number | null) => (id !== null && id < 0 ? (born.get(id) ?? null) : id)
const unborn = Promise.resolve(undefined)

/** A regra de done_at do servidor (syncDone), repetida para a tela não esperar a resposta nem reler o espaço. */
const stamp = (done: boolean | undefined, had: string | null | undefined) => (done ? (had ?? new Date().toISOString()) : null)
const isDone = (d: Data, statusId: number) => d.statuses.find((s) => s.id === statusId)?.done

/** O `reload` de cada useResource montado (lista de espaços, espaço aberto, Lixeira, Hoje). */
const reloads = new Set<() => unknown>()
/** Roda `fn` junto com cada releitura geral (reloadAll). Devolve como parar. */
export function onReload(fn: () => unknown) {
  reloads.add(fn)
  return () => void reloads.delete(fn)
}
/** Relê tudo o que está aberto: algo mudou no servidor por fora das stores (item que voltou da lixeira, anexo enviado ou removido). */
export function reloadAll() {
  for (const reload of reloads) void reload()
}

/** O `sync` de cada useResource montado: relê, a não ser que já esteja lendo. */
const syncs = new Set<() => void>()
let synced = 0
/**
 * Sincronia leve: com a aba visível, com conexão e com a fila parada, tudo o que está aberto é relido, e o que mudou em
 * outro aparelho aparece (resposta igual à que está na tela não redesenha nada). `gap`: o mínimo, em ms, desde a
 * última vez; a volta do foco chega por dois eventos e conta uma vez só. Com gravação pendente não relê: a resposta
 * desfaria na tela o que ainda não foi enviado.
 */
function syncAll(gap: number) {
  if (document.visibilityState !== 'visible' || !navigator.onLine || pendingWrites() > 0 || Date.now() - synced < gap) return
  synced = Date.now()
  for (const sync of syncs) sync()
}
let watching = false
/** Liga a sincronia leve, uma vez só para o app inteiro: a cada 60 s e na volta do foco. */
function watchSync() {
  if (watching) return
  watching = true
  setInterval(syncAll, 60_000, 0)
  const onFocus = () => syncAll(5000)
  addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', onFocus)
}

/**
 * O aviso "<label> · Desfazer" de uma exclusão que já está na fila (`deleted` = o que mutate devolveu; veja undoDelete
 * em api.ts). Depois de o item voltar, todas as telas montadas releem: o aviso pode ser apertado com outra tela aberta
 * (a Lixeira, ou o mesmo espaço depois de sair e voltar), e não só a que excluiu.
 */
function undoable(label: string, deleted: Promise<Trashed | undefined>) {
  toast(label, 'info', {
    action: {
      label: 'Desfazer',
      run: async () => {
        // O pedido de desfazer só existe nesta aba (veja undoDelete): o aviso não promete mais do que isso.
        if (getNet().offline) toast('Sem conexão: o item volta quando ela voltar. Se o app fechar antes, ele fica na Lixeira.')
        if (await undoDelete(deleted).catch(refused)) reloadAll()
      },
    },
  })
  return deleted
}

/**
 * Concluir uma tarefa que repete faz o servidor criar a próxima, que vem no campo `next` da resposta dessa gravação
 * (mover, editar, marcar a coluna como concluída, excluir a coluna): avisa "Próxima criada para 31 dez." e as devolve.
 * O campo `freed` traz quem só esperava por ela: avisa "Liberou: X, Y", para saber o que já dá para começar.
 */
function sayNext(result: unknown): Task[] {
  const next = (result as WithNext<object> | null | undefined)?.next ?? []
  for (const t of next) toast(`Próxima criada para ${formatDate(t.due_date!)}.`)
  const freed = (result as WithNext<object> | null | undefined)?.freed
  if (freed) toast(`Liberou: ${freed.slice(0, 3).map((t) => t.trim() || 'Sem título').join(', ')}${freed.length > 3 ? ` e mais ${freed.length - 3}` : ''}`)
  return next
}

/**
 * Desfazer a conclusão de uma tarefa que repete: a repetição volta para ela, e a próxima, que a conclusão criou
 * (`result` = a resposta dessa gravação), sai. Sem isso ficariam as duas.
 */
async function giveBackRepeat(task: Task, result: unknown) {
  const next = (result as WithNext<object> | null | undefined)?.next ?? []
  if (!task.repeat || !next.length) return
  await write('PATCH', `tasks/${task.id}`, () => ({ repeat: task.repeat }))
  for (const t of next) await write('DELETE', `tasks/${t.id}`)
}
/** O que a conexão caída muda num "Desfazer": ele só sai quando ela voltar. */
const warnOffline = (what: string) => {
  if (getNet().offline) toast(`Sem conexão: ${what} quando ela voltar.`)
}

/** Cria num espaço que não está na tela (janela "Nova tarefa"): não há cartão para aparecer, mas a tela Hoje relê. undefined = recusado. */
export const createTaskIn = (spaceId: number, body: NewTask) =>
  write<WithNext<Task>>('POST', 'tasks', () => ({ space_id: spaceId, ...body })).then((task) => (sayNext(task), reloadAll(), task), refused)

/**
 * Dados do servidor + mudanças otimistas. Se o servidor recusar algo, avisa e recarrega a verdade.
 * Abre na hora: a última resposta guardada neste aparelho (api.ts, lastRead) aparece já, e a nova chega por trás; sem
 * conexão fica a guardada, com o "Sem conexão" de sempre no topo.
 * O que fica guardado é sempre o que a tela mostra, mudanças otimistas inclusive: quem edita sem conexão, fecha e
 * reabre encontra as edições (que estão na fila e saem quando a conexão voltar), e não a tela de antes delas.
 * ponytail: o guardado é o resultado, não a lista do que falta enviar. Uma edição que o servidor recusar ao ser
 * retomada some da tela na releitura seguinte (o aviso de recusa diz qual foi); e criar espaço, coluna ou doc não é
 * otimista, então o criado sem conexão só aparece depois de enviado. Para mais do que isso, refazer a tela a partir da
 * resposta guardada + fila.
 */
function useResource<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** O servidor já respondeu: o que a tela mostra não é mais só o que este aparelho tinha guardado. */
  const [fresh, setFresh] = useState(false)
  const epoch = useRef(0)
  /** O que a tela mostra, e o texto (JSON) disso, que é também o que está guardado no aparelho. */
  const shown = useRef<{ data: T; text: string } | null>(null)
  const mounted = useRef(false)
  /** A leitura em andamento, e se alguém pediu outra depois de ela sair. */
  const flight = useRef<Promise<void> | null>(null)
  const stale = useRef(false)

  const show = useCallback(
    (next: T, text = JSON.stringify(next)) => {
      shown.current = { data: next, text }
      // Tela que já saiu (a gravação dela ainda pode responder) não regrava: a que está aberta sabe mais.
      if (mounted.current) keepRead(path, text)
      setData(next)
    },
    [path],
  )

  const load = useCallback(async () => {
    for (;;) {
      await writesIdle()
      const before = epoch.current
      stale.current = false
      let fresh: T
      try {
        fresh = await read<T>(path)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Não deu para carregar.'
        if (err instanceof ApiError && err.status === 404) setMissing(true)
        // Com dados na tela, basta o aviso. Sem eles a tela ficaria vazia: ela mostra o erro e "Tentar de novo".
        else if (shown.current) toast(message, 'error')
        else setError(message)
        return
      }
      // Houve gravação, ou outro pedido de releitura, enquanto a leitura viajava: esta resposta já nasceu velha.
      if (pendingWrites() > 0 || epoch.current !== before || stale.current) continue
      setError(null)
      setFresh(true)
      const text = JSON.stringify(fresh)
      // Igual ao que a tela mostra: o estado fica como está e nada redesenha. (Guarda de novo, caso o guardado tenha
      // sido apagado por uma sessão vencida; se continua lá, keepRead não faz nada.)
      if (text === shown.current?.text) keepRead(path, text)
      else show(fresh, text)
      return
    }
  }, [path, show])

  /**
   * Relê do servidor. Pedida com uma leitura em andamento, entra nela em vez de abrir outra; e, se a resposta já vinha
   * a caminho (pode ser de antes do que motivou o pedido), essa leitura lê mais uma vez.
   */
  const reload = useCallback(() => {
    stale.current = true
    return (flight.current ??= load().finally(() => {
      flight.current = null
    }))
  }, [load])

  useEffect(() => {
    mounted.current = true
    let live = true
    void lastRead(path).then((text) => {
      // Só vale se o servidor ainda não respondeu. Texto ilegível é como não ter guardado.
      if (!live || text === undefined || shown.current) return
      try {
        show(JSON.parse(text) as T, text)
      } catch {
        // segue esperando a leitura
      }
    })
    void reload()
    const sync = () => void (flight.current ?? reload())
    reloads.add(reload)
    syncs.add(sync)
    watchSync()
    return () => {
      mounted.current = false
      live = false
      reloads.delete(reload)
      syncs.delete(sync)
    }
  }, [path, reload, show])

  const mutate = useCallback(
    async <R>(optimistic: ((d: T) => T) | null, request: () => Promise<R>, commit?: (d: T, r: R) => T): Promise<R | undefined> => {
      epoch.current++
      if (optimistic && shown.current) show(optimistic(shown.current.data))
      try {
        const result = await request()
        epoch.current++
        if (commit && shown.current) show(commit(shown.current.data, result))
        return result
      } catch (err) {
        void reload()
        return refused(err)
      }
    },
    [reload, show],
  )

  return { data, missing, error, fresh, reload, mutate }
}

const patchById = <T extends { id: number }>(list: T[], id: number, patch: Partial<NoInfer<T>>) =>
  list.map((x) => (x.id === id ? { ...x, ...patch } : x))
const without = <T extends { id: number }>(list: T[], id: number) => list.filter((x) => x.id !== id)

/** A lista com as tarefas da coluna na ordem de `ids`, nos mesmos lugares; quem não está em `ids` fica depois. */
function arrange<T extends Task>(tasks: T[], statusId: number, ids: number[]): T[] {
  const at = new Map(ids.map((id, i) => [id, i]))
  const column = tasks.filter((t) => t.status_id === statusId).sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || 0)
  let i = 0
  return tasks.map((t) => (t.status_id === statusId ? column[i++]! : t))
}

export { moveBefore } // o Quadro ainda importa daqui

export function useSpaces() {
  const { data, error, fresh, reload, mutate } = useResource<Space[]>('spaces')
  return useMemo(
    () => ({
      spaces: data,
      /** false enquanto a lista é só a guardada neste aparelho: um espaço criado em outro ainda pode estar a caminho. */
      fresh,
      /** A lista não carregou e não há o que mostrar: a tela oferece `reload`. */
      error,
      reload,
      create: (body: New<Space, 'archived'>) =>
        mutate(null, () => write<Space>('POST', 'spaces', () => body), (d, r) => [...d, r]),
      update: (id: number, patch: Partial<New<Space>>) =>
        mutate((d) => patchById(d, id, patch), () => write('PATCH', `spaces/${id}`, () => patch)),
      /** Arquivado sai da lista e da tela Hoje, mas nada é apagado. */
      archive: (id: number, archived: boolean) => {
        // Relê tudo: a tela Hoje pode estar aberta.
        const set = (value: boolean) =>
          mutate((d) => patchById(d, id, { archived: value }), () => write('PATCH', `spaces/${id}`, () => ({ archived: value }))).then((ok) => (reloadAll(), ok))
        toast(archived ? 'Espaço arquivado' : 'Espaço desarquivado', 'info', { action: { label: 'Desfazer', run: () => void set(!archived) } })
        return set(archived)
      },
      move: (id: number, beforeId: number | null) =>
        mutate((d) => moveBefore(d, id, beforeId), () => write('POST', `spaces/${id}/move`, () => ({ before_id: beforeId }))),
      /** Some da lista na hora e mostra "Espaço excluído · Desfazer". A confirmação é de quem chama. */
      remove: (id: number) =>
        undoable('Espaço excluído', mutate((d) => without(d, id), () => write<Trashed>('DELETE', `spaces/${id}`))),
    }),
    [data, error, fresh, reload, mutate],
  )
}

/** A tela Backups e o lembrete da barra lateral. */
export const useBackups = () => useResource<Backups>('backups')

export type SendTo = { kind: 'task' | 'doc' | 'bookmark'; space_id: number }
/** A caixa de entrada. Use uma vez só, no Shell: o número na barra lateral e a tela mostram a mesma lista. */
export function useInbox() {
  const { data, error, reload, mutate } = useResource<InboxItem[]>('inbox')
  return useMemo(
    () => ({
      items: data,
      error,
      reload,
      /** Guarda `text`: como item novo ou no lugar do de `item`. Com `to`, vai direto para um espaço (e `item` sai da caixa). */
      save: async (text: string, to?: SendTo, item?: InboxItem) => {
        const temp = tempId--
        if (!to) toast(item ? 'Salvo na caixa de entrada' : 'Guardado na caixa de entrada', 'info', { action: { label: 'Ver', run: () => go({ page: 'entrada' }) } })
        else warnOffline('vai para o espaço')
        const saved = await mutate(
          (d) => (item ? (to ? without(d, item.id) : patchById(d, item.id, { text })) : to ? d : [{ id: temp, text, created_at: new Date().toISOString() }, ...d]),
          () => write<InboxItem | Restored>('POST', item ? `inbox/${item.id}` : 'inbox', () => ({ text, ...to })),
          (d, r) => ('kind' in r ? d : d.map((x) => (x.id === temp ? r : x))),
        )
        if (!saved || !('kind' in saved)) return
        reloadAll()
        toast({ task: 'Virou tarefa', doc: 'Virou doc', bookmark: 'Virou bookmark' }[saved.kind as SendTo['kind']], 'info', {
          action: { label: 'Abrir', run: () => go(itemRoute(saved.kind, saved.space_id, saved.id)) },
        })
      },
      remove: (id: number) => {
        const gone = mutate((d) => without(d, id), () => write('DELETE', `inbox/${id}`))
        toast('Excluído da caixa de entrada', 'info', {
          action: { label: 'Desfazer', run: async () => {
            warnOffline('o item volta')
            await gone
            await write('POST', `inbox/${id}/restore`, () => ({})).catch(refused)
            void reload()
          } },
        })
        return gone
      },
    }),
    [data, error, reload, mutate],
  )
}
export type Inbox = ReturnType<typeof useInbox>

/** A tela Lixeira. Restaurar, excluir de vez e esvaziar tiram a linha na hora; se o servidor recusar, o aviso diz por quê e a lista volta. */
export function useTrash() {
  const { data, error, reload, mutate } = useResource<TrashItem[]>('trash')
  return useMemo(
    () => ({
      items: data,
      error,
      reload,
      /** undefined = recusado (o espaço do item foi excluído, ou o item já saiu da lixeira). */
      restore: (id: number) => mutate((d) => without(d, id), () => restoreTrash(id)),
      purge: (id: number) => mutate((d) => without(d, id), () => write('DELETE', `trash/${id}`)),
      /** Só até o item mais novo desta lista: o que entrou na lixeira depois de ela ser lida não foi visto, e fica. */
      empty: () => mutate(() => [], () => write('DELETE', `trash?until=${Math.max(0, ...(data ?? []).map((i) => i.id))}`)),
    }),
    [data, error, reload, mutate],
  )
}

/**
 * Devolve à coluna e à posição de antes uma tarefa que a tela Hoje concluiu; `item` é ela como estava. A agenda não sabe
 * quem vinha depois dela na coluna: o espaço diz. Quem saiu deixou um buraco na numeração, então a vizinha de baixo é a
 * primeira com posição maior (ou igual, e id maior).
 * ponytail: sem conexão a leitura espera, e o pedido só existe nesta aba (como o Desfazer de uma exclusão). Se
 * incomodar, `move` no servidor passa a aceitar a posição de antes.
 */
export async function uncomplete(item: Pick<Task, 'id' | 'space_id' | 'status_id' | 'position'>) {
  await writesIdle()
  const { tasks } = await read<SpaceData>(`spaces/${item.space_id}`)
  const below = tasks.find(
    (t) => t.status_id === item.status_id && t.id !== item.id &&
      (t.position > item.position || (t.position === item.position && t.id > item.id)),
  )
  return write('POST', `tasks/${item.id}/move`, () => ({ status_id: item.status_id, before_id: below?.id ?? null }))
}

/** Tira a tarefa das listas de abertas. (A resposta guardada no aparelho pode ser de antes de `ongoing` existir.) */
const leave = (d: Agenda, id: number): Agenda => ({
  ...d, overdue: without(d.overdue, id), today: without(d.today, id), starts: without(d.starts, id),
  ongoing: without(d.ongoing ?? [], id), week: without(d.week, id),
})

/** A tela Hoje: as tarefas com prazo de todos os espaços (GET agenda). */
export function useAgenda() {
  // O dia entra no caminho (o servidor ignora) só para a resposta guardada valer por um dia: as listas vêm prontas
  // do servidor, e a de ontem mostraria as tarefas de ontem como "Hoje" e nenhuma atrasada.
  const { data, error, reload, mutate } = useResource<Agenda>(`agenda?d=${today()}`)
  return useMemo(
    () => ({
      agenda: data,
      error,
      reload,
      /**
       * Leva a tarefa para a coluna concluída do espaço dela (item.done_status_id, que não pode ser null). Ela some das
       * listas na hora, e o aviso "Concluída · Desfazer" a devolve à coluna e à posição de antes. undefined = recusado.
       * Se ela repete, o Desfazer devolve a repetição e tira a próxima, criada ao concluir.
       */
      complete: (item: AgendaItem) => {
        const done = mutate(
          (d) => leave(d, item.id),
          () => write<WithNext<Task>>('POST', `tasks/${item.id}/move`, () => ({ status_id: item.done_status_id })),
        )
        // A lista se refaz: a tarefa entra nas concluídas, e a próxima de uma que repete pode cair nos próximos dias.
        void done.then((moved) => moved && (sayNext(moved), reload()))
        toast('Concluída', 'info', {
          action: {
            label: 'Desfazer',
            run: async () => {
              warnOffline('a tarefa volta para a coluna dela')
              const moved = await done
              if (!moved) return
              await uncomplete(item).then(() => giveBackRepeat(item, moved)).catch(refused)
              reloadAll()
            },
          },
        })
        return done
      },
      /**
       * Adia a tarefa para `day`, com "Adiada para … · Desfazer". O que anda é o prazo; na tarefa que está na lista por
       * começar hoje, é o início, e o prazo só vai junto se o dia novo passar dele.
       * Se com o prazo novo alguém que depende dela começaria antes de ela terminar, um segundo aviso oferece "Empurrar N
       * junto", como no Quadro. Ele vem depois porque a agenda não traz quem depende de quem: o espaço é lido então.
       */
      postpone: (item: AgendaItem, day: string) => {
        const starts = item.start_date === today()
        const patch: Partial<Dates> = starts
          ? item.due_date && day <= item.due_date ? { start_date: day } : { start_date: day, due_date: item.due_date && addDays(item.due_date, toDay(day) - toDay(item.start_date!)) }
          : duePatch(item, day)
        const saved = mutate((d) => leave(d, item.id), () => write<Task>('PATCH', `tasks/${item.id}`, () => patch))
        /** As datas de antes: a dela e, depois de "Empurrar junto", as das outras. O Desfazer dos dois avisos devolve todas. */
        const before: Dates[] = [item]
        let undone = false
        const undo = {
          label: 'Desfazer',
          run: async () => {
            if (undone) return // já desfeito pelo outro aviso
            undone = true
            warnOffline('as datas de antes voltam')
            if (!(await saved)) return
            await Promise.all(before.map((t) =>
              write('PATCH', `tasks/${t.id}`, () => ({ start_date: t.start_date, due_date: t.due_date })).catch(refused)))
            reloadAll()
          },
        }
        void saved.then(async (ok) => {
          if (!ok) return
          void reload()
          if (patch.due_date === undefined) return
          await writesIdle()
          const space = await read<SpaceData>(`spaces/${item.space_id}`).catch(() => null)
          const later = space ? pushed(space.tasks, space.statuses, item.id) : []
          if (!later.length || undone) return
          const one = later.length === 1
          const title = item.title.trim() || 'Sem título'
          const name = `“${title.length > 40 ? `${title.slice(0, 40).trim()}…` : title}”`
          toast(one ? `1 tarefa que depende de ${name} começaria antes` : `${later.length} tarefas que dependem de ${name} começariam antes`, 'info', {
            action: [undo, {
              label: `Empurrar ${later.length} junto`,
              run: async () => {
                if (undone) return
                before.push(...later.flatMap((t) => space!.tasks.find((s) => s.id === t.id) ?? []))
                toast(one ? '1 tarefa empurrada' : `${later.length} tarefas empurradas`, 'info', { action: undo })
                await Promise.all(later.map(({ id, ...dates }) => write('PATCH', `tasks/${id}`, () => dates).catch(refused)))
                reloadAll()
              },
            }],
          })
        })
        toast(`Adiada para ${formatDue(day).toLowerCase()}`, 'info', { action: undo })
        return saved
      },
    }),
    [data, error, reload, mutate],
  )
}

export type SaveDocResult = { ok: true } | { ok: false; conflict: Doc | null }

/** Um espaço aberto. Todas as telas leem `data` e gravam por aqui; as ações nunca lançam erro (o aviso já aparece). */
export function useSpaceStore(spaceId: number) {
  const { data, missing, error, reload, mutate: plainMutate } = useResource<Data>(`spaces/${spaceId}`)
  // Versão de cada doc que ESTA tela conhece. Só muda ao carregar o conteúdo ou ao salvar; nunca pela lista,
  // senão uma edição feita em outro aparelho seria sobrescrita sem aviso.
  const revs = useRef(new Map<number, number>())

  return useMemo(() => {
    // Toda gravação daqui passa por este mutate. Se a resposta trouxe a próxima de uma tarefa que repete (veja sayNext),
    // o espaço é relido: ela entra na tela, e a que foi concluída aparece sem a repetição, como o servidor a deixou.
    const mutate: typeof plainMutate = async (optimistic, request, commit) => {
      const result = await plainMutate(optimistic, request, commit)
      if (sayNext(result).some((t) => t.space_id === spaceId)) void reload()
      return result
    }
    // Quem bloqueia quem sai da lista de tarefas a cada mudança dela, uma vez só: o Quadro pergunta por cartão.
    const byId = new Map(data?.tasks.map((t) => [t.id, t]))
    const doneColumns = new Set(data?.statuses.filter((s) => s.done).map((s) => s.id))
    /** As tarefas que bloqueiam esta, na ordem de task.blocked_by. Id que não está na tela (acabou de ser excluída) fica de fora. */
    const blockers = (task: Task): LocalTask[] => task.blocked_by.flatMap((id) => byId.get(id) ?? [])
    const setDocMeta = (d: Data, meta: DocMeta): Data => ({
      ...d,
      docs: [meta, ...without(d.docs, meta.id)],
    })
    /** O cartão aparece na hora, pendente, depois de `afterId` (ou no fim); a resposta do servidor troca o provisório. */
    const create = async (body: NewTask, afterId?: number) => {
      const id = --tempId
      const draft: LocalTask = {
        description: '', priority: 0, start_date: null, due_date: null, tags: [], subtasks: [], repeat: '', blocked_by: [], files: 0, ...body,
        id, space_id: spaceId, position: 0, created_at: new Date().toISOString(), done_at: null, pending: true,
      }
      const saved = await mutate(
        (d) => {
          const card = { ...draft, done_at: stamp(isDone(d, body.status_id), null) }
          const at = d.tasks.findIndex((t) => t.id === afterId)
          return { ...d, tasks: at < 0 ? [...d.tasks, card] : [...d.tasks.slice(0, at + 1), card, ...d.tasks.slice(at + 1)] }
        },
        async () => {
          const task = await write<WithNext<Task>>('POST', 'tasks', () => ({ space_id: spaceId, ...body }))
          born.set(id, task.id)
          return task
        },
        // Coluna e conclusão ficam como a tela já decidiu: enquanto pendente, o cartão pode ter mudado de coluna junto
        // com as outras (coluna excluída) ou de data (coluna marcada como concluída), e a resposta é de antes disso.
        // `next` (a próxima de uma tarefa que repete, criada já numa coluna concluída) não é campo da tarefa.
        (d, { next: _, ...task }) => ({ ...d, tasks: d.tasks.map((t) => (t.id === id ? { ...task, status_id: t.status_id, done_at: t.done_at } : t)) }),
      )
      // Recusada: o aviso de erro já apareceu, e o cartão provisório some.
      if (!saved) void mutate((d) => ({ ...d, tasks: without(d.tasks, id) }), async () => null)
      return saved
    }
    /**
     * undefined = recusado. Mudar status_id por aqui manda a tarefa para o fim da nova coluna.
     * `base` é o que a tela tinha antes da mudança: com ela o servidor junta a edição com a de outro aparelho.
     * Repetir: `{ repeat }` (o servidor recusa sem prazo). Dependências: `{ blocked_by }` com `base: { blocked_by }`,
     * como as etiquetas (o servidor recusa círculo, a própria tarefa e mais de 20).
     */
    const updateTask = async (
      id: number, patch: Partial<New<Task>>, base?: Partial<Pick<Task, 'description' | 'tags' | 'subtasks' | 'blocked_by'>>,
    ) => {
      if (id < 0) return undefined
      // Sem prazo não há o que repetir: a repetição sai junto, na tela e no servidor.
      if (patch.due_date === null) patch = { repeat: '', ...patch }
      const saved = await mutate(
        (d) => {
          const task = d.tasks.find((t) => t.id === id)
          if (patch.status_id === undefined || patch.status_id === task?.status_id) return { ...d, tasks: patchById(d.tasks, id, patch) }
          return { ...d, tasks: moveBefore(d.tasks, id, null, { ...patch, done_at: stamp(isDone(d, patch.status_id), task?.done_at) }) }
        },
        () => write<WithNext<Task>>('PATCH', `tasks/${id}`, () => ({ ...patch, base })),
      )
      const joined = (k: keyof NonNullable<typeof base>) => JSON.stringify(saved?.[k]) !== JSON.stringify(patch[k])
      if (saved && base && (Object.keys(base) as (keyof typeof base)[]).some(joined)) void reload()
      return saved
    }
    const moveTask = (id: number, statusId: number, beforeId: number | null) =>
      mutate(
        (d) => {
          const done_at = stamp(isDone(d, statusId), d.tasks.find((t) => t.id === id)?.done_at)
          return { ...d, tasks: moveBefore(d.tasks, id, beforeId, { status_id: statusId, done_at }) }
        },
        () => write<WithNext<Task>>('POST', `tasks/${id}/move`, () => ({ status_id: statusId, before_id: real(beforeId) })),
      )
    /** Devolve as datas das tarefas como estavam; `repeat` = a repetição também, que sai quando o prazo é tirado. */
    const restoreDates = (tasks: Task[], repeat = false) => ({
      label: 'Desfazer',
      run: async () => {
        warnOffline('as datas de antes voltam')
        // Todas de uma vez: sem conexão, a segunda não pode esperar a resposta da primeira para entrar na fila.
        await Promise.all(tasks.map((t) => updateTask(t.id, { start_date: t.start_date, due_date: t.due_date, ...(repeat && { repeat: t.repeat }) })))
        reloadAll()
      },
    })
    return {
      spaceId,
      data,
      /** O espaço foi excluído (em outro aparelho, por exemplo). */
      missing,
      /** O espaço não carregou e não há o que mostrar: a tela oferece `reload`. */
      error,

      blockers,
      /** As tarefas que esta bloqueia, na ordem do espaço. */
      blocking: (task: Task): LocalTask[] => data?.tasks.filter((t) => t.blocked_by.includes(task.id)) ?? [],
      /** Alguma das que a bloqueiam ainda não está em coluna concluída. */
      isBlocked: (task: Task) => blockers(task).some((b) => !doneColumns.has(b.status_id)),

      /** Cria no fim da coluna; o cartão aparece na hora, com `pending` (veja LocalTask). undefined = o servidor recusou. */
      createTask: (body: NewTask) => create(body),
      /** Cópia logo abaixo da original: mesmo conteúdo, "(cópia)" no título e subtarefas desmarcadas. undefined = recusado. */
      duplicateTask: async (task: Task) => {
        if (task.id < 0) return undefined
        const column = data?.tasks.filter((t) => t.status_id === task.status_id) ?? []
        const next = column[column.findIndex((t) => t.id === task.id) + 1]
        const copy = await create(
          {
            status_id: task.status_id, title: `${task.title.slice(0, 492)} (cópia)`, description: task.description,
            priority: task.priority, start_date: task.start_date, due_date: task.due_date, tags: task.tags,
            subtasks: task.subtasks.map((s) => ({ ...s, done: false })),
          },
          task.id,
        )
        // O servidor cria no fim da coluna: agora que a cópia tem id, ela vai para baixo da original (na tela já está lá).
        // ponytail: são duas gravações; se a aba fechar entre elas, a cópia fica no fim da coluna. Se incomodar, o POST
        // de tarefas passa a aceitar before_id.
        if (copy && next) {
          void mutate(null, () => write('POST', `tasks/${copy.id}/move`, () => ({ status_id: copy.status_id, before_id: real(next.id) })))
        }
        return copy
      },
      /** Leva a tarefa para outro espaço (lá, a primeira coluna não concluída) e a tira desta tela. undefined = recusado. */
      moveTaskToSpace: (id: number, toSpaceId: number) =>
        id < 0
          ? unborn
          : mutate((d) => ({ ...d, tasks: without(d.tasks, id) }), () => write<Task>('POST', `tasks/${id}/move-space`, () => ({ space_id: toSpaceId }))),
      updateTask,
      /**
       * Muda as datas com o aviso "<text> · Desfazer". Se com o prazo novo alguém que depende dela começaria antes de ela
       * terminar, o aviso oferece também "Empurrar N junto": nada anda sem esse toque. Sem `text`, só avisa nesse caso.
       */
      changeDates: (id: number, patch: Partial<Dates>, text?: string) => {
        const task = byId.get(id)
        if (id < 0 || !task || !data) return unborn
        const later = patch.due_date === undefined ? [] : pushed(data.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)), data.statuses, id)
        const saved = updateTask(id, patch)
        if (!text && !later.length) return saved
        const many = later.length === 1 ? '1 tarefa empurrada' : `${later.length} tarefas empurradas`
        toast(text ?? 'Prazo alterado', 'info', {
          action: [
            restoreDates([task], patch.due_date === null),
            ...(later.length ? [{
              label: `Empurrar ${later.length} junto`,
              run: () => {
                for (const { id, ...dates } of later) void updateTask(id, dates)
                toast(many, 'info', { action: restoreDates([task, ...later.flatMap((t) => byId.get(t.id) ?? [])]) })
              },
            }] : []),
          ],
        })
        return saved
      },
      /**
       * Põe a tarefa na coluna, antes de `beforeId` (null = no fim). Se ela trocou de coluna, "Movida para X · Desfazer"
       * a devolve à coluna e ao lugar de antes (e desfaz o que concluir uma que repete fez).
       */
      moveTask: (id: number, statusId: number, beforeId: number | null) => {
        if (id < 0) return unborn
        const task = byId.get(id)
        const to = data?.statuses.find((s) => s.id === statusId)
        const column = data?.tasks.filter((t) => t.status_id === task?.status_id) ?? []
        const next = column[column.findIndex((t) => t.id === id) + 1]
        const saved = moveTask(id, statusId, beforeId)
        if (!task || !to || to.id === task.status_id) return saved
        toast(to.done && !doneColumns.has(task.status_id) ? 'Concluída' : `Movida para ${to.name}`, 'info', {
          action: {
            label: 'Desfazer',
            run: async () => {
              warnOffline('a tarefa volta para a coluna dela')
              const moved = await saved
              if (!moved || !(await moveTask(id, task.status_id, next?.id ?? null))) return
              await giveBackRepeat(task, moved).catch(refused)
              reloadAll()
            },
          },
        })
        return saved
      },
      /** Põe a coluna na ordem pedida (`ids` de cima para baixo), com "<text> · Desfazer". */
      orderColumn: (statusId: number, ids: number[], text: string) => {
        const before = data?.tasks.filter((t) => t.status_id === statusId).map((t) => t.id) ?? []
        const set = (order: number[]) =>
          mutate(
            (d) => ({ ...d, tasks: arrange(d.tasks, statusId, order) }),
            () => write('POST', `statuses/${statusId}/order`, () => ({ ids: order.map(real).filter((id) => id !== null) })),
          )
        toast(text, 'info', { action: { label: 'Desfazer', run: () => void set(before).then(reloadAll) } })
        return set(ids)
      },
      /**
       * As exclusões daqui não pedem confirmação: o item some na hora, vai para a lixeira e o aviso "… · Desfazer" o traz
       * de volta. undefined = recusado.
       */
      removeTask: (id: number) =>
        id < 0
          ? unborn
          : undoable('Tarefa excluída', mutate((d) => ({ ...d, tasks: without(d.tasks, id) }), () => write<Trashed>('DELETE', `tasks/${id}`))),

      createStatus: (body: Pick<Status, 'name' | 'color'>) =>
        mutate(null, () => write<Status>('POST', 'statuses', () => ({ space_id: spaceId, ...body })), (d, r) => ({ ...d, statuses: [...d.statuses, r] })),
      updateStatus: (id: number, patch: Partial<Pick<Status, 'name' | 'color' | 'done'>>) =>
        mutate(
          (d) => ({
            ...d,
            statuses: patchById(d.statuses, id, patch),
            // Marcar ou desmarcar "concluída" muda o done_at de todas as tarefas da coluna, e a resposta só traz a coluna.
            tasks: patch.done === undefined ? d.tasks : d.tasks.map((t) => (t.status_id === id ? { ...t, done_at: stamp(patch.done, t.done_at) } : t)),
          }),
          () => write('PATCH', `statuses/${id}`, () => patch),
        ),
      moveStatus: (id: number, beforeId: number | null) =>
        mutate(
          (d) => ({ ...d, statuses: moveBefore(d.statuses, id, beforeId) }),
          () => write('POST', `statuses/${id}/move`, () => ({ before_id: beforeId })),
        ),
      /**
       * `moveTo` é obrigatório se a coluna tiver tarefas: elas vão para o fim dessa outra coluna. Só a coluna vazia tem
       * "Desfazer": restaurar traz a coluna de volta vazia, e as tarefas ficariam onde foram parar, com a data de
       * conclusão da coluna nova. Com tarefas (a tela já perguntou antes), o aviso não promete o que não desfaz.
       * ponytail: para desfazer também isso, remove() em server/api.ts teria de guardar na lixeira a coluna de destino e
       * id, posição e done_at de cada tarefa movida, e restore() devolvê-las. Fazer se a falta for sentida.
       */
      removeStatus: (id: number, moveTo: number | null) => {
        const deleted = mutate(
          (d) => {
            const done = moveTo ? isDone(d, moveTo) : undefined
            const moved = d.tasks.filter((t) => t.status_id === id).map((t) => ({ ...t, status_id: moveTo ?? t.status_id, done_at: stamp(done, t.done_at) }))
            return { ...d, statuses: without(d.statuses, id), tasks: [...d.tasks.filter((t) => t.status_id !== id), ...moved] }
          },
          () => write<Trashed>('DELETE', `statuses/${id}${moveTo ? `?move_to=${moveTo}` : ''}`),
        )
        if (!moveTo) return undoable('Coluna excluída', deleted)
        toast('Coluna excluída')
        return deleted
      },

      createDoc: (body: { title: string; content?: string }) =>
        mutate(
          null,
          async () => {
            const doc = await write<DocMeta>('POST', 'docs', () => ({ space_id: spaceId, ...body }))
            revs.current.set(doc.id, doc.rev)
            return doc
          },
          setDocMeta,
        ),
      /**
       * Carrega o conteúdo; a partir daqui esta tela passa a editar essa versão. null = não existe mais.
       * Sem conexão, abre o doc como ficou guardado neste aparelho (com o que foi editado aqui e ainda está na fila).
       * Doc nunca aberto neste aparelho, sem conexão: a promessa fica esperando a conexão, e é por getNet().offline
       * (useNet) que a tela sabe disso: com cópia guardada, a resposta já teria vindo.
       */
      loadDoc: async (id: number): Promise<Doc | null> => {
        try {
          const doc = await readOrLast<Doc>(`docs/${id}`)
          revs.current.set(id, doc.rev)
          return doc
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 404)) toast((err as Error).message, 'error')
          return null
        }
      },
      /** Versão que esta tela conhece; se `data.docs` mostrar outra maior, o doc mudou em outro aparelho. */
      knownRev: (id: number) => revs.current.get(id),
      /** Em conflito nada é gravado e volta a versão do servidor. Para impor a sua: keepMine(conflict) e salve de novo. */
      saveDoc: async (id: number, patch: { title?: string; content?: string }): Promise<SaveDocResult> => {
        // A cópia guardada no aparelho acompanha a tela desde já: fechado sem conexão, o doc reabre com este texto (a
        // gravação dele está na fila), e não com o de antes.
        // ponytail: a lista de docs só troca o título quando o servidor responde; reaberta sem conexão, ela mostra o
        // título antigo até a fila sair. Se incomodar, trocar o título na lista aqui também.
        // Com a versão de que este texto partiu: a cópia para usar sem conexão pode ter guardado uma mais nova, de outro
        // aparelho, e com ela a próxima gravação passaria por cima sem aviso.
        const rev = revs.current.get(id)
        patchRead(`docs/${id}`, { ...patch, ...(rev !== undefined && { rev }) })
        try {
          const doc = await write<DocMeta>('PATCH', `docs/${id}`, () => ({ ...patch, rev: revs.current.get(id) }))
          revs.current.set(id, doc.rev)
          patchRead(`docs/${id}`, doc)
          await mutate((d) => setDocMeta(d, doc), async () => null)
          return { ok: true }
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) return { ok: false, conflict: err.data as Doc }
          refused(err)
          return { ok: false, conflict: null }
        }
      },
      /** A tela passa a partir da versão `conflict` (a do servidor: conflito resolvido, ou versão restaurada do histórico). */
      keepMine: (conflict: DocMeta) => {
        revs.current.set(conflict.id, conflict.rev)
        patchRead(`docs/${conflict.id}`, conflict)
      },
      /** Fixado, o doc fica no topo da lista. */
      pinDoc: (id: number, pinned: boolean) => {
        const set = (d: SpaceData) => ({ ...d, docs: patchById(d.docs, id, { pinned }) })
        // De novo na resposta: a de um texto salvo pouco antes ainda dizia o contrário.
        return mutate(set, () => write('POST', `docs/${id}/pin`, () => ({ pinned })), set)
      },
      /** Leva o doc para outro espaço, com o histórico e os anexos, e o tira desta tela. undefined = recusado. */
      moveDocToSpace: (id: number, toSpaceId: number) =>
        mutate(
          (d) => ({ ...d, docs: without(d.docs, id) }),
          () => write<DocMeta>('POST', `docs/${id}/move-space`, () => ({ space_id: toSpaceId })),
          // De novo: a resposta de um texto salvo pouco antes teria posto o doc de volta na lista.
          (d) => {
            patchRead(`docs/${id}`, { space_id: toSpaceId })
            return { ...d, docs: without(d.docs, id) }
          },
        ),
      removeDoc: (id: number) => {
        void dropRecent({ kind: 'doc', id })
        return undoable('Doc excluído', mutate((d) => ({ ...d, docs: without(d.docs, id) }), () => write<Trashed>('DELETE', `docs/${id}`)))
      },

      createBookmark: (body: New<Bookmark>) =>
        mutate(null, () => write<Bookmark>('POST', 'bookmarks', () => ({ space_id: spaceId, ...body })), (d, r) => ({ ...d, bookmarks: [r, ...d.bookmarks] })),
      updateBookmark: (id: number, patch: Partial<New<Bookmark>>) =>
        mutate((d) => ({ ...d, bookmarks: patchById(d.bookmarks, id, patch) }), () => write('PATCH', `bookmarks/${id}`, () => patch)),
      removeBookmark: (id: number) =>
        undoable('Bookmark excluído', mutate((d) => ({ ...d, bookmarks: without(d.bookmarks, id) }), () => write<Trashed>('DELETE', `bookmarks/${id}`))),
      reload,
    }
  }, [spaceId, data, missing, error, reload, plainMutate])
}

/** O que as telas recebem: o espaço já carregado. */
export type SpaceStore = Omit<ReturnType<typeof useSpaceStore>, 'data'> & { data: Data }

/** O que o Quadro e o Gantt recebem do SpaceView (src/App.tsx). */
export type TaskViewProps = {
  store: SpaceStore
  /** As tarefas que passam no filtro, na ordem de store.data.tasks. Colunas e linhas saem DAQUI, não de store.data.tasks. */
  tasks: LocalTask[]
  /** Há filtro ligado: `tasks` pode ser menor que store.data.tasks. */
  filtering: boolean
  /** Liga o filtro de uma etiqueta (desliga, se já estava ligado). Identidade estável: serve em componente memorizado. */
  onTag: (tag: string) => void
  /** O que uma tarefa criada aqui herda do filtro (a etiqueta e a prioridade, se há só uma de cada). */
  defaults: Partial<Pick<Task, 'tags' | 'priority'>>
  /** Esta tarefa ficaria escondida pelo filtro. */
  hides: (task: Task) => boolean
}
