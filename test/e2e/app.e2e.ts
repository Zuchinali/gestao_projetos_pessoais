// Teste de tela: abre o app de verdade num navegador (Edge ou Chrome já instalado), sobre o servidor real em memória.
// Rode com "npm run test:e2e", que antes gera a pasta dist. Os cenários seguem em ordem e um continua o outro.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { createApp } from '../../server/app.ts'
import { openDb } from '../../server/db.ts'
import { addDays } from '../../src/dates.ts'

const PASSWORD = randomBytes(12).toString('hex')
const A = 'Pintar a sala'
const B = 'Comprar tinta'

let reason = ''
async function launch(): Promise<Browser | null> {
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel, headless: true })
    } catch (err) {
      reason = String(err).split('\n')[0]!
    }
  }
  return null
}
const browser = await launch()
const opts = { timeout: 60_000, skip: browser ? false : `Nem o Edge nem o Chrome abriram, teste de tela pulado. ${reason}` }

const db = openDb(':memory:')
const server = createApp({ db, password: PASSWORD, dist: resolve(import.meta.dirname, '../../dist') })
let base = ''
let cookie = ''
let context!: BrowserContext
let page!: Page

before(async () => {
  if (!browser) return
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  page = await context.newPage()
  page.setDefaultTimeout(10_000)
  // Recarregar com gravação ainda na fila faz o navegador perguntar se pode sair: aqui pode.
  page.on('dialog', (d) => void d.accept())
})
after(async () => {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  db.close()
})

/** O que o servidor tem, lido por fora do navegador (não é afetado pelo "sem conexão" da tela). */
const api = async (path: string) => (await (await fetch(`${base}/api/${path}`, { headers: { cookie } })).json()) as any
const space = async () => api(`spaces/${(await api('spaces'))[0].id}`)
const serverTask = async (title: string) => (await space()).tasks.find((t: any) => t.title === title)
async function serverTitles(column: string): Promise<string[]> {
  const { statuses, tasks } = await space()
  const { id } = statuses.find((s: any) => s.name === column)
  return tasks.filter((t: any) => t.status_id === id).map((t: any) => t.title)
}

/** Repete até dar um valor verdadeiro; falha depois de 10 s. Confere o servidor sem espera fixa. */
async function until<T>(what: string, fn: () => Promise<T>): Promise<NonNullable<T>> {
  for (const end = Date.now() + 10_000; ; await sleep(50)) {
    const value = await fn()
    if (value) return value
    assert.ok(Date.now() < end, `Esperei 10 s por: ${what}`)
  }
}
/** Faz a ação e espera a resposta do servidor à gravação que ela dispara. */
const saved = (method: string, part: string, action: () => Promise<unknown>) =>
  Promise.all([page.waitForResponse((r) => r.request().method() === method && r.url().includes(part)), action()])

const tab = (name: string) => page.getByRole('navigation', { name: 'Seções do espaço' }).getByRole('link', { name })
const column = (name: string) => page.getByRole('region', { name })
const card = (title: string) => page.getByRole('button', { name: title, exact: true })
const screenTitles = (name: string) => column(name).locator('[aria-roledescription="cartão"]').allInnerTexts()
const docText = () => page.getByLabel('Texto do doc em Markdown')

async function createTask(col: string, title: string) {
  await column(col).getByRole('button', { name: 'Adicionar tarefa' }).click()
  const field = column(col).getByRole('textbox', { name: `Nova tarefa em ${col}` })
  await field.fill(title)
  await field.press('Enter')
  await field.press('Escape')
  await card(title).waitFor()
}

