import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Bookmark, Doc, DocMeta, Space, SpaceData, Status, Task } from '../shared/types.ts'
import { ApiError, pendingWrites, read, resumeWrites, write, writesIdle } from './api.ts'
import { moveBefore } from './order.ts'
import { toast } from './ui.tsx'

/** O texto de um doc que não pôde entrar no original vira uma cópia, em vez de se perder. */
export const copyTitle = (title: string) => `${title.trim().slice(0, 280) || 'Sem título'} (minha versão)`

resumeWrites(({ path, body }, err) => {
  const theirs = err instanceof ApiError && err.status === 409 ? (err.data as Doc) : null
  if (path.startsWith('docs/') && theirs && typeof body?.content === 'string' && body.content !== theirs.content) {
    const title = copyTitle(theirs.title)
    write('POST', 'docs', () => ({ space_id: theirs.space_id, title, content: body.content })).then(
      () => toast(`O doc original mudou em outro aparelho. Seu texto ficou em "${title}".`),
      () => toast(`Não deu para guardar o seu texto de "${theirs.title}".`, 'error'),
    )
  } else toast('Uma alteração feita sem conexão não pôde ser salva, porque o item mudou ou foi excluído.', 'error')
})

type New<T, Optional extends keyof T = never> = Omit<T, 'id' | 'space_id' | 'position' | 'created_at' | Optional> &
  Partial<Pick<T, Optional>>

/** Dados do servidor + mudanças otimistas. Se o servidor recusar algo, avisa e recarrega a verdade. */
function useResource<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const epoch = useRef(0)
  const loadedAt = useRef(0)

  const reload = useCallback(async () => {
    for (;;) {
      await writesIdle()
      const before = epoch.current
      let fresh: T
      try {
        fresh = await read<T>(path)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Não deu para carregar.'
        if (err instanceof ApiError && err.status === 404) setMissing(true)
        // Com dados na tela, basta o aviso. Sem eles a tela ficaria vazia: ela mostra o erro e "Tentar de novo".
        else if (loadedAt.current) toast(message, 'error')
        else setError(message)
        return
      }
      // Houve gravação enquanto a leitura viajava: esta resposta já nasceu velha.
      if (pendingWrites() > 0 || epoch.current !== before) continue
      loadedAt.current = Date.now()
      setError(null)
      setData(fresh)
      return
    }
  }, [path])

  useEffect(() => {
    void reload()
    const onFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > 5000) void reload()
    }
    addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [reload])

  const mutate = useCallback(
    async <R>(optimistic: ((d: T) => T) | null, request: () => Promise<R>, commit?: (d: T, r: R) => T): Promise<R | undefined> => {
      epoch.current++
      if (optimistic) setData((d) => d && optimistic(d))
      try {
        const result = await request()
        epoch.current++
        if (commit) setData((d) => d && commit(d, result))
        return result
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Não deu para salvar.', 'error')
        void reload()
        return undefined
      }
    },
    [reload],
  )

  return { data, missing, error, reload, mutate }
}

const patchById = <T extends { id: number }>(list: T[], id: number, patch: Partial<NoInfer<T>>) =>
  list.map((x) => (x.id === id ? { ...x, ...patch } : x))
const without = <T extends { id: number }>(list: T[], id: number) => list.filter((x) => x.id !== id)

export { moveBefore } // o Quadro ainda importa daqui

export function useSpaces() {
  const { data, error, reload, mutate } = useResource<Space[]>('spaces')
  return useMemo(
    () => ({
      spaces: data,
      /** A lista não carregou e não há o que mostrar: a tela oferece `reload`. */
      error,
      reload,
      create: (body: New<Space>) =>
        mutate(null, () => write<Space>('POST', 'spaces', () => body), (d, r) => [...d, r]),
      update: (id: number, patch: Partial<New<Space>>) =>
        mutate((d) => patchById(d, id, patch), () => write('PATCH', `spaces/${id}`, () => patch)),
      move: (id: number, beforeId: number | null) =>
        mutate((d) => moveBefore(d, id, beforeId), () => write('POST', `spaces/${id}/move`, () => ({ before_id: beforeId }))),
      remove: (id: number) => mutate((d) => without(d, id), () => write('DELETE', `spaces/${id}`)),
    }),
    [data, error, reload, mutate],
  )
}

export type SaveDocResult = { ok: true } | { ok: false; conflict: Doc | null }

