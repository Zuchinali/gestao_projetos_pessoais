/**
 * Tira o item da lista e o põe antes de `beforeId` (ou no fim). É a mesma regra da rota `move` do servidor:
 * test/order.test.ts confere que as duas chegam à mesma ordem.
 */
export function moveBefore<T extends { id: number }>(list: T[], id: number, beforeId: number | null, patch?: Partial<NoInfer<T>>): T[] {
  const item = list.find((x) => x.id === id)
  if (!item || id === beforeId) return list
  const rest = list.filter((x) => x.id !== id)
  const at = beforeId === null ? -1 : rest.findIndex((x) => x.id === beforeId)
  rest.splice(at < 0 ? rest.length : at, 0, { ...item, ...patch })
  return rest
}

/**
 * O "Desfazer" de itens excluídos de uma lista que não tem ordem própria (subtarefas, etiquetas): devolve cada um ao
 * lugar. O índice da hora da exclusão não serve: com duas exclusões, a lista em que ele valia já é outra. `order` é a
 * ordem de referência da lista, comum a todas as exclusões: `seen` acrescenta a ela as chaves que ainda não conhecia.
 */
export const seen = <K>(order: K[], keys: K[]): K[] => [...new Set([...order, ...keys])]

/** Põe `item` antes do primeiro de `list` que vem depois dele em `order`, ou que não está nela (criado depois); senão, no fim. */
export function putBack<T, K>(list: T[], item: T, order: K[], key: (x: T) => K): T[] {
  const mine = order.indexOf(key(item))
  const at = list.findIndex((x) => !order.includes(key(x)) || order.indexOf(key(x)) > mine)
  return list.toSpliced(at < 0 ? list.length : at, 0, item)
}
