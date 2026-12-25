import { useSyncExternalStore } from 'react'
import type { Doc, Restored, Space, SpaceData } from '../shared/types.ts'
import { today } from './dates.ts'

export class ApiError extends Error {
  status: number
  data: unknown
  /** A gravação da fila que foi recusada: o aviso pode dizer de que item era e devolver o texto que ela levava. */
  saved?: Saved
  /** A recusa chegou bem depois de a gravação ser feita (sem conexão, sessão vencida): a pessoa já está em outra coisa. */
  late?: boolean
  constructor(status: number, message: string, data: unknown) {
    super(message)
    this.status = status
    this.data = data
  }
}

/**
 * Situação da conexão, para a interface mostrar "Salvando…", "Sem conexão" e a tela de senha.
 * `full`: o aparelho não conseguiu guardar uma gravação que ainda está na fila; ela se perde se a aba fechar agora.
 */
export type NetState = { pending: number; offline: boolean; locked: boolean; full: boolean }
let net: NetState = { pending: 0, offline: false, locked: false, full: false }
const listeners = new Set<() => void>()
function setNet(patch: Partial<NetState>) {
  net = { ...net, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const getNet = () => net
/**
 * Um pedaço do estado da rede: quem ouve só `offline` não redesenha a cada gravação que entra na fila e sai dela.
 * `pick` devolve um valor simples (booleano, número); um objeto novo a cada leitura redesenharia sempre.
 */
export const useNet = <T>(pick: (n: NetState) => T) => useSyncExternalStore(subscribe, () => pick(net))
export const pendingWrites = () => net.pending

/** Resolve quando a condição valer. */
function until(cond: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (cond()) return resolve()
    const off = subscribe(() => {
      if (cond()) {
        off()
        resolve()
      }
    })
  })
}
export const writesIdle = () => until(() => net.pending === 0)

async function once(method: string, path: string, body?: unknown, key?: string): Promise<unknown> {
  // Um Blob (anexo) vai como está, em bytes; todo o resto vai em JSON.
  const file = body instanceof Blob ? body : undefined
  const payload = file || body === undefined ? undefined : JSON.stringify(body)
  const type = file ? 'application/octet-stream' : payload !== undefined && 'application/json'
  const res = await fetch(`/api/${path}`, {
    method,
    // X-Today: o "hoje" deste aparelho, lido a cada envio (a gravação retomada da fila leva o dia em que sai, não o
    // em que foi feita). O servidor conta com ele para a agenda e para a próxima data de uma tarefa que repete.
    // X-Made: o dia em que foi feita, que a chave traz no começo (newKey). Vale para a repetição contada da conclusão.
    headers: {
      'X-Today': today(), ...(type && { 'Content-Type': type }),
      ...(key && { 'Idempotency-Key': key, 'X-Made': new Date(parseInt(key)).toLocaleDateString('sv') }),
    },
    body: file ?? payload,
    // Deixa a gravação terminar mesmo se a aba fechar (o navegador limita a 64 KB).
    keepalive: payload !== undefined && payload.length < 20_000,
    // Rede que aceita o pedido e nunca responde: desiste, e send() tenta de novo. Texto grande ganha mais prazo, e
    // arquivo também (10 MB: até 9 minutos).
    // ponytail: o prazo cobre o pedido inteiro, e a leitura não ganha prazo pelo tamanho; se baixar um espaço ou
    // um doc grande em rede lenta passar de 30 s, trocar por prazo até o primeiro byte.
    signal: AbortSignal.timeout(30_000 + Math.round(file ? file.size / 20 : (payload?.length ?? 0) / 5)),
  })
  const data = await res.json().catch((err) => {
    if (res.ok) throw err // resposta cortada no caminho: conta como queda de rede, e send() tenta de novo
    return null
  })
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'O servidor não respondeu como esperado.', data?.data)
  return data
}

// Respostas de servidor reiniciando ou sobrecarregado, e do proxy que fica na frente dele (520 a 524).
const TRANSIENT = [408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524]

/** Espera `ms`, ou menos, se o navegador avisar que a conexão voltou. */
const pause = (ms: number) =>
  Promise.race([new Promise((r) => setTimeout(r, ms)), new Promise((r) => addEventListener('online', r, { once: true }))])

