/** Sem acentos nem maiúsculas. Servidor (busca) e tela (filtros) comparam texto do mesmo jeito. */
export const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
