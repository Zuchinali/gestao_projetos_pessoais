import { keepRead, lastRead } from './api.ts'

/** Tarefa ou doc aberto há pouco. */
export type Recent = { kind: 'task' | 'doc'; id: number; space_id: number; space: string; title: string }

// Mora junto das leituras guardadas (api.ts) e não no localStorage: "Sair" e a sessão vencida apagam as duas coisas.
const PATH = 'recentes'
const MOST = 8

/** Os abertos por último neste aparelho, do mais novo ao mais antigo. */
export async function recents(): Promise<Recent[]> {
  try {
    return JSON.parse((await lastRead(PATH)) ?? '[]') as Recent[]
  } catch {
    return []
  }
}
const others = async (r: Pick<Recent, 'kind' | 'id'>) => (await recents()).filter((x) => x.kind !== r.kind || x.id !== r.id)
export const addRecent = async (r: Recent) => keepRead(PATH, JSON.stringify([r, ...(await others(r))].slice(0, MOST)))
/** O item não existe mais, ou saiu do espaço em que estava. */
export const dropRecent = async (r: Pick<Recent, 'kind' | 'id'>) => keepRead(PATH, JSON.stringify(await others(r)))
