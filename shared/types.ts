export type Space = { id: number; name: string; color: string; icon: string; position: number }

export type Status = {
  id: number
  space_id: number
  name: string
  color: string
  /** Tarefas em colunas concluídas não contam como atrasadas. */
  done: boolean
  position: number
}

export type Subtask = { id: string; title: string; done: boolean }

/** 0 nenhuma · 1 baixa · 2 normal · 3 alta · 4 urgente */
export type Priority = 0 | 1 | 2 | 3 | 4

export type Task = {
  id: number
  space_id: number
  status_id: number
  title: string
  description: string
  priority: Priority
  /** AAAA-MM-DD ou null. Se as duas existirem, start_date <= due_date. */
  start_date: string | null
  due_date: string | null
  tags: string[]
  subtasks: Subtask[]
  position: number
  created_at: string
  /** Quando entrou numa coluna concluída (ISO); null fora delas. Só o servidor grava. */
  done_at: string | null
}

export type DocMeta = { id: number; space_id: number; title: string; updated_at: string; rev: number }
export type Doc = DocMeta & { content: string }

export type Bookmark = {
  id: number
  space_id: number
  url: string
  title: string
  description: string
  created_at: string
}

/** Tudo de um espaço, já ordenado para exibição. */
export type SpaceData = { statuses: Status[]; tasks: Task[]; docs: DocMeta[]; bookmarks: Bookmark[] }

export const PALETTE = [
  '#64748b', '#2f6fde', '#0f7f8c', '#2c7d4f', '#a35f00', '#c2410c', '#c62f5b', '#8a3fc4',
] as const
