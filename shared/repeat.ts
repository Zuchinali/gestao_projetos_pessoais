import type { Repeat } from './types.ts'

// Um "dia" é o número de dias desde 1970-01-01 em UTC: somar e comparar dias nunca esbarra em horário de verão.
const DAY_MS = 86_400_000
export const toDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS
export const fromDay = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)
export const addDays = (date: string, n: number) => fromDay(toDay(date) + n)

const pad = (n: number, size = 2) => String(n).padStart(size, '0')
/** Meses desde o ano 0: posição do mês na linha do tempo. */
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1

/** `date` + n meses. Se o dia não existe no mês de chegada, fica o último dia dele (31 jan + 1 mês = 28 ou 29 fev). */
function addMonths(date: string, n: number): string {
  const months = monthIndex(date) + n
  const year = Math.floor(months / 12)
  const month = months % 12
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month]!
  return `${pad(year, 4)}-${pad(month + 1)}-${pad(Math.min(Number(date.slice(8)), last))}`
}

/**
 * A primeira data da série `date` + k intervalos (k >= 1) que cai DEPOIS de `today`. Datas em AAAA-MM-DD.
 * Mês e ano contam sempre a partir de `date` (date + k meses), sem acumular: 31 jan, 28 fev, 31 mar.
 * ponytail: quem chama guarda na tarefa seguinte só a data dela, então depois de um mês curto o dia fica o menor
 * (31 jan, 28 fev, 28 mar). Guardar o dia original da série na tarefa se isso incomodar.
 */
export function nextDate(date: string, repeat: Exclude<Repeat, ''>, today: string): string {
  const days = repeat === 'day' || repeat === 'week'
  const step = { day: 1, week: 7, month: 1, year: 12 }[repeat]
  const add = (k: number) => (days ? addDays : addMonths)(date, step * k)
  // Até o intervalo em que `today` está, tudo já passou: só ele e o seguinte podem ser a resposta.
  const gap = days ? toDay(today) - toDay(date) : monthIndex(today) - monthIndex(date)
  const k = Math.max(1, Math.floor(gap / step))
  return add(k) > today ? add(k) : add(k + 1)
}
