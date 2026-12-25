import type { FileInfo } from '../shared/types.ts'
import { ApiError, read, upload, write } from './api.ts'
import { reloadAll } from './store.ts'
import { toast } from './ui.tsx'

// Anexos de tarefas e de docs, para as telas usarem. As funções daqui nunca lançam erro: o aviso já aparece, e a tela
// recebe undefined ou false. Depois de enviar, remover ou desfazer, o que está aberto é relido, e a contagem
// `task.files` acompanha: a tela que lista anexos relê a lista quando ela muda.

type Kind = FileInfo['owner_kind']

/** O limite do servidor (server/files.ts), conferido aqui antes de enviar. */
export const MAX_FILE = 10 * 1024 * 1024

/** Onde estão os bytes: serve de `src` de imagem, de `href` de download e no Markdown dos docs. */
export const fileUrl = (id: number) => `/api/files/${id}`

/** Imagem que o navegador mostra (png, jpeg, gif, webp); todo o resto só baixa. */
export const isImage = (info: Pick<FileInfo, 'type'>) => info.type.startsWith('image/')

/** "820 B", "1,5 KB", "340 KB", "2,4 MB": uma casa depois da vírgula só abaixo de 10. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  const [n, unit] = kb < 1024 ? [kb, 'KB'] : [kb / 1024, 'MB']
  return `${n.toLocaleString('pt-BR', { maximumFractionDigits: n < 10 ? 1 : 0 })} ${unit}`
}

/**
 * Os anexos do item, do mais antigo ao mais novo. Lança o erro do servidor, se houver.
 * ponytail: sem conexão a resposta só vem quando ela voltar (read() insiste), e getNet().offline diz por quê. Se a
 * lista fizer falta sem conexão, trocar por readOrLast (api.ts), que guarda a última resposta no aparelho.
 */
export const listFiles = (kind: Kind, id: number) => read<FileInfo[]>(`files?kind=${kind}&id=${id}`)

/**
 * Envia um anexo. Fora da fila de gravações: anexo precisa de conexão. undefined = não foi (o aviso já apareceu).
 * O dono precisa existir no servidor: nada de tarefa pendente (id negativo). O nome guardado é o de `name` na resposta.
 */
export async function uploadFile(kind: Kind, id: number, file: File): Promise<FileInfo | undefined> {
  const fail = (text: string) => void toast(text, 'error')
  if (file.size > MAX_FILE) return fail('O arquivo passa de 10 MB.')
  try {
    const info = await upload<FileInfo>(`files?kind=${kind}&id=${id}&name=${encodeURIComponent(file.name)}`, file)
    reloadAll()
    return info
  } catch (err) {
    // O que não é ApiError é falha de rede (ou prazo estourado): o servidor nem respondeu.
    return fail(err instanceof ApiError ? err.message : 'Anexos precisam de conexão.')
  }
}

/**
 * Remove o anexo e mostra "Anexo removido · Desfazer". Vai pela fila de gravações: sem conexão, sai quando ela voltar.
 * false = o servidor recusou (o aviso já apareceu): a tela devolve a linha. Removido em outro aparelho conta como feito.
 */
export function removeFile(info: FileInfo): Promise<boolean> {
  const warn = (err: unknown) => void toast(err instanceof Error ? err.message : 'Não deu para salvar.', 'error')
  const removed = write('DELETE', `files/${info.id}`).then(
    () => true,
    (err) => (err instanceof ApiError && err.status === 404) || (warn(err), false),
  )
  void removed.then(reloadAll)
  toast('Anexo removido', 'info', {
    action: {
      label: 'Desfazer',
      // Espera a remoção responder: sem conexão, as duas saem em ordem quando ela voltar (se o app fechar antes, o
      // anexo fica removido, como no Desfazer de uma exclusão).
      run: async () => {
        if (await removed) await write('POST', `files/${info.id}/restore`, () => ({})).then(reloadAll, warn)
      },
    },
  })
  return removed
}
