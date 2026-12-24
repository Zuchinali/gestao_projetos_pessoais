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