/**
 * Insiste enquanto o problema for passageiro: sem rede, prazo estourado ou servidor reiniciando (tenta de novo) e
 * sessão vencida (espera a senha). Assim nada do que foi digitado se perde. Só erros de verdade chegam a quem chamou.
 * `insist: false` (anexo): a falha passageira também chega a quem chamou, na hora; só a senha é esperada.
 */
async function send<T>(method: string, path: string, body?: unknown, key?: string, insist = true): Promise<T> {
  for (let wait = 1000; ; wait = Math.min(wait * 2, 15_000)) {
    // Com a tela de senha na frente nenhuma leitura sai: ela esperaria a senha de qualquer jeito e, numa saída pedida
    // sem conexão (leaveLater), o cookie ainda vale e traria os dados para trás da tela de senha.
    if (net.locked && method === 'GET') await until(() => !net.locked)
    try {
      const data = await once(method, path, body, key)
      if (net.offline) setNet({ offline: false })
      return data as T
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setNet({ locked: true, offline: false })
        // A sessão acabou: o que este aparelho guardou das leituras não fica para quem abrir o app depois.
        void forgetReads()
        await until(() => !net.locked)
        wait = 500
        continue
      }
      if (err instanceof ApiError && !TRANSIENT.includes(err.status)) {
        if (net.offline) setNet({ offline: false })
        throw err
      }
      if (!insist) throw err
      setNet({ offline: true })
      await pause(wait)
    }
  }
}

export const read = <T>(path: string) => send<T>('GET', path)
/** Um pedido fora da fila e sem insistir (ajustes, backups): precisa de conexão, e a falha chega na hora a quem chamou. */
export const direct = <T>(method: string, path: string, body?: unknown) => send<T>(method, path, body, undefined, false)
/**
 * Envia os bytes de um arquivo (anexo). Fora da fila e sem insistir: anexo precisa de conexão, e a falha de rede chega
 * na hora a quem chamou (um erro que não é ApiError). Sessão vencida abre a tela de senha, e o envio segue depois dela.
 */
export const upload = <T>(path: string, file: Blob) => send<T>('POST', path, file, undefined, false)

/*
  Leituras guardadas. A última resposta boa de cada leitura (o texto JSON, por caminho) fica na memória da aba e, onde o
  navegador tem Cache API (https ou localhost), no aparelho. É com ela que as telas abrem na hora e sem conexão
  (useResource em store.ts; readOrLast para os docs). O que a tela muda antes de o servidor responder é guardado por
  cima (store.ts): fechado sem conexão, o app reabre mostrando as edições que ainda estão na fila, e não o que havia
  antes delas.
  O nome do cache leva o script desta versão do app: resposta guardada por uma versão antiga, talvez com outro formato,
  nunca chega às telas da nova.
  ponytail: o guardado só encolhe ao sair, na sessão vencida e a cada versão nova; espaço ou doc excluído fica lá até
  então. Se pesar, apagar a entrada quando a leitura der 404.
  ponytail: cada mudança regrava a resposta inteira (o espaço todo). Se pesar com milhares de tarefas, juntar as
  regravações do mesmo caminho num intervalo.
  ponytail: o aparelho não sabe quando a sessão vence (o cookie é HttpOnly). Quem abrir o app sem ter saído vê o que
  ficou guardado até o servidor responder 401, e sem conexão ele não responde. Se isso pesar, anotar no aparelho a
  validade da sessão ao entrar e apagar o guardado quando ela passar.
*/
const READS = 'leituras:'
const READS_NOW = READS + (globalThis.document?.querySelector?.('script[type="module"][src]')?.getAttribute('src') ?? '')
const reads = new Map<string, string>()
const hasDisk = 'caches' in globalThis
async function wipeReads(except?: string) {
  for (const name of await caches.keys()) if (name.startsWith(READS) && name !== except) await caches.delete(name)
}
/** O que vai ao aparelho, uma coisa atrás da outra: o texto mais novo de um caminho nunca chega antes do mais velho. */
let disk: Promise<unknown> = hasDisk ? wipeReads(READS_NOW).catch(() => {}) : Promise.resolve()
const reading = () => disk.then(() => caches.open(READS_NOW))

