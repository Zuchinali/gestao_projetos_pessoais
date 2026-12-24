// Teste de tela: abre o app de verdade num navegador (Edge ou Chrome já instalado), sobre o servidor real em memória.
// Rode com "npm run test:e2e", que antes gera a pasta dist. Os cenários seguem em ordem e um continua o outro.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from 'playwright-core'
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

/** O cartão já gravado. Criado, ele aparece na hora com id provisório (negativo) e só abre e arrasta depois da resposta. */
const savedCard = (title: string) => card(title).and(page.locator('[data-task]:not([data-task^="-"])'))

async function typeTask(col: string, title: string) {
  await column(col).getByRole('button', { name: 'Adicionar tarefa' }).click()
  const field = column(col).getByRole('textbox', { name: `Nova tarefa em ${col}` })
  await field.fill(title)
  await field.press('Enter')
  await field.press('Escape')
}
async function createTask(col: string, title: string) {
  await typeTask(col, title)
  await savedCard(title).waitFor()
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

// Fase 1 da rodada 2 (acabamento e acessibilidade). Continuam de onde os cenários acima pararam: no espaço "Casa",
// com as duas tarefas em "Em andamento".
const A2 = `${A} e o corredor` // o título que o cenário "sem conexão" deixou
const C = 'Lixar a parede'
const cardMenu = (p: Page, title: string) => p.getByRole('button', { name: `Opções de ${title}`, exact: true })
const focused = (target: Locator) => until(`o foco em ${target}`, () => target.evaluate((el) => el === document.activeElement))
/** Outra janela com a mesma sessão, para o cenário que precisa de tela ou relógio só dele. */
async function sameSession(options: BrowserContextOptions = {}) {
  const other = await browser!.newContext(options)
  await other.addCookies(await context.cookies())
  const p = await other.newPage()
  p.setDefaultTimeout(10_000)
  return p
}

test('abrir sem sessão mostra a tela de senha e nunca o app vazio; senha errada marca o campo e devolve o foco', opts, async () => {
  const p = await (await browser!.newContext()).newPage()
  p.setDefaultTimeout(10_000)
  // Roda antes dos scripts da página e anota se a moldura do app chegou a ser desenhada, nem que por um instante.
  await p.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('nav[aria-label="Espaços"]')) document.documentElement.dataset.moldura = 'sim'
    }).observe(document, { childList: true, subtree: true })
  })
  const frame = () => p.evaluate(() => document.documentElement.dataset.moldura)
  await p.goto(base)
  const field = p.getByLabel('Senha')
  await field.fill('senha errada')
  await p.getByRole('button', { name: 'Entrar' }).click()
  await p.getByRole('alert').waitFor()
  assert.equal(await field.getAttribute('aria-invalid'), 'true')
  await focused(field)
  assert.equal(await frame(), undefined)
  // Com a senha certa a moldura aparece: é a prova de que a anotação acima funciona.
  await field.fill(PASSWORD)
  await field.press('Enter')
  await p.getByRole('heading', { name: 'Casa', level: 1 }).waitFor()
  assert.equal(await frame(), 'sim')
  await p.context().close()
})

test('setas no quadro: para baixo vai ao próximo cartão, para os lados vai à coluna vizinha', opts, async () => {
  await tab('Quadro').click()
  await createTask('A fazer', C)
  // A fazer: [C]. Em andamento: [A2, B].
  await card(C).focus()
  await page.keyboard.press('ArrowRight')
  await focused(card(A2))
  await page.keyboard.press('ArrowDown')
  await focused(card(B))
  // A coluna vizinha é mais curta: vai ao último cartão dela.
  await page.keyboard.press('ArrowLeft')
  await focused(card(C))
})

test('"Mover para o topo" pelo menu do cartão muda a ordem, e o foco fica no cartão', opts, async () => {
  await cardMenu(page, B).click()
  await saved('POST', '/move', () => page.getByRole('menuitem', { name: 'Mover para o topo' }).click())
  await focused(card(B))
  assert.deepEqual(await screenTitles('Em andamento'), [B, A2])
  assert.deepEqual(await serverTitles('Em andamento'), [B, A2])
  // O que mudou é dito ao leitor de tela.
  await page.locator('[aria-live]', { hasText: `${B} movida para Em andamento, posição 1 de 2` }).first().waitFor({ state: 'attached' })
})

test('aviso de erro tem role="alert" e continua na tela até ser dispensado', opts, async () => {
  const p = await sameSession()
  // Relógio do Playwright: um minuto passa sem o teste esperar um minuto.
  await p.clock.install()
  await p.route('**/api/tasks/*/move', (r) => r.fulfill({ status: 500, json: { error: 'Falha de teste.' } }))
  await p.goto(base)
  await cardMenu(p, A2).click()
  await p.getByRole('menuitem', { name: 'Mover para o topo' }).click()
  const alert = p.getByRole('alert').filter({ hasText: 'Falha de teste.' })
  await alert.waitFor()
  // Controle: um temporizador da página, marcado para daqui a meio minuto, dispara com o avanço do relógio.
  await p.evaluate(() => void setTimeout(() => (document.documentElement.dataset.passou = 'sim'), 30_000))
  await p.clock.fastForward(60_000)
  assert.equal(await p.evaluate(() => document.documentElement.dataset.passou), 'sim')
  assert.ok(await alert.isVisible())
  // A gravação recusada não ficou valendo: a tela volta ao que o servidor tem.
  assert.deepEqual(await serverTitles('Em andamento'), [B, A2])
  await until('a ordem do servidor de volta na tela', async () =>
    (await p.getByRole('region', { name: 'Em andamento' }).locator('[aria-roledescription="cartão"]').allInnerTexts()).join() === [B, A2].join())
  await p.getByRole('button', { name: 'Dispensar' }).click()
  await alert.waitFor({ state: 'detached' })
  await p.context().close()
})