/** Arrasta com passos intermediários: o Quadro só começa o arraste depois de 5 px de movimento. */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, beforeDrop?: () => Promise<unknown>) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 10, from.y, { steps: 5 })
  await page.mouse.move(to.x, to.y, { steps: 20 })
  await beforeDrop?.()
}
const center = async (target: ReturnType<typeof card>) => {
  const r = (await target.boundingBox())!
  return { ...r, x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

test('entrar com a senha', opts, async () => {
  await page.goto(base)
  await page.getByLabel('Senha').fill(PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await page.getByRole('heading', { name: 'Crie seu primeiro espaço' }).waitFor()
  cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
})

test('criar um espaço e uma tarefa', opts, async () => {
  await page.getByRole('navigation', { name: 'Espaços' }).getByRole('button', { name: 'Novo espaço' }).click()
  const dialog = page.getByRole('dialog', { name: 'Novo espaço' })
  await dialog.getByLabel('Nome').fill('Casa')
  await dialog.getByRole('button', { name: 'Criar espaço' }).click()
  await page.getByRole('heading', { name: 'Casa', level: 1 }).waitFor()
  await createTask('A fazer', A)
  assert.deepEqual(await serverTitles('A fazer'), [A])
})

test('arrastar o cartão para outra coluna: a ordem fica depois de recarregar', opts, async () => {
  await createTask('Em andamento', B)
  const to = await center(card(B))
  // Solta na metade de cima do outro cartão: entra antes dele. Só solta quando o cartão já está na coluna de destino.
  await drag(await center(card(A)), { x: to.x, y: to.y - to.height / 2 + 2 }, () =>
    column('Em andamento').getByRole('button', { name: A, exact: true }).waitFor({ state: 'attached' }))
  await saved('POST', '/move', () => page.mouse.up())
  assert.deepEqual(await serverTitles('Em andamento'), [A, B])
  assert.deepEqual(await serverTitles('A fazer'), [])
  await page.reload()
  await card(B).waitFor()
  assert.deepEqual(await screenTitles('Em andamento'), [A, B])
  assert.deepEqual(await screenTitles('A fazer'), [])
})

test('arrastar a barra do Gantt muda as datas no servidor', opts, async () => {
  await tab('Gantt').click()
  await page.getByRole('button', { name: `Agendar ${A} de hoje` }).click()
  const was = await until('as datas do agendamento', async () => {
    const t = await serverTask(A)
    return t.due_date && t
  })
  // A barra recém-agendada tem 3 dias: a largura dela dá o tamanho de um dia no zoom em uso.
  const bar = await center(page.getByRole('button', { name: new RegExp(`^${A}, `) }))
  const day = (bar.width + 2) / 3
  await drag(bar, { x: bar.x + 3 * day, y: bar.y })
  await saved('PATCH', '/api/tasks/', () => page.mouse.up())
  const now = await serverTask(A)
  assert.deepEqual([now.start_date, now.due_date], [addDays(was.start_date, 3), addDays(was.due_date, 3)])
})

test('escrever num doc, sair da tela em seguida e reabrir: o texto está lá', opts, async () => {
  await tab('Docs').click()
  await page.getByRole('button', { name: 'Novo doc' }).click()
  await page.getByLabel('Título do doc').fill('Ata')
  await docText().fill('Decidido: pintar de azul.')
  // Sai antes do salvamento automático (700 ms depois da última tecla).
  await tab('Quadro').click()
  await card(A).waitFor()
  await tab('Docs').click()
  assert.equal(await docText().inputValue(), 'Decidido: pintar de azul.')
  assert.equal(await page.getByLabel('Título do doc').inputValue(), 'Ata')
  assert.equal((await api(`docs/${(await space()).docs[0].id}`)).content, 'Decidido: pintar de azul.')
})

test('sem conexão, o título editado fica guardado e chega ao servidor quando ela volta', opts, async () => {
  const title = `${A} e o corredor`
  await tab('Quadro').click()
  await card(A).click()
  const panel = page.getByRole('dialog', { name: A })
  const field = panel.getByLabel('Título', { exact: true })
  await field.waitFor()
  await context.setOffline(true)
  await field.fill(title)
  await field.press('Enter')
  await panel.getByText('Sem conexão. Salvo assim que voltar.').waitFor()
  assert.equal(await serverTask(title), undefined)
  await context.setOffline(false)
  await until('o título novo no servidor', () => serverTask(title))
  await panel.getByRole('button', { name: 'Fechar' }).click()
})

test('HTML e link perigosos num doc ficam inertes na visualização', opts, async () => {
  await tab('Docs').click()
  await docText().fill('<img src=x onerror="window.__xss=1">\n\n[x](javascript:window.__xss=1)')
  await page.getByRole('button', { name: 'Visualizar' }).click()
  const preview = page.getByRole('region', { name: 'Visualização' })
  const img = preview.locator('img')
  const link = preview.locator('a')
  // A imagem não existe: se o onerror tivesse sobrado, é agora que ele rodaria.
  await img.evaluate((el: HTMLImageElement) => el.complete || new Promise((r) => el.addEventListener('error', r)))
  assert.equal(await img.getAttribute('onerror'), null)
  assert.equal(await link.getAttribute('href'), null)
  await link.click()
  assert.equal(await page.evaluate('window.__xss'), undefined)
})