/** O texto (JSON) da última resposta guardada de `path`; undefined se este aparelho nunca a leu, ou se o guardado foi apagado. */
export async function lastRead(path: string): Promise<string | undefined> {
  let text = reads.get(path)
  if (text === undefined && hasDisk) {
    // Armazenamento bloqueado ou ilegível: é como não ter guardado.
    const stored = await reading().then((cache) => cache.match(`/api/${path}`)).then((res) => res?.text()).catch(() => undefined)
    // Enquanto o aparelho lia, a aba pode ter guardado coisa mais nova.
    text = reads.get(path) ?? stored
  }
  if (net.locked) return undefined
  if (text !== undefined) reads.set(path, text)
  return text
}

/**
 * Guarda `text` como a última resposta de `path`. Com a tela de senha na frente nada é guardado; nem com uma gravação
 * que não coube no aparelho (`full`): o app reabriria mostrando uma edição que nunca será enviada.
 */
export function keepRead(path: string, text: string) {
  if (left || net.locked || net.full || reads.get(path) === text) return
  reads.set(path, text)
  // Sem espaço ou com o armazenamento bloqueado, vale a memória.
  if (hasDisk) disk = reading().then((cache) => cache.put(`/api/${path}`, new Response(text))).catch(() => {})
}

/** Junta `patch` ao que está guardado de `path`, se esta aba já o leu: a cópia do aparelho acompanha o que a tela mostra. */
export function patchRead(path: string, patch: object) {
  const text = reads.get(path)
  if (text !== undefined) keepRead(path, JSON.stringify({ ...JSON.parse(text), ...patch }))
}

/** Apaga tudo o que foi guardado das leituras, na memória e no aparelho: ao sair e quando a sessão vence. */
export function forgetReads(): Promise<unknown> {
  reads.clear()
  if (hasDisk) disk = disk.then(() => wipeReads()).catch(() => {})
  return disk
}

/** A sessão foi encerrada e a página está para recarregar: nada mais é guardado. */
let left = false

/** Quantas gravações já entraram na fila: quem lê compara o antes e o depois para saber se a resposta nasceu velha. */
let enqueued = 0

/**
 * Lê `path` (depois de a fila esvaziar) e guarda a resposta. Sem conexão, devolve a última guardada neste aparelho, se
 * houver; sem nenhuma, espera a conexão como read(), e até lá getNet().offline diz por que a resposta não vem.
 */
export async function readOrLast<T>(path: string): Promise<T> {
  const text = await lastRead(path)
  const fresh = writesIdle().then(async () => {
    const before = enqueued
    const data = await read<T>(path)
    // Houve gravação enquanto a leitura viajava: a resposta pode ser de antes dela, e o guardado já acompanha a tela.
    if (enqueued === before) keepRead(path, JSON.stringify(data))
    return data
  })
  if (text === undefined) return fresh
  fresh.catch(() => {}) // se a guardada sair na frente, o erro da leitura não tem mais quem o receba
  return Promise.race([fresh, until(() => net.offline).then(() => JSON.parse(text) as T)])
}

const COPY_GAP = 600_000
let copied = -Infinity
let copying = false
/**
 * Deixa neste aparelho uma cópia de tudo, e não só do que já foi aberto: lê a lista de espaços, cada espaço e os docs
 * cuja versão guardada não é a de agora. No máximo uma vez a cada 10 min, uma leitura de cada vez, e para na falta de
 * conexão. Onde o navegador não tem onde guardar, não faz nada.
 * ponytail: as imagens e os anexos não entram; o aparelho pode não ter espaço para todos.
 */