// Tarefa, doc, bookmark e coluna vazia saem sem pergunta (têm "Desfazer"); a confirmação ficou para o espaço.
test('a confirmação de excluir espaço abre com o foco em Cancelar', opts, async () => {
  await cardMenu(page, 'Casa').click()
  await page.getByRole('menuitem', { name: 'Excluir' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Excluir "Casa"?' })
  await focused(confirm.getByRole('button', { name: 'Cancelar' }))
  // Um Enter a mais não apaga nada.
  await page.keyboard.press('Enter')
  await confirm.waitFor({ state: 'detached' })
  await card(C).waitFor()
  assert.deepEqual((await api('spaces')).map((s: any) => s.name), ['Casa'])
})

test('em 375x812, a gaveta de espaços deixa o resto inerte e fecha com Esc devolvendo o foco', opts, async () => {
  const p = await sameSession({ viewport: { width: 375, height: 812 } })
  await p.goto(base)
  // Pelo atributo, não pelo papel: com a gaveta aberta o botão fica na parte inerte, fora da árvore de acessibilidade.
  const toggle = p.locator('button[aria-label="Espaços"]')
  const drawer = p.getByRole('navigation', { name: 'Espaços' })
  await toggle.click()
  await p.locator('.main[inert]').waitFor({ state: 'attached' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  await until('o foco dentro da gaveta', () => drawer.locator(':focus').count())
  await p.keyboard.press('Escape')
  await p.locator('.main:not([inert])').waitFor({ state: 'attached' })
  await focused(toggle)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await p.context().close()
})

test('o título da aba do navegador diz a aba, o espaço e o item aberto', opts, async () => {
  const title = (expected: string) => until(`o título "${expected}"`, async () => (await page.title()) === expected)
  await title('Quadro · Casa · Projetos')
  await tab('Gantt').click()
  await title('Gantt · Casa · Projetos')
  await tab('Quadro').click()
  await card(A2).click()
  await title(`${A2} · Quadro · Casa · Projetos`)
  await page.getByRole('dialog', { name: A2 }).getByRole('button', { name: 'Fechar' }).click()
  await title('Quadro · Casa · Projetos')
})

// Fase 2 da rodada 2 (dia a dia mais rápido). Continuam no espaço "Casa", no quadro: A fazer [C], Em andamento [B, A2].
const D = 'Orçamento da tinta'
const E = 'Medir o rodapé'
const COPY = `${C} (cópia)`
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true })
const search = () => page.getByRole('search', { name: 'Filtrar tarefas' })
const filterField = () => search().getByRole('searchbox', { name: 'Filtrar tarefas por título' })
const clearFilter = () => search().getByRole('button', { name: 'Limpar' }).click()
const cards = () => page.locator('[aria-roledescription="cartão"]')
const toastText = (text: string) => page.locator('.toasts').getByText(text)
const same = (what: string, got: () => Promise<string[]>, expected: string[]) =>
  until(`${what}: ${expected.join(' | ')}`, async () => (await got()).join('|') === expected.join('|'))

test('tecla N abre "Nova tarefa"; Enter cria, a janela continua aberta e a tarefa chega ao quadro e ao servidor', opts, async () => {
  await page.locator('dialog[open]').waitFor({ state: 'detached' })
  await page.keyboard.press('n')
  const win = dialog('Nova tarefa')
  const field = win.getByLabel('Título')
  await focused(field)
  // Só o prazo: no Gantt esta tarefa é um marco.
  await win.getByRole('button', { name: 'Hoje' }).click()
  await field.fill(D)
  await field.press('Enter')
  // O cartão já está no quadro, atrás da janela, que segue aberta e pronta para a próxima.
  await page.locator('.bd-card', { hasText: D }).waitFor()
  const task = await until('a tarefa no servidor', () => serverTask(D))
  assert.equal(task.start_date, null)
  assert.match(task.due_date, /^\d{4}-\d\d-\d\d$/)
  assert.ok(await win.isVisible())
  assert.equal(await field.inputValue(), '')
  await focused(field)
  await page.keyboard.press('Escape')
  await win.waitFor({ state: 'detached' })
  await savedCard(D).waitFor()
  assert.deepEqual(await serverTitles('A fazer'), [C, D])
})

test('criar sem conexão: o cartão pendente aparece na hora; com a conexão de volta vira cartão normal, uma vez só no servidor', opts, async () => {
  // Nenhum pedido pode sair com o id provisório.
  const provisional: string[] = []
  page.on('request', (r) => {
    if (/\/api\/tasks\/-/.test(r.url()) || /"(before_id|status_id|id)":-/.test(r.postData() ?? '')) provisional.push(`${r.url()} ${r.postData() ?? ''}`)
  })
  const pending = page.locator('.bd-card.bd-pending', { hasText: E })
  await context.setOffline(true)
  // O finally religa a conexão mesmo se algo falhar aqui: os cenários seguintes não herdam o "sem conexão".
  try {
    await typeTask('A fazer', E)
    await pending.getByText('sem conexão').waitFor()
    // Pendente não tem menu e não abre: o mouse passa direto por ele (pointer-events), e o Enter no cartão não faz nada.
    assert.equal(await cardMenu(page, E).count(), 0)
    assert.equal(await pending.evaluate((el) => getComputedStyle(el).pointerEvents), 'none')
    await card(E).press('Enter')
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await serverTask(E), undefined)
    // Arrastar um cartão gravado para logo antes do pendente: a gravação sai com o id de verdade do pendente, nunca com o provisório.
    await drag(await center(card(C)), await center(pending))
    await page.mouse.up()
  } finally {
    await context.setOffline(false)
  }
  await savedCard(E).waitFor()
  await pending.waitFor({ state: 'detached' })
  await cardMenu(page, E).waitFor()
  assert.equal((await space()).tasks.filter((t: any) => t.title === E).length, 1)
  assert.deepEqual(await serverTitles('A fazer'), [D, C, E])
  assert.deepEqual(provisional, [])
})

test('filtro: parte do título, sem o acento, deixa só os cartões que casam e mostra "N de M"; "Limpar" volta tudo; a etiqueta do cartão liga o filtro dela', opts, async () => {
  await filterField().fill('orcamento')
  await same('os cartões na tela', () => cards().allInnerTexts(), [D])
  await search().getByText('1 de 5').waitFor()
  await clearFilter()
  await until('os cinco cartões de volta', async () => (await cards().count()) === 5)
  assert.equal(await filterField().inputValue(), '')
  assert.equal((await search().locator('.filter-count').innerText()).trim(), '')
  await focused(filterField())

  // A etiqueta entra pelo painel da tarefa.
  await card(D).click()
  const panel = dialog(D)
  await panel.getByLabel('Etiquetas').fill('obra')
  await saved('PATCH', '/api/tasks/', () => panel.getByLabel('Etiquetas').press('Enter'))
  await panel.getByRole('button', { name: 'Fechar' }).click()
  await panel.waitFor({ state: 'detached' })
  const tag = page.getByRole('button', { name: 'Filtrar por obra' })
  await tag.click()
  await search().getByText('1 de 5').waitFor()
  await same('os cartões na tela', () => cards().allInnerTexts(), [D])
  await search().getByRole('button', { name: 'Filtrar: 1 ligado' }).waitFor()
  // O clique na etiqueta não abre a tarefa; o segundo clique desliga o filtro.
  assert.equal(await page.getByRole('dialog').count(), 0)
  await tag.click()
  await until('os cinco cartões de volta', async () => (await cards().count()) === 5)
})

test('arrastar com filtro ligado: no servidor, o cartão fica antes do cartão visível seguinte, na ordem completa da coluna', opts, async () => {
  await filterField().fill('tinta')
  // A fazer mostra só D (C e E estão escondidos); Em andamento mostra só B.
  await same('os cartões na tela', () => cards().allInnerTexts(), [D, B])
  const to = await center(card(D))
  await drag(await center(card(B)), { x: to.x, y: to.y - to.height / 2 + 2 }, () =>
    column('A fazer').getByRole('button', { name: B, exact: true }).waitFor({ state: 'attached' }))
  await saved('POST', '/move', () => page.mouse.up())
  assert.deepEqual(await serverTitles('A fazer'), [B, D, C, E])
  assert.deepEqual(await serverTitles('Em andamento'), [A2])
  // O dnd-kit engole todo clique nos 50 ms depois de soltar (tempo fixo da biblioteca, sem nada na tela para esperar).
  await sleep(60)
  await clearFilter()
  await same('a coluna inteira na tela', () => screenTitles('A fazer'), [B, D, C, E])
})

test('menu do cartão: "Duplicar" cria a cópia logo abaixo; "Mover para outro espaço…" tira do quadro e a tarefa aparece no outro espaço', opts, async () => {
  // O segundo espaço nasce pela tela, que abre nele; depois, de volta ao Casa.
  const spaces = page.getByRole('navigation', { name: 'Espaços' })
  await spaces.getByRole('button', { name: 'Novo espaço' }).click()
  await dialog('Novo espaço').getByLabel('Nome').fill('Obra')
  await dialog('Novo espaço').getByRole('button', { name: 'Criar espaço' }).click()
  await page.getByRole('heading', { name: 'Obra', level: 1 }).waitFor()
  await spaces.getByRole('link', { name: 'Casa', exact: true }).click()
  await card(C).waitFor()

  await cardMenu(page, C).click()
  await page.getByRole('menuitem', { name: 'Duplicar' }).click()
  await toastText('Tarefa duplicada.').waitFor()
  await same('a cópia logo abaixo da original, no servidor', () => serverTitles('A fazer'), [B, D, C, COPY, E])
  assert.deepEqual(await screenTitles('A fazer'), [B, D, C, COPY, E])

  await cardMenu(page, COPY).click()
  await page.getByRole('menuitem', { name: 'Mover para outro espaço…' }).click()
  await saved('POST', '/move-space', () => dialog('Mover para outro espaço').getByRole('button', { name: 'Obra' }).click())
  await card(COPY).waitFor({ state: 'detached' })
  await toastText('Movida para Obra').waitFor()
  assert.equal(await serverTask(COPY), undefined)
  const other = await api(`spaces/${(await api('spaces'))[1].id}`)
  const moved = other.tasks.find((t: any) => t.title === COPY)
  assert.equal(other.statuses.find((s: any) => s.id === moved.status_id).name, 'A fazer')
  assert.deepEqual(await serverTitles('A fazer'), [B, D, C, E])
})

test('mover para a coluna concluída preenche a data de conclusão no servidor, e o painel mostra "Concluída em"', opts, async () => {
  assert.equal((await serverTask(A2)).done_at, null)
  await cardMenu(page, A2).click()
  await saved('POST', '/move', () => page.getByRole('menuitem', { name: 'Mover para Concluído' }).click())
  assert.match((await serverTask(A2)).done_at, /^\d{4}-\d\d-\d\dT/)
  await column('Concluído').getByRole('button', { name: A2, exact: true }).click()
  const panel = dialog(A2)
  await panel.locator('.tp-foot').getByText('Concluída em').waitFor()
  await panel.getByRole('button', { name: 'Fechar' }).click()
  await panel.waitFor({ state: 'detached' })
})

test('atalhos: 2 vai ao Gantt, 1 volta e "?" abre "Atalhos"; "n" digitado num campo de texto não abre a janela', opts, async () => {
  const current = (name: string) => until(`a aba ${name}`, async () => (await tab(name).getAttribute('aria-current')) === 'page')
  await page.keyboard.press('2')
  await current('Gantt')
  await page.keyboard.press('1')
  await current('Quadro')
  await page.keyboard.press('?')
  await dialog('Atalhos').getByText('Abrir esta lista').waitFor()
  await page.keyboard.press('Escape')
  await dialog('Atalhos').waitFor({ state: 'detached' })
  // "/" leva o foco ao filtro; ali, "n" é só uma letra.
  await page.keyboard.press('/')
  await focused(filterField())
  await page.keyboard.press('n')
  // A contagem do filtro na tela prova que a tecla já foi tratada e desenhada.
  await search().getByText(/\d de \d/).waitFor()
  assert.equal(await filterField().inputValue(), 'n')
  assert.equal(await page.getByRole('dialog').count(), 0)
  await clearFilter()
})

test('Gantt: "Concluídas" mostra e esconde a linha da tarefa concluída; a tarefa só com prazo aparece como marco', opts, async () => {
  await tab('Gantt').click()
  const bar = (title: string) => page.getByRole('list', { name: 'Tarefas com data' }).getByRole('button', { name: new RegExp(`^${title}, `) })
  const done = page.getByRole('button', { name: 'Concluídas' })
  // D tem só o prazo: é marco (losango), e o rótulo diz "Prazo".
  await bar(D).locator('.gantt-diamond').waitFor()
  assert.match((await bar(D).getAttribute('class'))!, /\bmilestone\b/)
  assert.match((await bar(D).getAttribute('aria-label'))!, new RegExp(`^${D}, Prazo `))
  // A2 tem início e prazo e está concluída: escondida até ligar o botão.
  assert.equal(await done.getAttribute('aria-pressed'), 'false')
  assert.equal(await bar(A2).count(), 0)
  await done.click()
  await bar(A2).waitFor()
  assert.equal(await done.getAttribute('aria-pressed'), 'true')
  assert.doesNotMatch((await bar(A2).getAttribute('class'))!, /\bmilestone\b/)
  await done.click()
  await bar(A2).waitFor({ state: 'detached' })
})

test('descrição da tarefa: digitar "- item" e Enter continua a lista', opts, async () => {
  const text = '- item\n- outro'
  await tab('Quadro').click()
  await card(C).click()
  const panel = dialog(C)
  await panel.getByRole('button', { name: 'Adicionar descrição…' }).click()
  const field = panel.getByLabel('Descrição em Markdown')
  await field.pressSequentially('- item')
  await field.press('Enter')
  await field.pressSequentially('outro')
  assert.equal(await field.inputValue(), text)
  // Esc termina a edição e guarda o texto, sem fechar o painel.
  await field.press('Escape')
  await until('a descrição no servidor', async () => (await serverTask(C)).description === text)
  assert.equal(await panel.locator('.tp-desc li').count(), 2)
  await panel.getByRole('button', { name: 'Fechar' }).click()
  await panel.waitFor({ state: 'detached' })
})

// Fase 3 da rodada 2 (encontrar e não perder). Continuam no espaço "Casa", no quadro: A fazer [B, D, C, E], Concluído [A2],
// o doc "Ata" e nenhum bookmark. O espaço "Obra" tem só a cópia. Cada cenário deixa a lixeira vazia.
const spaceLink = (name: string) => page.getByRole('navigation', { name: 'Espaços' }).getByRole('link', { name, exact: true })
const menuItem = (name: string) => page.getByRole('menuitem', { name, exact: true })
/** O botão do aviso "<label> · Desfazer" (ou "· Abrir"). */
const toastButton = (label: string, name = 'Desfazer') => page.locator('.toast', { hasText: label }).getByRole('button', { name })
const trashRow = (title: string) => page.locator('.trash-row', { hasText: title })
async function openTrash() {
  await spaceLink('Lixeira').click()
  await page.getByRole('heading', { name: 'Lixeira', level: 1 }).waitFor()
}
const noConfirm = async () => assert.equal(await page.getByRole('alertdialog').count(), 0)

test('excluir tarefa pelo menu do cartão não pede confirmação; "Desfazer" traz o cartão de volta, com o mesmo id e no mesmo lugar', opts, async () => {
  const was = await serverTask(C)
  await cardMenu(page, C).click()
  await saved('DELETE', `/api/tasks/${was.id}`, () => menuItem('Excluir').click())
  await card(C).waitFor({ state: 'detached' })
  await noConfirm()
  assert.equal(await serverTask(C), undefined)
  // O foco não cai no começo da página: vai para o cartão de baixo.
  await focused(card(E))
  await saved('POST', '/restore', () => toastButton('Tarefa excluída').click())
  await same('a coluna na tela', () => screenTitles('A fazer'), [B, D, C, E])
  const now = await serverTask(C)
  assert.deepEqual([now.id, now.status_id], [was.id, was.status_id])
  assert.deepEqual(await serverTitles('A fazer'), [B, D, C, E])
  assert.deepEqual(await api('trash'), [])
})

test('excluir doc não pede confirmação; "Desfazer" o traz de volta com o mesmo id e o mesmo texto', opts, async () => {
  const was = (await space()).docs[0]
  const { content } = await api(`docs/${was.id}`)
  await tab('Docs').click()
  await page.getByRole('button', { name: 'Opções do doc' }).click()
  await saved('DELETE', `/api/docs/${was.id}`, () => menuItem('Excluir').click())
  await page.getByRole('heading', { name: 'Nenhum doc ainda' }).waitFor()
  await noConfirm()
  assert.deepEqual((await space()).docs, [])
  await saved('POST', '/restore', () => toastButton('Doc excluído').click())
  await page.getByRole('navigation', { name: 'Docs' }).getByRole('link', { name: 'Ata' }).waitFor()
  assert.deepEqual((await space()).docs.map((d: any) => d.id), [was.id])
  assert.equal((await api(`docs/${was.id}`)).content, content)
})

test('Lixeira: o bookmark excluído aparece lá; "Restaurar" o traz de volta; "Excluir de vez" pede confirmação e some', opts, async () => {
  const M = 'Loja de tintas'
  // O cartão do bookmark pede o ícone ao site dele: no teste, nada sai para a internet.
  await page.route('https://**/favicon.ico', (r) => r.abort())
  await tab('Bookmarks').click()
  await page.getByRole('button', { name: 'Novo bookmark' }).click()
  await dialog('Novo bookmark').getByLabel('Link').fill('tintas.invalid/loja')
  await dialog('Novo bookmark').getByLabel('Título').fill(M)
  await saved('POST', '/api/bookmarks', () => dialog('Novo bookmark').getByRole('button', { name: 'Criar bookmark' }).click())
  const was = (await space()).bookmarks[0]
  const remove = async () => {
    await cardMenu(page, M).click()
    await saved('DELETE', `/api/bookmarks/${was.id}`, () => menuItem('Excluir').click())
    await noConfirm()
  }

  await remove()
  await openTrash()
  await trashRow(M).getByText('bookmark · Casa · hoje').waitFor()
  await saved('POST', '/restore', () => page.getByRole('button', { name: `Restaurar: ${M}` }).click())
  await trashRow(M).waitFor({ state: 'detached' })
  assert.deepEqual((await space()).bookmarks.map((b: any) => b.id), [was.id])
  // "Abrir", no aviso, leva à aba do item restaurado.
  await toastButton('Bookmark restaurado', 'Abrir').click()

  await remove()
  await openTrash()
  await page.getByRole('button', { name: `Excluir de vez: ${M}` }).click()
  const confirm = page.getByRole('alertdialog', { name: `Excluir "${M}" de vez?` })
  await focused(confirm.getByRole('button', { name: 'Cancelar' }))
  await saved('DELETE', '/api/trash/', () => confirm.getByRole('button', { name: 'Excluir de vez' }).click())
  await page.getByRole('heading', { name: 'A lixeira está vazia' }).waitFor()
  assert.deepEqual(await api('trash'), [])
  assert.deepEqual((await space()).bookmarks, [])
})

test('excluir um espaço pede confirmação e leva tudo junto; restaurado pela Lixeira, as tarefas e os docs voltam', opts, async () => {
  const casa = (await api('spaces'))[0]
  const counts = async () => {
    const { tasks, docs } = await api(`spaces/${casa.id}`)
    return [tasks.length, docs.length]
  }
  assert.deepEqual(await counts(), [5, 1])
  await cardMenu(page, 'Casa').click()
  await menuItem('Excluir').click()
  const confirm = page.getByRole('alertdialog', { name: 'Excluir "Casa"?' })
  await confirm.getByText('5 tarefas').waitFor()
  await saved('DELETE', `/api/spaces/${casa.id}`, () => confirm.getByRole('button', { name: 'Excluir espaço' }).click())
  assert.deepEqual((await api('spaces')).map((s: any) => s.name), ['Obra'])
  // A Lixeira é a tela aberta: o espaço excluído aparece nela sem precisar sair e voltar.
  await trashRow('Casa').getByText('espaço · 5 tarefas, 1 doc · hoje').waitFor()
  await saved('POST', '/restore', () => page.getByRole('button', { name: 'Restaurar: Casa' }).click())
  await spaceLink('Casa').waitFor()
  assert.deepEqual((await api('spaces')).map((s: any) => [s.id, s.name]), [[casa.id, 'Casa'], [casa.id + 1, 'Obra']])
  assert.deepEqual(await counts(), [5, 1])
  assert.deepEqual(await api('trash'), [])
  // O espaço abre na aba em que foi deixado (Bookmarks).
  await spaceLink('Casa').click()
  await tab('Quadro').click()
  await same('o quadro de volta', () => screenTitles('A fazer'), [B, D, C, E])
})

test('Ctrl+K abre a busca: parte do título, sem o acento, acha a tarefa e Enter abre o painel; com o campo vazio vêm as ações, e "Lixeira" leva à lixeira; no editor de doc o Ctrl+K faz link', opts, async () => {
  const palette = dialog('Buscar')
  const field = palette.getByRole('combobox', { name: 'Buscar em tudo' })
  const option = (text: string) => palette.getByRole('option').filter({ hasText: text })

  await page.keyboard.press('Control+k')
  await focused(field)
  await field.fill('orcamento')
  await palette.getByText('1 resultado').waitFor()
  await option(D).waitFor()
  await field.press('Enter')
  await dialog(D).getByLabel('Título', { exact: true }).waitFor()
  assert.equal(await palette.count(), 0)
  assert.ok(page.url().endsWith(`/quadro/${(await serverTask(D)).id}`))
  await dialog(D).getByRole('button', { name: 'Fechar' }).click()
  await dialog(D).waitFor({ state: 'detached' })

  await page.keyboard.press('Control+k')
  await focused(field)
  for (const label of ['Casa', 'Obra', 'Nova tarefa', 'Novo doc', 'Trocar tema', 'Atalhos']) await option(label).waitFor()
  await option('Lixeira').click()
  await page.getByRole('heading', { name: 'Lixeira', level: 1 }).waitFor()
  assert.ok(page.url().endsWith('#/lixeira'))

  // No campo de Markdown o Ctrl+K é do texto: o trecho selecionado vira link, e a busca não abre.
  await spaceLink('Casa').click()
  await tab('Docs').click()
  await page.getByRole('group', { name: 'Modo de exibição' }).getByRole('button', { name: 'Editar' }).click()
  await docText().fill('tinta')
  await docText().selectText()
  await page.keyboard.press('Control+k')
  await until('o link no texto', async () => (await docText().inputValue()) === '[tinta](url)')
  assert.equal(await palette.count(), 0)
  await until('o texto no servidor', async () => (await api(`docs/${(await space()).docs[0].id}`)).content === '[tinta](url)')
})

test('histórico do doc: o texto que encolheu muito guarda a versão anterior; restaurar por "Histórico" troca o texto no editor e no servidor', opts, async () => {
  const long = 'Lixar, selar e passar duas demãos. '.repeat(20).trim()
  const short = 'Só o resumo.'
  const [created] = await saved('POST', '/api/docs', () => page.getByRole('button', { name: 'Novo doc' }).click())
  const doc = await created.json()
  // Só escreve com o doc novo na tela: até a resposta chegar, o editor ainda é o do doc anterior.
  await page.waitForURL((url) => url.hash.endsWith(`/docs/${doc.id}`))
  await focused(page.getByLabel('Título do doc'))
  await page.getByLabel('Título do doc').fill('Massa corrida')
  await docText().fill(long)
  const content = async () => (await api(`docs/${doc.id}`)).content
  await until('o texto longo no servidor', async () => (await content()) === long)
  // Perder mais de 30% e mais de 200 caracteres guarda a versão anterior na hora, sem esperar os 10 minutos.
  await docText().fill(short)
  await until('o texto curto no servidor', async () => (await content()) === short)

  await page.getByRole('button', { name: 'Opções do doc' }).click()
  await menuItem('Histórico').click()
  const win = dialog('Histórico')
  await win.getByRole('list', { name: 'Versões' }).getByRole('button', { name: new RegExp(`${long.length} caracteres`) }).click()
  await win.getByRole('region', { name: 'Texto desta versão' }).getByText(long).waitFor()
  await win.getByRole('button', { name: 'Restaurar esta versão' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Restaurar esta versão?' })
  await saved('POST', '/restore', () => confirm.getByRole('button', { name: 'Restaurar', exact: true }).click())
  await win.waitFor({ state: 'detached' })
  await toastText('Versão restaurada.').waitFor()
  await until('o texto restaurado no editor', async () => (await docText().inputValue()) === long)
  assert.equal(await content(), long)
  // O que estava no lugar foi para o histórico.
  assert.ok((await api(`docs/${doc.id}/versions`)).some((v: any) => v.size === short.length))
})

test('excluir sem conexão e "Desfazer" ainda sem conexão: quando ela volta, a tarefa está no servidor, com o mesmo id', opts, async () => {
  await tab('Quadro').click()
  const was = await serverTask(E)
  await cardMenu(page, E).waitFor()
  await context.setOffline(true)
  // O finally religa a conexão mesmo se algo falhar aqui.
  try {
    await cardMenu(page, E).click()
    await menuItem('Excluir').click()
    await card(E).waitFor({ state: 'detached' })
    // A exclusão tentou sair e não saiu: só então a tela sabe que está sem conexão.
    await page.getByText('Sem conexão. Salvo assim que voltar.').waitFor()
    await toastButton('Tarefa excluída').click()
    await toastText('Sem conexão: o item volta quando ela voltar. Se o app fechar antes, ele fica na Lixeira.').waitFor()
    assert.equal((await serverTask(E)).id, was.id)
  } finally {
    await context.setOffline(false)
  }
  await savedCard(E).waitFor()
  assert.equal((await serverTask(E)).id, was.id)
  assert.deepEqual(await serverTitles('A fazer'), [B, D, C, E])
  assert.deepEqual(await api('trash'), [])
})

const palette = () => dialog('Buscar')
const paletteField = () => palette().getByRole('combobox', { name: 'Buscar em tudo' })
const paletteOption = (text: string) => palette().getByRole('option').filter({ hasText: text })
/** Uma gravação feita por fora do navegador, como se viesse de outro aparelho: a tela não fica sabendo. */
const elsewhere = async (method: string, path: string, body: unknown = {}) =>
  (await (await fetch(`${base}/api/${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any

test('"/" numa tela sem campo de busca abre a busca em tudo; tarefa aberta pela busca a partir dos Docs fecha e fica no quadro dela; Enter não abre resultado da pergunta anterior', opts, async () => {
  await openTrash()
  await page.keyboard.press('/')
  await focused(paletteField())
  await paletteField().press('Escape')
  await palette().waitFor({ state: 'detached' })

  // De Casa > Docs, a busca abre uma tarefa: fechar o painel deixa o quadro dela, e é o Voltar que leva aos Docs.
  await spaceLink('Casa').click()
  await tab('Docs').click()
  await page.waitForURL((url) => url.hash.includes('/docs'))
  await page.keyboard.press('Control+k')
  await paletteField().fill('orcamento')
  await palette().getByText('1 resultado').waitFor()
  await paletteField().press('Enter')
  await dialog(D).getByRole('button', { name: 'Fechar' }).click()
  await dialog(D).waitFor({ state: 'detached' })
  await sleep(300) // um history.back() a mais chegaria um instante depois de o painel fechar
  assert.ok(page.url().endsWith('/quadro'), page.url())
  await card(D).waitFor()
  await page.goBack()
  await page.waitForURL((url) => url.hash.includes('/docs'))
  await tab('Quadro').click()

  // A resposta da pergunta seguinte fica presa: o Enter chega antes dela, com o resultado da anterior ainda na lista.
  await page.keyboard.press('Control+k')
  await paletteField().fill('orcamento')
  await palette().getByText('1 resultado').waitFor()
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  await page.route('**/api/search?*', async (r) => {
    await held
    await r.continue()
  })
  try {
    await paletteField().fill('orcamento zzz')
    await paletteField().press('Enter')
    await palette().getByText('Buscando…').waitFor()
    assert.equal(await dialog(D).count(), 0)
  } finally {
    release()
  }
  await palette().getByText('Nada encontrado para "orcamento zzz".').waitFor()
  await page.unroute('**/api/search?*')
  await paletteField().press('Escape')
  await palette().waitFor({ state: 'detached' })
})

test('tarefa e doc criados em outro aparelho abrem pela busca, sem "não existe mais" nem "foi excluído"; "Novo doc" da paleta abre em Editar, com o foco no título', opts, async () => {
  const casa = (await api('spaces'))[0]
  const { statuses } = await space()
  await tab('Quadro').click()
  await card(B).waitFor()
  const task = await elsewhere('POST', 'tasks', { space_id: casa.id, status_id: statuses[0].id, title: 'Feita no celular' })
  await page.keyboard.press('Control+k')
  await paletteField().fill('celular')
  await paletteOption('Feita no celular').waitFor()
  await paletteField().press('Enter')
  await dialog('Feita no celular').getByLabel('Título', { exact: true }).waitFor()
  assert.ok(page.url().endsWith(`/quadro/${task.id}`))
  assert.equal(await toastText('Esta tarefa não existe mais.').count(), 0)
  await dialog('Feita no celular').getByRole('button', { name: 'Fechar' }).click()
  await card('Feita no celular').waitFor()

  await tab('Docs').click()
  await page.waitForURL((url) => url.hash.includes('/docs'))
  const doc = await elsewhere('POST', 'docs', { space_id: casa.id, title: 'Doc do celular' })
  await elsewhere('PATCH', `docs/${doc.id}`, { content: 'veio de lá', rev: 1 })
  await page.keyboard.press('Control+k')
  await paletteField().fill('doc do celular')
  await paletteOption('Doc do celular').waitFor()
  await paletteField().press('Enter')
  await page.waitForURL((url) => url.hash.endsWith(`/docs/${doc.id}`))
  await until('o texto no editor', async () => (await docText().inputValue()) === 'veio de lá')
  assert.equal(await page.getByText('Este doc foi excluído em outro aparelho.').count(), 0)
  // O editor grava: com a lista velha, ele daria o doc por excluído e se recusaria.
  await docText().fill('veio de lá e ficou')
  await until('o texto no servidor', async () => (await api(`docs/${doc.id}`)).content === 'veio de lá e ficou')

  // "Novo doc" pela paleta, com "Visualizar" como último modo: abre como o botão da aba, em Editar e com o título selecionado.
  const mode = (name: string) => page.getByRole('group', { name: 'Modo de exibição' }).getByRole('button', { name })
  await mode('Visualizar').click()
  await page.keyboard.press('Control+k')
  await paletteField().fill('novo doc')
  const [created] = await saved('POST', '/api/docs', () => paletteField().press('Enter'))
  const fresh = await created.json()
  await page.waitForURL((url) => url.hash.endsWith(`/docs/${fresh.id}`))
  await focused(page.getByLabel('Título do doc'))
  assert.equal(await mode('Editar').getAttribute('aria-pressed'), 'true')
})

test('coluna vazia sai sem pergunta e "Desfazer" a devolve no lugar em que estava; com tarefas, o aviso não oferece "Desfazer", e não some com o mouse em cima', opts, async () => {
  const names = async (): Promise<string[]> => (await space()).statuses.map((s: any) => s.name)
  const onScreen = () => page.locator('section.bd-col').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')!))
  const columnMenu = (name: string) => page.getByRole('button', { name: `Opções da coluna ${name}`, exact: true })
  await tab('Quadro').click()
  assert.deepEqual(await serverTitles('Em andamento'), [])
  await columnMenu('Em andamento').click()
  await saved('DELETE', '/api/statuses/', () => menuItem('Excluir').click())
  await noConfirm()
  assert.deepEqual(await names(), ['A fazer', 'Concluído'])
  await saved('POST', '/restore', () => toastButton('Coluna excluída').click())
  await same('as colunas na tela', onScreen, ['A fazer', 'Em andamento', 'Concluído'])
  assert.deepEqual(await names(), ['A fazer', 'Em andamento', 'Concluído'])

  // Com tarefas, a janela pergunta para onde elas vão. O "Desfazer" traria a coluna vazia: o aviso não o oferece.
  await page.getByRole('button', { name: 'Nova coluna' }).click()
  await page.getByRole('textbox', { name: 'Nome da nova coluna' }).fill('Revisão')
  await saved('POST', '/api/statuses', () => page.keyboard.press('Enter'))
  await createTask('Revisão', 'Conferir o rodapé')
  await columnMenu('Revisão').click()
  await menuItem('Excluir').click()
  const win = dialog('Excluir "Revisão"?')
  await win.getByLabel('Mover a tarefa desta coluna para').selectOption({ label: 'Em andamento' })
  await saved('DELETE', '/api/statuses/', () => win.getByRole('button', { name: 'Mover e excluir' }).click())
  const notice = page.locator('.toast', { hasText: 'Coluna excluída' })
  await notice.waitFor()
  assert.equal(await notice.getByRole('button', { name: 'Desfazer' }).count(), 0)
  assert.deepEqual(await serverTitles('Em andamento'), ['Conferir o rodapé'])
  // O aviso sem ação some sozinho em 3,5 s, mas não com o mouse em cima dele.
  await notice.hover()
  await sleep(4500)
  assert.equal(await notice.count(), 1)
  await page.mouse.move(0, 0)
  await notice.waitFor({ state: 'detached' })
})

test('"Desfazer" apertado com a Lixeira aberta tira a linha da lista; "Esvaziar lixeira" não apaga o que foi excluído em outro aparelho depois de a lista ser lida', opts, async () => {
  const was = await serverTask(E)
  await cardMenu(page, E).click()
  await saved('DELETE', `/api/tasks/${was.id}`, () => menuItem('Excluir').click())
  await openTrash()
  await trashRow(E).waitFor()
  await saved('POST', '/restore', () => toastButton('Tarefa excluída').click())
  await trashRow(E).waitFor({ state: 'detached' })
  // Fica só a coluna do cenário anterior.
  const titles = async (): Promise<string[]> => (await api('trash')).map((i: any) => i.title)
  assert.deepEqual(await titles(), ['Revisão'])

  const space_id = (await api('spaces'))[0].id
  const { statuses } = await space()
  const gone = async (title: string) => {
    const task = await elsewhere('POST', 'tasks', { space_id, status_id: statuses[0].id, title })
    await elsewhere('DELETE', `tasks/${task.id}`)
  }
  await gone('Vista na lixeira')
  // Sai e volta: a Lixeira lê a lista ao abrir.
  await spaceLink('Casa').click()
  await openTrash()
  await trashRow('Vista na lixeira').waitFor()
  await gone('Excluída depois')
  await page.getByRole('button', { name: 'Esvaziar lixeira' }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Esvaziar a lixeira?' })
  await confirm.getByText('2 itens serão apagados para sempre.').waitFor()
  await saved('DELETE', '/api/trash?until=', () => confirm.getByRole('button', { name: 'Esvaziar lixeira' }).click())
  assert.deepEqual(await titles(), ['Excluída depois'])
})
