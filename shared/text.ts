/** Sem acentos nem maiúsculas. Servidor (busca) e tela (filtros) comparam texto do mesmo jeito. */
export const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** "3 atrasadas e 2 para hoje". Só uma das partes quando a outra é zero; '' quando não há nada. */
export function reminderText(overdue: number, due: number): string {
  return [overdue && `${overdue} ${overdue === 1 ? 'atrasada' : 'atrasadas'}`, due && `${due} para hoje`].filter(Boolean).join(' e ')
}