export async function copyForOffline() {
  if (!hasDisk || copying || Date.now() - copied < COPY_GAP) return
  copying = true
  const copy = async <T>(path: string): Promise<T> => {
    await writesIdle()
    if (net.offline || net.locked || net.full) throw new Error('fica para depois')
    const before = enqueued
    const data = await read<T>(path)
    if (enqueued === before) keepRead(path, JSON.stringify(data))
    return data
  }
  try {
    for (const { id } of await copy<Space[]>('spaces')) {
      for (const doc of (await copy<SpaceData>(`spaces/${id}`)).docs) {
        const text = await lastRead(`docs/${doc.id}`)
        const had = text && (JSON.parse(text) as Doc)
        // Mudar de espaço não muda a versão.
        if (!had || had.rev !== doc.rev || had.space_id !== doc.space_id) await copy(`docs/${doc.id}`)
      }
    }
    copied = Date.now()
  } catch {
    // Sem conexão, sessão vencida ou item excluído no meio: a próxima volta do foco tenta de novo.
  } finally {
    copying = false
  }
}

type Method = 'POST' | 'PATCH' | 'DELETE'
type Body = Record<string, unknown>
export type Saved = { method: Method; path: string; body?: Body }
/** `saved` é o que está guardado no aparelho. `body` só existe em gravação feita nesta aba; a retomada não tem. */
type Queued = { key: string; saved: Saved; body?: () => Body; started?: boolean; run?: Promise<unknown> }

// Cada gravação fica guardada no aparelho até o servidor responder: se a aba for descartada ou o navegador fechar
// sem conexão, ela é enviada na próxima vez que o app abrir. A chave do item é também a que o servidor reconhece.
const PREFIX = 'gravacao:'
let count = 0
const newKey = () => `${Date.now()}-${String(count++).padStart(6, '0')}-${Math.random().toString(36).slice(2)}`
function keep({ key, saved }: Queued) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(saved))
  } catch {
    // Sem espaço (doc enorme) ou armazenamento bloqueado: vale só enquanto a aba estiver aberta.
    if (!net.full) setNet({ full: true })
  }
}
const drop = (key: string) => {
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    // idem
  }
}

const isDocPatch = ({ method, path }: Saved) => method === 'PATCH' && path.startsWith('docs/')

// O começo do caminho da gravação → de que item ela era: sem o título ("em uma tarefa") e com ele ("na tarefa").
const WHERE: Record<string, [string, string]> = {
  spaces: ['em um espaço', 'no espaço'],
  statuses: ['em uma coluna', 'na coluna'],
  tasks: ['em uma tarefa', 'na tarefa'],
  docs: ['em um doc', 'no doc'],
  bookmarks: ['em um bookmark', 'no bookmark'],
  trash: ['na lixeira', 'na lixeira'],
}
/** O aviso de uma gravação recusada fora de hora: diz de que item era (com o título, se ela o levava) e o motivo. */
export function refusedText({ path, body }: Saved, reason: string): string {
  const [any, named] = WHERE[path.split('/')[0]!] ?? ['em um item', 'no item']
  const given = [body?.title, body?.name].find((t) => typeof t === 'string' && t.trim()) as string | undefined
  const title = given?.trim()
  const where = !title || any === named ? any : `${named} "${title.length > 60 ? `${title.slice(0, 60)}…` : title}"`
  return `A alteração ${where} não foi salva. ${reason}`.trim()
}

/** A gravação em envio e as que esperam, na ordem. */
const queue: Queued[] = []
let tail: Promise<unknown> = Promise.resolve()

function enqueue<T>(item: Queued): Promise<T> {
  const { method, path } = item.saved
  const since = Date.now()
  enqueued++
  queue.push(item)
  setNet({ pending: net.pending + 1 })
  const run = tail
    .then(() => {
      item.started = true
      if (item.body) {
        item.saved = { method, path, body: item.body() }
        keep(item)
      }
      return send<T>(method, path, item.saved.body, item.key)
    })
    .then((result) => {
      // As gravações do mesmo doc que esperam na fila partem agora desta versão. Guardadas com a anterior, virariam
      // conflito (e uma cópia "minha versão") se a aba fechasse antes de chegar a vez delas.
      const rev = (result as { rev?: unknown } | null)?.rev
      if (isDocPatch(item.saved) && rev !== undefined) {
        for (const next of queue) {
          if (next === item || next.saved.path !== path || !isDocPatch(next.saved)) continue
          next.saved = { ...next.saved, body: { ...next.saved.body, rev } }
          // O corpo que a tela avalia no envio também parte desta versão: quem respondeu pode ser uma gravação retomada
          // de outra sessão, que a tela desta aba não viu passar (ela abriu o doc pelo texto guardado no aparelho).
          const body = next.body
          if (body) next.body = () => ({ ...body(), rev })
          keep(next)
        }
      }
      return result
    })
    .catch((err) => {
      if (err instanceof ApiError) Object.assign(err, { saved: item.saved, late: Date.now() - since > 5000 })
      throw err
    })
    .finally(() => {
      queue.shift() // uma por vez: a que termina é sempre a primeira
      drop(item.key)
      const pending = net.pending - 1
      setNet({ pending, full: net.full && pending > 0 })
    })
  tail = run.catch(() => {})
  item.run = run
  return run
}