/** Um espaço aberto. Todas as telas leem `data` e gravam por aqui; as ações nunca lançam erro (o aviso já aparece). */
export function useSpaceStore(spaceId: number) {
  const { data, missing, error, reload, mutate } = useResource<SpaceData>(`spaces/${spaceId}`)
  // Versão de cada doc que ESTA tela conhece. Só muda ao carregar o conteúdo ou ao salvar; nunca pela lista,
  // senão uma edição feita em outro aparelho seria sobrescrita sem aviso.
  const revs = useRef(new Map<number, number>())

  return useMemo(() => {
    const setDocMeta = (d: SpaceData, meta: DocMeta): SpaceData => ({
      ...d,
      docs: [meta, ...without(d.docs, meta.id)],
    })
    return {
      spaceId,
      data,
      /** O espaço foi excluído (em outro aparelho, por exemplo). */
      missing,
      /** O espaço não carregou e não há o que mostrar: a tela oferece `reload`. */
      error,

      /** Cria no fim da coluna. undefined = o servidor recusou. */
      createTask: (body: Pick<Task, 'status_id' | 'title'> & Partial<New<Task>>) =>
        mutate(null, () => write<Task>('POST', 'tasks', () => ({ space_id: spaceId, ...body })), (d, r) => ({ ...d, tasks: [...d.tasks, r] })),
      /**
       * undefined = recusado. Mudar status_id por aqui manda a tarefa para o fim da nova coluna.
       * `base` é o que a tela tinha antes da mudança: com ela o servidor junta a edição com a de outro aparelho.
       */
      updateTask: async (id: number, patch: Partial<New<Task>>, base?: Partial<Pick<Task, 'description' | 'tags' | 'subtasks'>>) => {
        const saved = await mutate(
          (d) => {
            const task = d.tasks.find((t) => t.id === id)
            const changesColumn = patch.status_id !== undefined && patch.status_id !== task?.status_id
            return { ...d, tasks: changesColumn ? moveBefore(d.tasks, id, null, patch) : patchById(d.tasks, id, patch) }
          },
          () => write<Task>('PATCH', `tasks/${id}`, () => ({ ...patch, base })),
        )
        const joined = (k: keyof NonNullable<typeof base>) => JSON.stringify(saved?.[k]) !== JSON.stringify(patch[k])
        if (saved && base && (Object.keys(base) as (keyof typeof base)[]).some(joined)) void reload()
        return saved
      },
      /** Põe a tarefa na coluna, antes de `beforeId` (null = no fim). */
      moveTask: (id: number, statusId: number, beforeId: number | null) =>
        mutate(
          (d) => ({ ...d, tasks: moveBefore(d.tasks, id, beforeId, { status_id: statusId }) }),
          () => write('POST', `tasks/${id}/move`, () => ({ status_id: statusId, before_id: beforeId })),
        ),
      removeTask: (id: number) =>
        mutate((d) => ({ ...d, tasks: without(d.tasks, id) }), () => write('DELETE', `tasks/${id}`)),

      createStatus: (body: Pick<Status, 'name' | 'color'>) =>
        mutate(null, () => write<Status>('POST', 'statuses', () => ({ space_id: spaceId, ...body })), (d, r) => ({ ...d, statuses: [...d.statuses, r] })),
      updateStatus: (id: number, patch: Partial<Pick<Status, 'name' | 'color' | 'done'>>) =>
        mutate((d) => ({ ...d, statuses: patchById(d.statuses, id, patch) }), () => write('PATCH', `statuses/${id}`, () => patch)),
      moveStatus: (id: number, beforeId: number | null) =>
        mutate(
          (d) => ({ ...d, statuses: moveBefore(d.statuses, id, beforeId) }),
          () => write('POST', `statuses/${id}/move`, () => ({ before_id: beforeId })),
        ),
      /** `moveTo` é obrigatório se a coluna tiver tarefas: elas vão para o fim dessa outra coluna. */
      removeStatus: (id: number, moveTo: number | null) =>
        mutate(
          (d) => {
            const moved = d.tasks.filter((t) => t.status_id === id).map((t) => ({ ...t, status_id: moveTo ?? t.status_id }))
            return { ...d, statuses: without(d.statuses, id), tasks: [...d.tasks.filter((t) => t.status_id !== id), ...moved] }
          },
          () => write('DELETE', `statuses/${id}${moveTo ? `?move_to=${moveTo}` : ''}`),
        ),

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
      /** Carrega o conteúdo; a partir daqui esta tela passa a editar essa versão. null = não existe mais. */
      loadDoc: async (id: number): Promise<Doc | null> => {
        await writesIdle()
        try {
          const doc = await read<Doc>(`docs/${id}`)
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
        try {
          const doc = await write<DocMeta>('PATCH', `docs/${id}`, () => ({ ...patch, rev: revs.current.get(id) }))
          revs.current.set(id, doc.rev)
          await mutate((d) => setDocMeta(d, doc), async () => null)
          return { ok: true }
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) return { ok: false, conflict: err.data as Doc }
          toast((err as Error).message, 'error')
          return { ok: false, conflict: null }
        }
      },
      keepMine: (conflict: DocMeta) => void revs.current.set(conflict.id, conflict.rev),
      removeDoc: (id: number) => mutate((d) => ({ ...d, docs: without(d.docs, id) }), () => write('DELETE', `docs/${id}`)),

      createBookmark: (body: New<Bookmark>) =>
        mutate(null, () => write<Bookmark>('POST', 'bookmarks', () => ({ space_id: spaceId, ...body })), (d, r) => ({ ...d, bookmarks: [r, ...d.bookmarks] })),
      updateBookmark: (id: number, patch: Partial<New<Bookmark>>) =>
        mutate((d) => ({ ...d, bookmarks: patchById(d.bookmarks, id, patch) }), () => write('PATCH', `bookmarks/${id}`, () => patch)),
      removeBookmark: (id: number) =>
        mutate((d) => ({ ...d, bookmarks: without(d.bookmarks, id) }), () => write('DELETE', `bookmarks/${id}`)),
      reload,
    }
  }, [spaceId, data, missing, error, reload, mutate])
}

/** O que as telas recebem: o espaço já carregado. */
export type SpaceStore = Omit<ReturnType<typeof useSpaceStore>, 'data'> & { data: SpaceData }
