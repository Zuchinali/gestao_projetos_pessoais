export type Space = {
  id: number; name: string; color: string; icon: string; position: number
  /** Fora da barra lateral e da tela Hoje; continua inteiro, e a busca o acha. */
  archived: boolean
}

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
  /** Só com prazo. Ao concluir, o servidor cria a próxima e esta volta a ''. */
  repeat: Repeat
  /** Ids das tarefas do mesmo espaço que bloqueiam esta. Só vêm as que existem: as que estão na lixeira voltam ao restaurar. */
  blocked_by: number[]
  /** Quantos anexos a tarefa tem (sem os removidos). Só o servidor calcula. */
  files: number
}

/** Anexo de uma tarefa ou de um doc. Os bytes ficam em GET /api/files/<id>. */
export type FileInfo = {
  id: number
  owner_kind: 'task' | 'doc'
  owner_id: number
  name: string
  /** O que o servidor reconheceu pelo conteúdo: image/png, image/jpeg, image/gif ou image/webp (abrem na tela); todo o resto é application/octet-stream (só baixa). */
  type: string
  /** Em bytes. */
  size: number
  created_at: string
}

/** De quanto em quanto tempo a tarefa repete; '' = não repete. O formato ('week', 'month:3', 'week:2@done') está em repeat.ts. */
export type Repeat = string

/**
 * Resposta de uma gravação que concluiu tarefas. `next`: as próximas das que repetem, que o servidor acabou de criar.
 * `freed`: os títulos das que só esperavam por ela e agora podem começar.
 */
export type WithNext<T> = T & { next?: Task[]; freed?: string[] }

/** Tarefa na tela "Hoje": com o nome do espaço, a coluna e a primeira coluna concluída do espaço (null se não há). */
export type AgendaItem = Task & {
  space: string; status: { name: string; color: string }; done_status_id: number | null
  /** Espera por outra tarefa ainda não concluída. */
  blocked: boolean
}
/** Tarefas de todos os espaços não arquivados: `overdue`, `today` e `week` (amanhã até hoje + 7) são as não concluídas, por
 * prazo, prioridade e título; `starts` são as que começam hoje e não vencem hoje (também em `week`, se vencem até lá);
 * `ongoing` são as que já começaram e não estão em nenhuma das outras; `done` são as concluídas nos últimos 7 dias, da
 * mais recente à mais antiga, até 50. `idle` são os espaços com tarefa aberta (`open`, quantas) e nenhuma com data. */
export type Agenda = {
  overdue: AgendaItem[]; today: AgendaItem[]; starts: AgendaItem[]; ongoing: AgendaItem[]; week: AgendaItem[]; done: AgendaItem[]
  idle: { id: number; name: string; color: string; open: number }[]
}

export type DocMeta = { id: number; space_id: number; title: string; updated_at: string; rev: number; /** No topo da lista. */ pinned: boolean }
export type Doc = DocMeta & { content: string }

export type Bookmark = {
  id: number
  space_id: number
  url: string
  title: string
  description: string
  created_at: string
}

/** Versão guardada de um doc. `saved_at`: até quando o doc esteve assim (foi guardada ao ser substituída). */
export type DocVersion = { id: number; title: string; saved_at: string; /** Tamanho do texto, em caracteres. */ size: number }
export type DocVersionContent = DocVersion & { content: string }

export type TrashKind = 'space' | 'status' | 'task' | 'doc' | 'bookmark'
export type TrashItem = {
  id: number
  kind: TrashKind
  /** O espaço a que o item pertencia (para espaço, o dele mesmo). */
  space_id: number
  /** Nome desse espaço, ou null se ele não existe mais: sempre null quando o item é o próprio espaço. */
  space: string | null
  title: string
  deleted_at: string
  /** Só para espaço: quanto havia dentro. */
  counts?: { statuses: number; tasks: number; docs: number; bookmarks: number }
}
/** O que voltou da lixeira. O id só muda se o de antes já estava ocupado. */
export type Restored = { kind: TrashKind; space_id: number; id: number }

export type SearchHit = {
  kind: 'task' | 'doc' | 'bookmark'
  id: number
  space_id: number
  /** Nome do espaço. */
  space: string
  title: string
  /** Trecho do texto em volta do que foi achado, sem Markdown; pode ser vazio. */
  snippet: string
}

/** Uma ideia guardada sem espaço. O id é negativo enquanto ela não chegou ao servidor. */
export type InboxItem = { id: number; text: string; created_at: string }
/** Uma cópia do banco. `at`: o dia (diária) ou o instante (as outras). 'before' = feita antes de voltar a um backup; 'sent' = enviada pela tela. */
export type BackupFile = { file: string; kind: 'daily' | 'before' | 'sent'; at: string; size: number }
/** `saved`: de quando é a cópia mais nova que saiu do servidor (baixada); null = nenhuma. */
export type Backups = { files: BackupFile[]; saved: string | null }

/** Tudo de um espaço, já ordenado para exibição. */
export type SpaceData = { statuses: Status[]; tasks: Task[]; docs: DocMeta[]; bookmarks: Bookmark[] }

export const PALETTE = [
  '#64748b', '#2f6fde', '#0f7f8c', '#2c7d4f', '#a35f00', '#c2410c', '#c62f5b', '#8a3fc4',
] as const