let askedToPersist = false

/**
 * Fila única de gravações: uma por vez e na ordem em que você fez. `body` é avaliado de novo na hora do envio.
 * Salvar um doc que já tem uma gravação esperando a vez entra nela (e devolve a mesma promessa): digitar sem conexão
 * guarda o texto uma vez só, não uma cópia a cada pausa.
 */
export function write<T>(method: Method, path: string, body?: () => Body): Promise<T> {
  const last = queue.at(-1)
  if (body && last?.body && !last.started && method === 'PATCH' && isDocPatch(last.saved) && last.saved.path === path) {
    // Título e texto são gravações separadas: a nova se soma à que espera. A versão de partida continua a da mais
    // antiga; na hora do envio vale a que `body` der.
    last.saved = { method, path, body: { ...last.saved.body, ...body(), rev: last.saved.body?.rev } }
    last.body = () => ({ ...last.saved.body, ...body() })
    // Chave nova: se outra aba já retomou e enviou a cópia antiga, o servidor não pode tomar este texto por repetição
    // (devolveria a resposta guardada sem gravar). Com chave nova, vira o conflito de sempre, à vista.
    drop(last.key)
    last.key = newKey()
    keep(last)
    return last.run as Promise<T>
  }
  if (!askedToPersist) {
    askedToPersist = true
    // Pede ao navegador para não apagar o que está guardado quando o aparelho ficar sem espaço.
    void navigator.storage?.persist?.().catch(() => {})
  }
  const item: Queued = { key: newKey(), saved: { method, path, body: body?.() }, body }
  keep(item)
  return enqueue<T>(item)
}

/** O que o DELETE de espaço, coluna, tarefa, doc e bookmark devolve: a entrada da lixeira onde o item ficou. */
export type Trashed = { trash_id: number }
export const restoreTrash = (trashId: number) => write<Restored>('POST', `trash/${trashId}/restore`, () => ({}))
/**
 * O "Desfazer" de uma exclusão que já está na fila. Espera a exclusão responder, porque é dela que vem o trash_id, e só
 * então manda restaurar: apertado sem conexão, as duas saem em ordem quando ela voltar. undefined = a exclusão foi
 * recusada, e não há o que restaurar.
 * ponytail: enquanto a exclusão não responde, o pedido de desfazer só existe nesta aba. Se ela fechar antes, o item
 * fica na Lixeira (de onde dá para restaurar). Para sobreviver, a fila guardada teria de saber encadear gravações.
 */
export async function undoDelete(deleted: Promise<Trashed | undefined>): Promise<Restored | undefined> {
  const trashed = await deleted
  return trashed && restoreTrash(trashed.trash_id)
}

/** Reenvia o que ficou guardado da última vez. Chame uma vez, antes de qualquer leitura. */
export function resumeWrites(onRefused: (item: Saved, err: unknown) => void) {
  let keys: string[] = []
  try {
    keys = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX)).sort()
  } catch {
    // Armazenamento bloqueado: não há nada guardado.
  }
  for (const k of keys) {
    let saved: Saved | null = null
    try {
      saved = JSON.parse(localStorage.getItem(k)!)
    } catch {
      localStorage.removeItem(k)
    }
    if (!saved) continue // ilegível, ou outra aba enviou e apagou enquanto esta lia
    const item: Queued = { key: k.slice(PREFIX.length), saved }
    enqueue(item).catch((err) => onRefused(item.saved, err))
  }
  // "Sair" pedido sem conexão e ainda não terminado (veja leaveLater): a tela de senha entra antes de qualquer leitura.
  try {
    leaving = localStorage.getItem(LEAVING) !== null
  } catch {
    // Armazenamento bloqueado: não há pedido guardado.
  }
  if (leaving) void leave()
}

