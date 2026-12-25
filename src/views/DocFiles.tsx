import { File as FileIcon, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { FileInfo } from '../../shared/types.ts'
import { useNet } from '../api.ts'
import { fileUrl, formatSize, isImage, listFiles, removeFile } from '../files.ts'
import { onReload } from '../store.ts'
import { confirmDialog, Dialog, IconButton, showImage } from '../ui.tsx'

/** O texto usa este anexo. O (?!\d) separa o 1 do 12. */
const uses = (content: string, id: number) => new RegExp(`${fileUrl(id)}(?!\\d)`).test(content)

/** Tudo o que foi enviado para o doc. O que saiu do texto continua guardado, e só aqui aparece. */
export function DocFiles({ docId, content, onClose }: { docId: number; content: string; onClose: () => void }) {
  /** undefined = carregando; null = não deu. */
  const [files, setFiles] = useState<FileInfo[] | null>()
  const offline = useNet((n) => n.offline)
  const load = useCallback(() => {
    listFiles('doc', docId).then(setFiles, () => setFiles((f) => f ?? null))
  }, [docId])
  useEffect(() => {
    load()
    // "Desfazer" devolve o anexo depois, com esta janela aberta ou não: a lista acompanha.
    return onReload(load)
  }, [load])

  async function remove(info: FileInfo) {
    const used = uses(content, info.id)
    // Fora do texto também pergunta: a cópia de um doc (Duplicar) usa os anexos do original, e daqui não dá para saber.
    const ok = await confirmDialog({
      title: `Remover "${info.name}"?`,
      message: used
        ? 'O texto ainda usa este anexo: no lugar dele vai aparecer uma imagem ou um link quebrado. Versões antigas e cópias deste doc também podem usá-lo.'
        : 'Ele não está no texto atual, mas versões antigas e cópias deste doc podem usá-lo.',
      action: 'Remover anexo',
    })
    if (!ok) return
    setFiles((list) => list?.filter((f) => f.id !== info.id))
    if (!(await removeFile(info))) load()
  }

  return (
    <Dialog title="Anexos do doc" onClose={onClose}>
      {files === undefined ? (
        <p className="muted" role="status">{offline ? 'Sem conexão: a lista aparece quando ela voltar.' : 'Carregando…'}</p>
      ) : files === null ? (
        <p role="alert">Não deu para carregar os anexos.</p>
      ) : !files.length ? (
        <p className="muted">Nenhum anexo. Cole ou arraste uma imagem ou um arquivo no texto do doc.</p>
      ) : (
        <ul className="doc-files">
          {files.map((f) => (
            <li key={f.id}>
              {isImage(f) ? (
                <button type="button" className="doc-file-view" aria-label={`Ampliar ${f.name}`} onClick={() => showImage(fileUrl(f.id), f.name)}>
                  <img src={fileUrl(f.id)} alt="" loading="lazy" />
                </button>
              ) : (
                <span className="doc-file-view" aria-hidden><FileIcon size={18} /></span>
              )}
              <div className="doc-file-main">
                <a className="file-name" href={fileUrl(f.id)} download={f.name}>{f.name}</a>
                <span className="muted num">{formatSize(f.size)}{!uses(content, f.id) && ' · fora do texto'}</span>
              </div>
              <IconButton label={`Remover ${f.name}`} onClick={() => void remove(f)}><X size={16} /></IconButton>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  )
}