export async function login(password: string): Promise<string | null> {
  try {
    await once('POST', 'login', { password })
    // Entrou de novo: um "Sair" pedido sem conexão e ainda não terminado deixa de valer.
    setLeaving(false)
    setNet({ locked: false })
    return null
  } catch (err) {
    return err instanceof ApiError ? err.message : 'Sem conexão com o servidor.'
  }
}

/**
 * "Sair", com conexão: espera a fila esvaziar, pede ao servidor que apague o cookie da sessão (só ele consegue), apaga
 * o que este aparelho guardou das leituras e recarrega. Devolve false, sem ter feito nada, se não há conexão (gravação
 * parada na fila, ou o servidor não respondeu em 8 s): aí quem chamou pergunta e, se a pessoa quiser, chama leaveLater().
 * Vencido o prazo, a tentativa não fica viva por trás da pergunta: se o pedido ainda não saiu, não sai mais ("Cancelar"
 * é continuar com a sessão); se já estava a caminho e o servidor encerrou a sessão, a saída termina ali mesmo, em vez
 * de deixar a tela aberta com a sessão morta. `last`: o que fazer depois de sair e antes de recarregar (até 2 s).
 */
export function logout(last: () => Promise<unknown> = async () => {}): Promise<boolean> {
  let gaveUp = false
  const attempt = async () => {
    await until(() => net.pending === 0 || net.offline)
    if (gaveUp || net.pending > 0 || net.offline) return false
    // 401: a sessão já não valia, e não há o que encerrar.
    if (!(await once('POST', 'logout', {}).then(() => true, (err) => err instanceof ApiError && err.status === 401))) return false
    left = true
    await Promise.race([last().catch(() => {}), new Promise((r) => setTimeout(r, 2000))])
    await forgetReads()
    location.assign('/')
    return true
  }
  return Promise.race([attempt(), new Promise<false>((r) => setTimeout(() => r(!(gaveUp = true)), 8000))])
}

const LEAVING = 'saindo'
let leaving = false
function setLeaving(on: boolean) {
  leaving = on
  try {
    if (on) localStorage.setItem(LEAVING, '1')
    else localStorage.removeItem(LEAVING)
  } catch {
    // Armazenamento bloqueado: o pedido vale enquanto esta aba estiver aberta.
  }
}

/**
 * "Sair" sem conexão, depois de a pessoa confirmar. O cookie da sessão só o servidor apaga, e a fila precisa dele para
 * ser enviada. Então: a tela de senha entra já, o que este aparelho guardou das leituras é apagado e o pedido fica
 * anotado no aparelho. As gravações da fila continuam guardadas e saem quando a conexão voltar; só depois a sessão é
 * encerrada. Se o app for fechado antes, resumeWrites() retoma daqui ao reabrir. Entrar de novo cancela o pedido.
 */
export function leaveLater() {
  setLeaving(true)
  void leave()
}
async function leave() {
  setNet({ locked: true })
  void forgetReads()
  for (let wait = 1000; leaving; wait = Math.min(wait * 2, 15_000)) {
    await writesIdle()
    if (!leaving) return // a pessoa entrou de novo enquanto a fila saía
    try {
      await once('POST', 'logout', {})
      break
    } catch (err) {
      // O servidor respondeu e recusou (a sessão já tinha vencido): não há mais o que encerrar.
      if (err instanceof ApiError && !TRANSIENT.includes(err.status)) break
      await pause(wait)
    }
  }
  setLeaving(false)
}

/** Vários campos gravam ao perder o foco; se a tela mudar com o cursor neles, o navegador não avisa. */
export function leaveField() {
  const el = document.activeElement
  if (el instanceof HTMLElement && el.matches('input, textarea')) el.blur()
}

addEventListener('beforeunload', (e) => {
  leaveField()
  if (net.pending > 0) e.preventDefault()
})
