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
import { addDays, today } from '../../src/dates.ts'

const PASSWORD = randomBytes(12).toString('hex')
/** Quanto esperar por algo na tela. O padrão é folgado; E2E_ESPERA=2500 encurta quando se procura o que quebrou. */
const WAIT = Number(process.env.E2E_ESPERA) || 10_000
const A = 'Pintar a sala'
const B = 'Comprar tinta'
/** O aviso de que há gravações esperando a conexão. */
const PENDING = /^Sem conexão\. \d+ alteraç(ão|ões) para enviar\.$/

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
  page.setDefaultTimeout(WAIT)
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
  for (const end = Date.now() + WAIT; ; await sleep(50)) {
    const value = await fn()
    if (value) return value
    assert.ok(Date.now() < end, `Esperei demais por: ${what}`)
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
  // O Esc devolve o foco ao botão no quadro seguinte da tela: quem focasse um cartão antes disso perderia o foco para o botão.
  await focused(column(col).getByRole('button', { name: 'Adicionar tarefa' }))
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
  await panel.getByText(PENDING).waitFor()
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
  const link = preview.locator('a')
  // A imagem não existe: ela dá lugar à caixa com o texto alternativo. Se o onerror tivesse sobrado, teria rodado antes.
  await preview.locator('.md-noimg').waitFor()
  assert.equal(await preview.locator('img, [onerror]').count(), 0)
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
  p.setDefaultTimeout(WAIT)
  return p
}

test('abrir sem sessão mostra a tela de senha e nunca o app vazio; senha errada marca o campo e devolve o foco', opts, async () => {
  const p = await (await browser!.newContext()).newPage()
  p.setDefaultTimeout(WAIT)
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
const filterField = () => search().getByRole('searchbox', { name: 'Filtrar tarefas' })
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
  await dialog('Mover para outro espaço').getByRole('button', { name: 'Obra' }).waitFor()
  assert.equal(await dialog('Mover para outro espaço').getByText('dependências').count(), 0, 'tarefa sem dependência: sem o aviso')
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
/** O link do espaço na barra; quando há atrasadas, o nome dele também diz quantas. */
const spaceLink = (name: string) => page.getByRole('navigation', { name: 'Espaços' }).getByRole('link', { name: new RegExp(`^${name}(\\s*\\d+ atrasadas?)?$`) })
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
  for (const label of ['Casa', 'Obra', 'Nova tarefa', 'Novo doc', 'Trocar tema', 'Atalhos']) await option(label).last().waitFor()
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
    await page.getByText(PENDING).waitFor()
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

// Fase 4 da rodada 2 (planejar no tempo). Continuam no espaço "Casa": A fazer [B, D, C, E, "Feita no celular"], Em andamento
// ["Conferir o rodapé"], Concluído [A2]. Só D tem prazo em aberto (hoje). A tela está na Lixeira.
const F = 'Comprar lixa'
const R = 'Regar as plantas'
const P = 'Passar massa'
const Q = 'Dar a primeira demão'
const LATE = 'Pagar o pintor'
const atToday = (p: Page = page) => p.waitForURL((url) => url.hash === '#/hoje')
const todayLink = () => page.locator('nav a.today-link[href="#/hoje"]')
/** Uma seção da tela Hoje, pelo título: "Atrasadas", "Hoje", "Próximos 7 dias" ou "Concluídas na semana". */
const todaySection = (p: Page, name: string) => p.locator('.today section').filter({ has: p.locator('h2', { hasText: new RegExp(`^${name}`) }) })
/** O número ao lado de "Hoje" na barra lateral; sem número, 0. */
const navCount = async (p: Page = page) => parseInt((await p.locator('.nav-count').allTextContents())[0] ?? '0')
const closePanel = async (panel: Locator) => {
  await panel.getByRole('button', { name: 'Fechar' }).click()
  await panel.waitFor({ state: 'detached' })
}
const repeatField = (panel: Locator) => panel.getByLabel('Repetir', { exact: true })
const blockerField = (panel: Locator) => panel.getByRole('combobox', { name: 'Adicionar tarefa que bloqueia esta' })
/** As opções do campo acima. Pela lista delas: o "Repetir" do painel é um select, e as opções dele têm o mesmo papel. */
const blockerOptions = (panel: Locator) => panel.getByRole('listbox', { name: 'Tarefas que podem bloquear esta' }).getByRole('option')
const boardCard = (title: string, col?: string) => (col ? column(col) : page).locator('.bd-card', { hasText: title })
/** Move pelo menu do cartão e devolve a resposta do servidor. */
async function menuMove(title: string, from: string, to: string) {
  await column(from).getByRole('button', { name: `Opções de ${title}`, exact: true }).click()
  const [response] = await saved('POST', '/move', () => menuItem(`Mover para ${to}`).click())
  return (await response.json()) as any
}

test('Hoje: a tarefa com prazo hoje aparece na seção de hoje e no contador da barra lateral; "Concluir" a tira da lista e grava a conclusão; "Desfazer" a devolve ao lugar', opts, async () => {
  await spaceLink('Casa').click()
  await card(B).waitFor()
  await page.keyboard.press('n')
  const win = dialog('Nova tarefa')
  await win.getByRole('button', { name: 'Hoje' }).click()
  await win.getByLabel('Título').fill(F)
  await win.getByLabel('Título').press('Enter')
  await boardCard(F).waitFor()
  await page.keyboard.press('Escape')
  await win.waitFor({ state: 'detached' })
  await savedCard(F).waitFor()
  const was = await serverTask(F)
  const order = await serverTitles('A fazer')
  const agenda = await api('agenda')
  assert.deepEqual(agenda.today.map((t: any) => t.title).sort(), [F, D].sort())
  const count = agenda.overdue.length + agenda.today.length
  // O contador relê a agenda quando as gravações terminam (no máximo uma leitura a cada 5 s).
  await until(`o contador ${count} ao lado de "Hoje"`, async () => (await navCount()) === count)

  await todayLink().click()
  await atToday()
  await page.getByRole('heading', { name: 'Hoje', level: 1 }).waitFor()
  assert.equal(await todayLink().getAttribute('aria-current'), 'page')
  const row = (section: string) => todaySection(page, section).locator(`[data-row="${was.id}"]`)
  await row('Hoje').getByRole('link', { name: F }).waitFor()
  await until('o título da aba com o contador', async () => (await page.title()) === `(${count}) Hoje · Projetos`)

  await saved('POST', `/api/tasks/${was.id}/move`, () => row('Hoje').getByRole('button', { name: `Concluir ${F}` }).click())
  await row('Hoje').waitFor({ state: 'detached' })
  // A lista se refaz: a tarefa passa para as concluídas, sem botão.
  await row('Concluídas na semana').waitFor()
  assert.equal(await row('Concluídas na semana').getByRole('button').count(), 0)
  assert.match((await serverTask(F)).done_at, /^\d{4}-\d\d-\d\dT/)
  await until('o contador com uma a menos', async () => (await navCount()) === count - 1)

  await saved('POST', `/api/tasks/${was.id}/move`, () => toastButton('Concluída').click())
  await row('Hoje').waitFor()
  const now = await serverTask(F)
  assert.deepEqual([now.done_at, now.status_id], [null, was.status_id])
  assert.deepEqual(await serverTitles('A fazer'), order)
  await until('o contador de volta', async () => (await navCount()) === count)
})

test('tecla H leva à tela Hoje, e a busca (Ctrl+K) tem a ação "Hoje"', opts, async () => {
  await openTrash()
  await page.keyboard.press('h')
  await atToday()
  await page.getByRole('heading', { name: 'Hoje', level: 1 }).waitFor()
  await openTrash()
  await page.keyboard.press('Control+k')
  await focused(paletteField())
  await paletteOption('Hoje').click()
  await atToday()
  await palette().waitFor({ state: 'detached' })
  await todaySection(page, 'Hoje').getByRole('link', { name: F }).waitFor()
})

test('"Repetir" fica desabilitado enquanto a tarefa não tem prazo, e o campo diz por quê', opts, async () => {
  await spaceLink('Casa').click()
  await card(C).click()
  const panel = dialog(C)
  const field = repeatField(panel)
  await field.waitFor()
  assert.equal(await field.isDisabled(), true)
  assert.equal(await field.inputValue(), '')
  // A dica está ligada ao campo: o leitor de tela a lê junto.
  assert.equal(await field.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')!)?.textContent), 'Para repetir, defina um prazo.')
  await closePanel(panel)
})

test('recorrência: concluir uma tarefa de "Toda semana" cria UMA próxima na primeira coluna não concluída, com o prazo 7 dias depois, e avisa; a concluída fica sem repetição, e reabrir e concluir de novo não cria outra', opts, async () => {
  const due = addDays(today(), 2)
  await createTask('A fazer', R)
  await savedCard(R).click()
  const panel = dialog(R)
  await saved('PATCH', '/api/tasks/', () => panel.getByLabel('Prazo', { exact: true }).fill(due))
  await saved('PATCH', '/api/tasks/', () => repeatField(panel).selectOption({ label: 'Toda semana' }))
  await closePanel(panel)
  await boardCard(R, 'A fazer').locator('.repeat-mark').waitFor()
  const first = await serverTask(R)
  assert.deepEqual([first.due_date, first.repeat], [due, 'week'])
  const copies = async () => (await space()).tasks.filter((t: any) => t.title === R)

  const moved = await menuMove(R, 'A fazer', 'Concluído')
  assert.equal(moved.next.length, 1)
  await page.locator('.toast', { hasText: 'Próxima criada para' }).waitFor()
  const { statuses } = await space()
  const open = statuses.find((s: any) => !s.done)
  const all = await copies()
  assert.equal(all.length, 2)
  const old = all.find((t: any) => t.id === first.id)
  const next = all.find((t: any) => t.id !== first.id)
  assert.equal(open.name, 'A fazer')
  assert.deepEqual([next.status_id, next.due_date, next.repeat, next.done_at], [open.id, addDays(due, 7), 'week', null])
  assert.equal((await serverTitles('A fazer')).at(-1), R)
  assert.equal(old.repeat, '')
  assert.match(old.done_at, /^\d{4}-\d\d-\d\dT/)
  // Na tela, sem recarregar: a próxima chega com o ícone, e a concluída fica sem ele.
  await boardCard(R, 'A fazer').locator('.repeat-mark').waitFor()
  await until('a concluída sem o ícone de repetição', async () => (await boardCard(R, 'Concluído').locator('.repeat-mark').count()) === 0)
  assert.equal(await boardCard(R, 'Concluído').count(), 1)

  await menuMove(R, 'Concluído', 'Em andamento')
  const again = await menuMove(R, 'Em andamento', 'Concluído')
  assert.equal(again.next, undefined)
  assert.equal((await copies()).length, 2)
})

test('dependência: "Bloqueada por" pela busca do campo põe o selo "bloqueada" no cartão; concluir a bloqueadora tira o selo; o campo não oferece o que fecharia um círculo, e o servidor recusa', opts, async () => {
  await createTask('A fazer', P)
  await createTask('A fazer', Q)
  const [p, q] = [await serverTask(P), await serverTask(Q)]
  await savedCard(Q).click()
  let panel = dialog(Q)
  // Parte do nome basta: só "Passar massa" casa.
  await blockerField(panel).fill('massa')
  await blockerOptions(panel).filter({ hasText: P }).waitFor()
  await saved('PATCH', `/api/tasks/${q.id}`, () => blockerField(panel).press('Enter'))
  await panel.getByRole('list', { name: 'Bloqueada por', exact: true }).getByRole('link', { name: P }).waitFor()
  assert.equal(await blockerField(panel).inputValue(), '')
  assert.deepEqual((await serverTask(Q)).blocked_by, [p.id])
  await closePanel(panel)
  const badge = boardCard(Q).locator('.blocked-badge', { hasText: 'bloqueada' })
  await badge.waitFor()

  await menuMove(P, 'A fazer', 'Concluído')
  await badge.waitFor({ state: 'detached' })

  // Do outro lado: P bloqueia Q, então Q não pode bloquear P.
  await column('Concluído').getByRole('button', { name: P, exact: true }).click()
  panel = dialog(P)
  await panel.getByRole('list', { name: 'Bloqueia', exact: true }).getByRole('link', { name: Q }).waitFor()
  // O campo acha outra tarefa, sem o acento. Clicar na opção acrescenta (o foco não sai do campo, senão a lista fecharia
  // antes de o clique chegar); o X tira, e o "Desfazer" do aviso devolve.
  const e = await serverTask(E)
  await blockerField(panel).fill('rodape')
  await saved('PATCH', `/api/tasks/${p.id}`, () => blockerOptions(panel).filter({ hasText: E }).click())
  const mine = panel.getByRole('list', { name: 'Bloqueada por', exact: true })
  await mine.getByRole('link', { name: E }).waitFor()
  await focused(blockerField(panel))
  // Uma segunda, pelo teclado. Ao remover, o foco não cai no começo da página: vai para o X da vizinha e, sem vizinha,
  // para a seção.
  await blockerField(panel).fill('orcamento')
  await blockerOptions(panel).filter({ hasText: D }).waitFor()
  await saved('PATCH', `/api/tasks/${p.id}`, () => blockerField(panel).press('Enter'))
  await saved('PATCH', `/api/tasks/${p.id}`, () => panel.getByRole('button', { name: `Remover ${D}` }).click())
  await focused(panel.getByRole('button', { name: `Remover ${E}` }))
  await saved('PATCH', `/api/tasks/${p.id}`, () => panel.getByRole('button', { name: `Remover ${E}` }).click())
  await mine.waitFor({ state: 'detached' })
  await focused(panel.locator('.tp-deps-box'))
  assert.deepEqual((await serverTask(P)).blocked_by, [])
  // Com uma janela aberta os avisos têm uma cópia dentro dela: é a que está por cima. O último aviso é o da última removida.
  await saved('PATCH', `/api/tasks/${p.id}`, () => panel.locator('.toast', { hasText: 'Dependência removida' }).last().getByRole('button', { name: 'Desfazer' }).click())
  await mine.getByRole('link', { name: E }).waitFor()
  await blockerField(panel).fill('demao')
  await panel.getByText('Nenhuma tarefa disponível com esse nome.').waitFor()
  assert.equal(await blockerOptions(panel).count(), 0)
  // Esc limpa o campo e o painel continua aberto.
  await blockerField(panel).press('Escape')
  assert.equal(await blockerField(panel).inputValue(), '')
  assert.ok(await panel.isVisible())
  assert.equal((await elsewhere('PATCH', `tasks/${p.id}`, { blocked_by: [q.id] })).error, 'Isso criaria um círculo de dependências.')
  assert.deepEqual((await serverTask(P)).blocked_by, [e.id])
  await closePanel(panel)
})

test('campo "Bloqueada por": a opção marcada pelas setas rola para dentro da vista', opts, async () => {
  // Janela baixa, como o celular com o teclado aberto: a lista de opções não cabe inteira abaixo do campo.
  await page.setViewportSize({ width: 1280, height: 360 })
  try {
    await savedCard(Q).click()
    const panel = dialog(Q)
    await blockerField(panel).fill('a')
    await until('várias opções', async () => (await blockerOptions(panel).count()) >= 5)
    const last = blockerOptions(panel).last()
    /** O alto e o pé da opção estão na tela, sem nada por cima? */
    const inView = () => last.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)))
    })
    assert.equal(await inView(), false, 'a última opção nasce fora da vista')
    await blockerField(panel).press('ArrowUp') // da primeira, para cima, dá a volta até a última
    assert.equal(await last.getAttribute('aria-selected'), 'true')
    await until('a opção marcada à vista', inView)
    await blockerField(panel).press('Escape')
    await closePanel(panel)
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 })
  }
})

test('Gantt: a dependência é uma linha entre as duas barras; com a bloqueada começando antes de a bloqueadora terminar, a linha e o nome dizem "conflito"', opts, async () => {
  // Bloqueadora concluída não dá conflito: P volta a ficar em aberto.
  await menuMove(P, 'Concluído', 'A fazer')
  const [p, q] = [await serverTask(P), await serverTask(Q)]
  const day = today()
  // As datas chegam por fora, e a tela é recarregada para lê-las.
  await elsewhere('PATCH', `tasks/${p.id}`, { start_date: day, due_date: addDays(day, 2) })
  await elsewhere('PATCH', `tasks/${q.id}`, { start_date: addDays(day, 4), due_date: addDays(day, 6) })
  await tab('Gantt').click()
  await page.reload()
  const bar = page.getByRole('list', { name: 'Tarefas com data' }).getByRole('button', { name: new RegExp(`^${Q}, `) })
  const links = page.locator('svg.gantt-links path')
  const clash = page.locator('svg.gantt-links path.clash')
  const word = page.locator('.gantt-name', { hasText: Q }).locator('.gantt-late', { hasText: 'conflito' })
  await bar.waitFor()
  await until('uma linha de dependência no desenho', async () => (await links.count()) === 1)
  assert.match((await links.getAttribute('d'))!, /^M[\d.]+ [\d.]+H/)
  assert.equal(await clash.count(), 0)
  assert.equal(await word.count(), 0)
  assert.match((await bar.getAttribute('aria-label'))!, new RegExp(`Bloqueada por ${P}`))

  await elsewhere('PATCH', `tasks/${q.id}`, { start_date: addDays(day, 1) })
  await page.reload()
  await clash.waitFor({ state: 'attached' })
  assert.equal(await links.count(), 1)
  await word.waitFor()
  assert.equal(await word.getAttribute('title'), `começa antes de ${P} terminar`)
  assert.match((await bar.getAttribute('aria-label'))!, new RegExp(`Conflito: começa antes de ${P} terminar`))
})

test('painel: o "conflito" some quando a própria tarefa é concluída, como no Gantt e no quadro; "Mover para outro espaço…" avisa que as dependências serão removidas', opts, async () => {
  await tab('Quadro').click()
  const conflict = (panel: Locator) => panel.locator('.tp-conflict', { hasText: `começa antes de ${P} terminar` })
  await savedCard(Q).click()
  await conflict(dialog(Q)).waitFor()
  await closePanel(dialog(Q))
  await menuMove(Q, 'A fazer', 'Concluído')
  await column('Concluído').getByRole('button', { name: Q, exact: true }).click()
  await dialog(Q).getByRole('list', { name: 'Bloqueada por', exact: true }).getByRole('link', { name: P }).waitFor()
  assert.equal(await conflict(dialog(Q)).count(), 0)
  await closePanel(dialog(Q))
  await menuMove(Q, 'Concluído', 'A fazer')

  await cardMenu(page, Q).click()
  await menuItem('Mover para outro espaço…').click()
  const win = dialog('Mover para outro espaço')
  await win.getByText('As dependências dela neste espaço serão removidas.').waitFor()
  await page.keyboard.press('Escape')
  await win.waitFor({ state: 'detached' })
})

test('lembrete do dia: numa janela nova, com tarefa atrasada, aparece "… · Ver", que leva à tela Hoje; aberto de novo no mesmo dia, não repete', opts, async () => {
  const { statuses } = await space()
  await elsewhere('POST', 'tasks', { space_id: statuses[0].space_id, status_id: statuses[0].id, title: LATE, due_date: addDays(today(), -1) })
  const agenda = await api('agenda')
  assert.deepEqual(agenda.overdue.map((t: any) => t.title), [LATE])
  // Janela nova = aparelho que ainda não avisou hoje (nada guardado nele).
  const p = await sameSession()
  try {
    await p.goto(base)
    const notice = p.locator('.toast', { hasText: `1 atrasada e ${agenda.today.length} para hoje` })
    await notice.waitFor()
    await notice.getByRole('button', { name: 'Ver' }).click()
    await atToday(p)
    await todaySection(p, 'Atrasadas').getByRole('link', { name: LATE }).waitFor()
    await todaySection(p, 'Atrasadas').getByText('Atrasada · Ontem').waitFor()

    const again = await p.context().newPage()
    again.setDefaultTimeout(WAIT)
    await again.goto(base)
    // O número na barra lateral prova que a agenda já foi lida: é nessa leitura que o lembrete sairia.
    await until('o contador na barra lateral', async () => (await navCount(again)) === 1 + agenda.today.length)
    assert.equal(await again.locator('.toast').count(), 0)
    assert.equal(await again.evaluate(() => localStorage.getItem('lembrete')), today())
  } finally {
    await p.context().close()
  }
})

// Fase 5 da rodada 2 (anexos, instalar e abrir sem conexão). Continuam no espaço "Casa", no quadro. Os cenários que
// cortam a conexão para recarregar, ou que mexem no relógio, abrem janela própria: a principal nunca fica sem conexão.
const G = 'Fotografar a parede'
// PNG de 1x1 de verdade: o servidor decide o tipo pelos primeiros bytes, e a miniatura só carrega se o navegador o decodificar.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const TXT = Buffer.from('Parede norte: 3,20 m\nParede sul: 2,85 m\n')
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss = 1</script></svg>')
/** A resposta crua do servidor a um GET (cabeçalhos e bytes), lida por fora do navegador. */
const raw = (path: string) => fetch(`${base}${path}`, { headers: { cookie } })
const bytes = async (res: Response) => Buffer.from(await res.arrayBuffer())
const taskFiles = (id: number) => api(`files?kind=task&id=${id}`) as Promise<any[]>
/** O campo de arquivo (escondido) atrás do botão "Anexar arquivo" do painel. */
const attachInput = (panel: Locator) => panel.locator('.tp-files input[type=file]')
const fileNames = (panel: Locator) => panel.locator('.file-row .file-name').allInnerTexts()
const fileToast = (panel: Locator, text: string) => panel.locator('.toast', { hasText: text }).last()
const shownImage = (img: Locator) => until(`a imagem carregada em ${img}`, () => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
const clip = (label: string) => boardCard(G).getByRole('img', { name: label, exact: true })
async function openPanel(title: string) {
  await savedCard(title).click()
  await dialog(title).getByRole('heading', { name: 'Anexos' }).waitFor()
  return dialog(title)
}

test('anexos: PNG e .txt pelo botão do painel entram na lista, a imagem com miniatura; o cartão mostra o clipe com 2; o .txt baixa com os mesmos bytes, como download', opts, async () => {
  await tab('Quadro').click()
  await createTask('A fazer', G)
  const { id } = await serverTask(G)
  const panel = await openPanel(G)
  await attachInput(panel).setInputFiles([
    { name: 'parede.png', mimeType: 'image/png', buffer: PNG },
    { name: 'medidas.txt', mimeType: 'text/plain', buffer: TXT },
  ])
  await same('os anexos na lista', () => fileNames(panel), ['parede.png', 'medidas.txt'])
  const thumb = panel.getByRole('link', { name: 'Abrir parede.png' }).locator('img.file-thumb')
  await thumb.scrollIntoViewIfNeeded()
  await shownImage(thumb)
  // O .txt não tem miniatura: nada que não seja imagem é pedido como imagem. O nome dele baixa o arquivo.
  assert.equal(await panel.locator('.file-row', { hasText: 'medidas.txt' }).locator('img').count(), 0)
  assert.equal(await panel.locator('a.tp-file-link', { hasText: 'medidas.txt' }).getAttribute('download'), 'medidas.txt')
  await closePanel(panel)
  await clip('2 anexos').waitFor()

  const [png, txt] = await taskFiles(id)
  assert.deepEqual([png.name, png.type, txt.name, txt.type], ['parede.png', 'image/png', 'medidas.txt', 'application/octet-stream'])
  assert.equal((await serverTask(G)).files, 2)
  const download = await raw(`/api/files/${txt.id}`)
  assert.equal(download.headers.get('content-disposition'), "attachment; filename*=UTF-8''medidas.txt")
  assert.deepEqual(await bytes(download), TXT)
  const image = await raw(`/api/files/${png.id}`)
  assert.match(image.headers.get('content-disposition')!, /^inline;/)
  assert.deepEqual(await bytes(image), PNG)
})

test('anexos: SVG com <script> volta do servidor como download que não roda (octet-stream, attachment, CSP sandbox, nosniff); arquivo acima de 10 MB é recusado com aviso na tela e nada é criado', opts, async () => {
  const { id } = await serverTask(G)
  const panel = await openPanel(G)
  await attachInput(panel).setInputFiles({ name: 'planta.svg', mimeType: 'image/svg+xml', buffer: SVG })
  const row = panel.locator('.file-row', { hasText: 'planta.svg' })
  await row.waitFor()
  // Na lista ele é um arquivo qualquer: sem miniatura e sem link de abrir em outra aba.
  assert.equal(await row.locator('img, a[target]').count(), 0)
  const svg = (await taskFiles(id)).find((f) => f.name === 'planta.svg')
  const res = await raw(`/api/files/${svg.id}`)
  assert.equal(res.headers.get('content-type'), 'application/octet-stream')
  assert.match(res.headers.get('content-disposition')!, /^attachment;/)
  assert.match(res.headers.get('content-security-policy')!, /\bsandbox\b/)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(await bytes(res), SVG)

  // Um byte acima do limite. Nenhum envio sai do navegador.
  const sent: string[] = []
  const watch = (r: { method(): string; url(): string }) => void (r.method() === 'POST' && r.url().includes('/api/files') && sent.push(r.url()))
  page.on('request', watch)
  await attachInput(panel).setInputFiles({ name: 'grande.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) })
  await fileToast(panel, 'O arquivo passa de 10 MB.').waitFor()
  await panel.locator('.tp-sending p').waitFor({ state: 'detached' })
  page.off('request', watch)
  assert.deepEqual(sent, [])
  assert.deepEqual(await fileNames(panel), ['parede.png', 'medidas.txt', 'planta.svg'])
  assert.deepEqual((await taskFiles(id)).map((f) => f.name), ['parede.png', 'medidas.txt', 'planta.svg'])
  await fileToast(panel, 'O arquivo passa de 10 MB.').getByRole('button', { name: 'Dispensar' }).click()
  await closePanel(panel)
})

test('anexos: remover não pede confirmação e tira a linha, com o foco no X da vizinha; "Desfazer" a devolve no lugar em que estava', opts, async () => {
  const { id } = await serverTask(G)
  const panel = await openPanel(G)
  await same('os três anexos', () => fileNames(panel), ['parede.png', 'medidas.txt', 'planta.svg'])
  await saved('DELETE', '/api/files/', () => panel.getByRole('button', { name: 'Remover medidas.txt' }).click())
  await same('a lista sem o removido', () => fileNames(panel), ['parede.png', 'planta.svg'])
  await noConfirm()
  await focused(panel.getByRole('button', { name: 'Remover planta.svg' }))
  assert.deepEqual((await taskFiles(id)).map((f) => f.name), ['parede.png', 'planta.svg'])
  await saved('POST', '/restore', () => fileToast(panel, 'Anexo removido').getByRole('button', { name: 'Desfazer' }).click())
  await same('a linha de volta', () => fileNames(panel), ['parede.png', 'medidas.txt', 'planta.svg'])
  assert.deepEqual((await taskFiles(id)).map((f) => f.name), ['parede.png', 'medidas.txt', 'planta.svg'])
  await closePanel(panel)
  await clip('3 anexos').waitFor()
})

test('anexos e lixeira: a tarefa excluída e restaurada pela Lixeira volta com os anexos; excluída de vez, o arquivo deixa de existir (404)', opts, async () => {
  const { id } = await serverTask(G)
  const [png] = await taskFiles(id)
  const remove = async () => {
    await cardMenu(page, G).click()
    await saved('DELETE', `/api/tasks/${id}`, () => menuItem('Excluir').click())
    await openTrash()
    await trashRow(G).waitFor()
  }
  await remove()
  await saved('POST', '/restore', () => page.getByRole('button', { name: `Restaurar: ${G}` }).click())
  await trashRow(G).waitFor({ state: 'detached' })
  // "Abrir", no aviso, leva ao painel da tarefa restaurada: os três anexos estão lá, e a imagem ainda carrega.
  await toastButton('Tarefa restaurada', 'Abrir').click()
  const panel = dialog(G)
  await same('os anexos da tarefa restaurada', () => fileNames(panel), ['parede.png', 'medidas.txt', 'planta.svg'])
  await shownImage(panel.locator('img.file-thumb'))
  await closePanel(panel)
  await clip('3 anexos').waitFor()
  assert.deepEqual(await bytes(await raw(`/api/files/${png.id}`)), PNG)

  await remove()
  await page.getByRole('button', { name: `Excluir de vez: ${G}` }).click()
  const confirm = page.getByRole('alertdialog', { name: `Excluir "${G}" de vez?` })
  await saved('DELETE', '/api/trash/', () => confirm.getByRole('button', { name: 'Excluir de vez' }).click())
  await trashRow(G).waitFor({ state: 'detached' })
  const gone = await raw(`/api/files/${png.id}`)
  assert.equal(gone.status, 404)
  assert.equal((await gone.json()).error, 'Este anexo não existe mais.')
  assert.deepEqual(await taskFiles(id), [])
})

test('doc: o botão "Imagem" põe "![nome](/api/files/N)" no texto e a imagem aparece na leitura; arquivo com nome malicioso não vira link perigoso', opts, async () => {
  // Um nome que tenta fechar o texto do link e abrir outro, com endereço javascript:.
  const EVIL = 'a](javascript:window.__xss=1)[b'
  const imageInput = page.locator('input[type=file][aria-label="Imagem"]')
  const marks = async () => (await docText().inputValue()).match(/\]\(\/api\/files\/\d+\)/g) ?? []
  await spaceLink('Casa').click()
  await tab('Docs').click()
  const [created] = await saved('POST', '/api/docs', () => page.getByRole('button', { name: 'Novo doc' }).click())
  const doc = await created.json()
  await page.getByLabel('Título do doc').fill('Fotos da obra')
  await docText().click()
  await imageInput.setInputFiles({ name: 'planta.png', mimeType: 'image/png', buffer: PNG })
  const first = await until('a imagem no texto', async () => (await docText().inputValue()).match(/^!\[planta\.png\]\((\/api\/files\/\d+)\)$/))
  assert.deepEqual(await bytes(await raw(first[1]!)), PNG)

  // O cursor vai para o fim, numa linha nova. A segunda imagem entra pelo botão; o .txt, solto sobre o texto.
  await docText().fill(`${first[0]}\n\n`)
  await imageInput.setInputFiles({ name: `${EVIL}.png`, mimeType: 'image/png', buffer: PNG })
  await until('a segunda imagem no texto', async () => (await marks()).length === 2)
  await docText().press('Enter')
  await docText().evaluate((el, name) => {
    const data = new DataTransfer()
    data.items.add(new File(['oi'], name, { type: 'text/plain' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  }, `${EVIL}.txt`)
  await until('o link do .txt no texto', async () => (await marks()).length === 3)
  const text = await docText().inputValue()
  assert.equal(text.includes('Enviando'), false)
  await until('o doc salvo com os três', async () => (await api(`docs/${doc.id}`)).content === text)

  const mode = (name: string) => page.getByRole('group', { name: 'Modo de exibição' }).getByRole('button', { name })
  await mode('Visualizar').click()
  const preview = page.getByRole('region', { name: 'Visualização' })
  const images = preview.locator('img')
  await until('as duas imagens na leitura', async () => (await images.count()) === 2)
  for (const img of await images.all()) {
    await shownImage(img)
    assert.match((await img.getAttribute('src'))!, /^\/api\/files\/\d+$/)
  }
  // O nome malicioso é só texto: o alternativo da imagem e o texto do link. O único link é o do anexo, e nada rodou.
  assert.deepEqual(await images.evaluateAll((list) => list.map((el) => el.getAttribute('alt'))), ['planta.png', `${EVIL}.png`])
  assert.equal(await preview.locator('.md-noimg').count(), 0)
  assert.deepEqual(await preview.locator('a').allInnerTexts(), [`${EVIL}.txt`])
  assert.match((await preview.locator('a').getAttribute('href'))!, /^\/api\/files\/\d+$/)
  assert.equal(await preview.locator('[href^="javascript" i], [src^="javascript" i]').count(), 0)
  assert.equal(await page.evaluate('window.__xss'), undefined)
  await mode('Editar').click()
})

test('casca: o manifest, os ícones e o sw.js saem com o tipo certo; o service worker fica ativo, guarda a página com o script, o CSS e as fontes, e nada de /api/', opts, async () => {
  const manifest = await raw('/manifest.webmanifest')
  assert.equal(manifest.headers.get('content-type'), 'application/manifest+json')
  const { name, display, start_url, icons } = (await manifest.json()) as any
  assert.deepEqual([name, display, start_url, icons.length], ['Projetos', 'standalone', '/', 3])
  for (const { src, sizes } of [...icons, { src: '/icons/apple-touch-icon-180.png', sizes: '180x180' }]) {
    const res = await raw(src)
    assert.equal(res.headers.get('content-type'), 'image/png', src)
    const data = await bytes(res)
    assert.equal(data.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n', src)
    // A largura e a altura estão no começo do arquivo (bloco IHDR).
    assert.equal(`${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`, sizes, src)
  }
  const sw = await raw('/sw.js')
  assert.match(sw.headers.get('content-type')!, /^text\/javascript/)
  assert.equal(sw.headers.get('cache-control'), 'no-cache')
  assert.equal(await page.locator('link[rel="manifest"]').getAttribute('href'), '/manifest.webmanifest')

  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL), `${base}/sw.js`)
  await until('o service worker no comando da página', () => page.evaluate(() => navigator.serviceWorker.controller?.state === 'activated'))
  const kept = await page.evaluate(async () => (await (await caches.open('casca-v1')).keys()).map((r) => new URL(r.url).pathname))
  const script = await page.evaluate(() => document.querySelector('script[type="module"][src]')!.getAttribute('src')!)
  for (const path of ['/', script, '/manifest.webmanifest', '/icons/icon-192.png']) assert.ok(kept.includes(path), `falta ${path} em ${kept}`)
  assert.equal(kept.filter((p) => p.endsWith('.css')).length, 1)
  assert.equal(kept.filter((p) => p.endsWith('.woff2')).length, 2)
  assert.deepEqual(kept.filter((p) => p.startsWith('/api/')), [])
})

/**
 * Janela própria, com a mesma sessão, depois de uma visita normal ao quadro do espaço "Casa": o service worker está
 * ativo, e a casca e a leitura do espaço já estão guardadas no aparelho. É o ponto de partida de quem vai ficar sem conexão.
 */
async function visited() {
  const p = await sameSession()
  p.on('dialog', (d) => void d.accept())
  const { id } = (await api('spaces'))[0]
  await p.goto(`${base}/#/e/${id}/quadro`)
  await p.locator('.bd-card').first().waitFor()
  await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
  await until('a casca e o espaço guardados no aparelho', () => guarded(p, `/api/spaces/${id}`, '"tasks"'))
  return p
}
/** A leitura de `path` guardada no aparelho tem `text`, e a página da casca também está guardada? */
const guarded = (p: Page, path: string, text: string) =>
  p.evaluate(async ([path, text]) => {
    const reads = (await caches.keys()).find((n) => n.startsWith('leituras:'))
    const kept = reads && (await (await caches.open(reads)).match(path!))
    return !!kept && (await kept.text()).includes(text!) && !!(await (await caches.open('casca-v1')).match('/'))
  }, [path, text])
/** Derruba o servidor de verdade (toda conexão é fechada ao chegar) ou o traz de volta. */
let down = false
server.on('connection', (socket) => void (down && socket.destroy()))
function serverDown(on: boolean) {
  down = on
  if (on) server.closeAllConnections()
}
const titlesOf = (p: Page) => p.locator('[aria-roledescription="cartão"]').allInnerTexts()
const offlineNote = (p: Page, text: string | RegExp = 'Sem conexão') => p.locator('.save-state.offline', { hasText: text }).first()
/** Nem a página nem o service worker alcançam o servidor (o segundo endereço não está guardado: o worker o pediria à rede). */
const cutOff = async (p: Page) =>
  assert.deepEqual(await p.evaluate(() => Promise.all(['/api/spaces', '/theme.js?agora'].map((u) => fetch(u).then(() => 'veio', () => 'sem rede')))), ['sem rede', 'sem rede'])

test('abrir sem conexão: depois de uma visita, recarregar sem rede abre o app com o quadro guardado e o aviso "Sem conexão"; um doc nunca aberto neste aparelho diz isso em vez de carregar para sempre, e abre sozinho quando a conexão volta', opts, async () => {
  const NEVER = 'Lista de compras'
  const { statuses } = await space()
  const never = await elsewhere('POST', 'docs', { space_id: statuses[0].space_id, title: NEVER, content: 'Rolo, bandeja e fita.' })
  const p = await visited()
  try {
    // O app copia os docs para o aparelho sozinho. Aqui a cópia deste é apagada, como se não tivesse dado tempo.
    const path = `/api/docs/${never.id}`
    await p.evaluate(() => dispatchEvent(new Event('focus')))
    await until('a cópia automática do doc', () => guarded(p, path, 'bandeja'))
    await p.evaluate(async (path) => {
      for (const name of await caches.keys()) await (await caches.open(name)).delete(path)
    }, path)
    const before = await titlesOf(p)
    assert.ok(before.length > 3)
    await p.context().setOffline(true)
    await p.reload()
    await p.getByRole('heading', { name: 'Casa', level: 1 }).waitFor()
    await until('os mesmos cartões de antes', async () => (await titlesOf(p)).join('|') === before.join('|'))
    await offlineNote(p).waitFor()
    await cutOff(p)

    await p.getByRole('navigation', { name: 'Seções do espaço' }).getByRole('link', { name: 'Docs' }).click()
    await p.getByRole('navigation', { name: 'Docs' }).getByRole('link', { name: NEVER }).click()
    await p.getByText('Este doc ainda não foi aberto neste aparelho. Ele aparece quando a conexão voltar.').waitFor()
    await p.getByRole('button', { name: 'Tentar de novo' }).waitFor()
    assert.equal(await p.getByText('Carregando…').count(), 0)
    await p.context().setOffline(false)
    const article = p.getByRole('article', { name: NEVER })
    await until('o doc aberto com o texto', () => article.evaluate((el) => `${el.querySelector('textarea')?.value} ${el.textContent}`.includes('Rolo, bandeja e fita.')).catch(() => false))
    assert.equal(await p.getByText('Este doc ainda não foi aberto neste aparelho.').count(), 0)
  } finally {
    await p.context().setOffline(false)
    await p.context().close()
  }
})

test('editar sem conexão e recarregar ainda sem conexão: a edição continua na tela; quando a conexão volta, chega ao servidor', opts, async () => {
  const WAS = 'Trocar a fita'
  const NOW = 'Trocar a fita crepe'
  const { statuses } = await space()
  const task = await elsewhere('POST', 'tasks', { space_id: statuses[0].space_id, status_id: statuses[0].id, title: WAS })
  const p = await visited()
  const shown = (title: string) => p.locator('.bd-card', { hasText: title })
  // Lido direto do banco: com o servidor derrubado, o teste também não fala com ele.
  const inDb = () => (db.prepare('SELECT title FROM tasks WHERE id = ?').get(task.id) as { title: string }).title
  try {
    // O "sem conexão" do navegador de teste tem um furo: ao recarregar, a página que sai recebe um evento "online"
    // falso, o app reenvia a fila na hora e o pedido (fetch com keepalive) chega ao servidor. Rede caída de verdade
    // não entrega nada: por isso o servidor também cai.
    serverDown(true)
    await p.context().setOffline(true)
    await p.getByRole('button', { name: WAS, exact: true }).click()
    const panel = p.getByRole('dialog', { name: WAS })
    const field = panel.getByLabel('Título', { exact: true })
    await field.fill(NOW)
    await field.press('Enter')
    await panel.getByText(PENDING).waitFor()
    await panel.getByRole('button', { name: 'Fechar' }).click()
    // O que a tela mostra é guardado no aparelho por trás: quem recarrega um instante antes de isso terminar não conta.
    await until('a edição guardada no aparelho', () => guarded(p, `/api/spaces/${task.space_id}`, `"${NOW}"`))
    await p.reload()
    await shown(NOW).waitFor()
    await cutOff(p)
    assert.equal(await p.getByRole('button', { name: WAS, exact: true }).count(), 0)
    await offlineNote(p, PENDING).waitFor()
    assert.equal(inDb(), WAS)
  } finally {
    serverDown(false)
    await p.context().setOffline(false)
  }
  try {
    await until('o título novo no servidor', () => serverTask(NOW))
    assert.equal(await serverTask(WAS), undefined)
    await p.locator('.save-state.offline').waitFor({ state: 'detached' })
    await shown(NOW).waitFor()
  } finally {
    await p.context().close()
  }
})

test('nova versão: quando o servidor passa a entregar um HTML que cita outro script principal, aparece "Nova versão disponível" com "Recarregar"; o aviso não some sozinho nem recarrega por conta própria', opts, async () => {
  const p = await sameSession()
  try {
    // Relógio do Playwright: o app olha a versão a cada 60 s, e o teste não espera um minuto.
    await p.clock.install()
    await p.goto(base)
    await p.locator('.bd-card').first().waitFor()
    // Só depois de o service worker instalar: ele também lê "/", e precisa guardar a página de verdade.
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
    const html = await (await raw('/')).text()
    const next = html.replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-outraversao.js')
    assert.notEqual(next, html)
    const notice = p.locator('.toast', { hasText: 'Nova versão disponível' })
    // Controle: com o servidor na mesma versão, um minuto passa e nada aparece.
    const [control] = await Promise.all([p.waitForResponse((r) => r.url() === `${base}/` && r.request().resourceType() === 'fetch'), p.clock.fastForward(61_000)])
    assert.equal(await control.text(), html)
    assert.equal(await notice.count(), 0)
    // Só a olhada do app (fetch) recebe o HTML novo: a navegação e o service worker continuam vendo o servidor de verdade.
    await p.context().route(`${base}/`, (r) => (r.request().resourceType() === 'fetch' ? r.fulfill({ contentType: 'text/html', body: next }) : r.fallback()))
    await p.evaluate(() => void ((window as any).__mesmaPagina = true))
    await p.clock.fastForward(61_000)
    await notice.getByRole('button', { name: 'Recarregar' }).waitFor()
    await p.clock.fastForward(300_000)
    assert.equal(await notice.count(), 1)
    assert.ok(await notice.isVisible())
    assert.equal(await p.evaluate(() => (window as any).__mesmaPagina), true)
    await p.context().unroute(`${base}/`)
    await Promise.all([p.waitForEvent('load'), notice.getByRole('button', { name: 'Recarregar' }).click()])
    await p.locator('.bd-card').first().waitFor()
    assert.equal(await p.evaluate(() => (window as any).__mesmaPagina), undefined)
    assert.equal(await notice.count(), 0)
  } finally {
    await p.context().close()
  }
})

test('"Sair" sem conexão pergunta antes de sair; "Cancelar" deixa o app como estava, e a sessão continua valendo', opts, async () => {
  const p = await visited()
  try {
    const before = await titlesOf(p)
    await p.context().setOffline(true)
    await p.getByRole('button', { name: 'Sair' }).click()
    const ask = p.getByRole('alertdialog', { name: 'Sair sem conexão?' })
    await ask.getByText('Para entrar de novo é preciso conexão.').waitFor()
    await ask.getByRole('button', { name: 'Sair mesmo assim' }).waitFor()
    await ask.getByRole('button', { name: 'Cancelar' }).click()
    await ask.waitFor({ state: 'detached' })
    assert.equal(await p.getByLabel('Senha').count(), 0)
    assert.deepEqual(await titlesOf(p), before)
  } finally {
    await p.context().setOffline(false)
    await p.context().close()
  }
  assert.ok(Array.isArray(await api('spaces')))
})

test('mudança feita em outro aparelho aparece na tela quando o foco volta, sem recarregar a página', opts, async () => {
  const NEW = 'Comprada no celular'
  await spaceLink('Casa').click()
  await tab('Quadro').click()
  await card(B).waitFor()
  await page.evaluate(() => void ((window as any).__mesmaPagina = true))
  const { statuses } = await space()
  await elsewhere('POST', 'tasks', { space_id: statuses[0].space_id, status_id: statuses[0].id, title: NEW })
  assert.equal(await card(NEW).count(), 0)
  // A volta do foco relê o que está aberto, no máximo uma vez a cada 5 s: o evento é repetido até valer.
  await until('a tarefa nova na tela', async () => {
    await page.evaluate(() => void window.dispatchEvent(new Event('focus')))
    return card(NEW).count()
  })
  assert.equal(await page.evaluate(() => (window as any).__mesmaPagina), true)
})

// Correções da revisão da fase 5. Cada cenário monta o que precisa: só contam com a sessão e com o espaço "Casa".

test('doc: duas imagens de mesmo nome soltas uma depois da outra, a segunda pronta antes: cada uma fica onde foi solta', opts, async () => {
  await spaceLink('Casa').click()
  await tab('Docs').click()
  const [created] = await saved('POST', '/api/docs', () => page.getByRole('button', { name: 'Novo doc' }).click())
  const doc = await created.json()
  await page.getByLabel('Título do doc').fill('Passo a passo')
  await docText().fill('Passo 1: \nPasso 2: ')
  /** Solta no ponto `at` do texto uma captura chamada image.png, com `extra` bytes a mais: o tamanho diz qual é qual. */
  const drop = (at: number, extra: number) =>
    docText().evaluate((el: HTMLTextAreaElement, [at, png, extra]) => {
      el.focus()
      el.setSelectionRange(at, at)
      const data = new DataTransfer()
      data.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0)), new Uint8Array(extra)], 'image.png', { type: 'image/png' }))
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
    }, [at, PNG.toString('base64'), extra] as const)
  // O primeiro envio fica preso no caminho até o segundo terminar.
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  let sent = 0
  const isUpload = (url: URL) => url.pathname === '/api/files'
  await page.route(isUpload, async (route) => {
    if (route.request().method() === 'POST' && sent++ === 0) await held
    await route.continue()
  })
  try {
    await drop('Passo 1: '.length, 0)
    await until('o marcador do primeiro envio', async () => (await docText().inputValue()).includes('Enviando'))
    await drop((await docText().inputValue()).length, 1)
    await until('a segunda imagem pronta, com a primeira ainda subindo', async () => /Enviando[^]*\/api\/files\/\d+/.test(await docText().inputValue()))
    release()
    const text = await until('as duas imagens no texto', async () =>
      (await docText().inputValue()).match(/^Passo 1: !\[image\.png\]\(\/api\/files\/(\d+)\)\nPasso 2: !\[image\.png\]\(\/api\/files\/(\d+)\)$/))
    const size = Object.fromEntries(((await api(`files?kind=doc&id=${doc.id}`)) as any[]).map((f) => [f.id, f.size]))
    assert.deepEqual([size[text[1]!], size[text[2]!]], [PNG.length, PNG.length + 1])
    await until('o doc salvo com as duas', async () => (await api(`docs/${doc.id}`)).content === text[0])
  } finally {
    release()
    await page.unroute(isUpload)
  }
})

test('arquivo solto fora de um campo que o aceita não é aberto pelo navegador no lugar do app; texto arrastado e o campo do doc seguem como antes', opts, async () => {
  await docText().waitFor()
  /**
   * Dispara o evento como o navegador faria e diz se o padrão foi cancelado, e que efeitos (dropEffect) foram pedidos.
   * O navegador só guarda o efeito num arraste de verdade; aqui cada pedido é anotado.
   */
  const fire = (selector: string, type: string, file: boolean) =>
    page.evaluate(([selector, type, file]) => {
      const data = new DataTransfer()
      if (file) data.items.add(new File(['oi'], 'solto.txt', { type: 'text/plain' }))
      else data.setData('text/plain', 'texto arrastado')
      const asked: string[] = []
      Object.defineProperty(data, 'dropEffect', { set: (effect: string) => void asked.push(effect) })
      const e = new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })
      document.querySelector(selector)!.dispatchEvent(e)
      return [e.defaultPrevented ? 'cancelado' : 'padrão', ...asked].join(' ')
    }, [selector, type, file] as const)
  // A barra do topo, a barra lateral e a página inteira: nenhuma delas recebe arquivo.
  for (const selector of ['header.topbar', 'nav[aria-label="Espaços"]', 'body']) {
    assert.equal(await fire(selector, 'dragover', true), 'cancelado none', selector)
    assert.equal(await fire(selector, 'drop', true), 'cancelado none', selector)
    assert.equal(await fire(selector, 'dragover', false), 'padrão', `texto arrastado sobre ${selector}`)
  }
  // O texto do doc aceita, e continua dizendo "copiar": quem trata o arquivo não é desmentido pela regra geral.
  assert.equal(await fire('textarea[aria-label="Texto do doc em Markdown"]', 'dragover', true), 'cancelado copy')
  await docText().evaluate((el) => delete (el as HTMLElement).dataset.over)
})

test('link para um espaço criado em outro aparelho abre nele, mesmo com a lista de espaços guardada aqui sem ele; espaço que não existe ainda leva ao último usado, com e sem conexão', opts, async () => {
  const p = await visited()
  const novo = await elsewhere('POST', 'spaces', { name: 'Charlie', color: '#2f6fde', icon: '' })
  const cold = async (hash: string) => {
    await p.goto('about:blank')
    await p.goto(`${base}/${hash}`)
  }
  // A lista do servidor demora meio segundo: a guardada neste aparelho, que só conhece "Casa", aparece antes.
  const isList = (url: URL) => url.pathname === '/api/spaces'
  await p.context().route(isList, async (route) => {
    await sleep(500)
    await route.continue().catch(() => {})
  })
  try {
    await cold(`#/e/${novo.id}/gantt`)
    await p.getByRole('heading', { name: 'Charlie', level: 1 }).waitFor()
    assert.equal(new URL(p.url()).hash, `#/e/${novo.id}/gantt`)

    await cold('#/e/999999/quadro')
    await p.waitForURL((url) => url.hash === `#/e/${novo.id}/gantt`)
    await p.getByRole('heading', { name: 'Charlie', level: 1 }).waitFor()

    // Sem conexão a resposta do servidor não vem: vale a lista guardada, e a tela não fica vazia esperando.
    await p.context().setOffline(true)
    await cold('#/e/999999/quadro')
    await p.waitForURL((url) => url.hash === `#/e/${novo.id}/gantt`)
    await p.getByRole('heading', { name: 'Charlie', level: 1 }).waitFor()
  } finally {
    await p.context().setOffline(false)
    await p.context().close()
    await elsewhere('DELETE', `trash/${(await elsewhere('DELETE', `spaces/${novo.id}`)).trash_id}`)
  }
})

test('tela Hoje aberta sem conexão no dia seguinte não mostra a agenda de ontem como se fosse a de hoje', opts, async () => {
  const DUE = 'Vence no dia da visita'
  const { statuses } = await space()
  await elsewhere('POST', 'tasks', { space_id: statuses[0].space_id, status_id: statuses[0].id, title: DUE, due_date: today() })
  const p = await sameSession()
  try {
    await p.goto(`${base}/#/hoje`)
    await todaySection(p, 'Hoje').getByRole('link', { name: DUE }).waitFor()
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
    await until('a agenda de hoje e a casca guardadas no aparelho', () => guarded(p, `/api/agenda?d=${today()}`, DUE))

    // Amanhã, no metrô: o app abre, mas a agenda guardada é a de ontem.
    await p.clock.setFixedTime(Date.now() + 86_400_000)
    await p.context().setOffline(true)
    await p.reload()
    await p.getByRole('heading', { name: 'Hoje', level: 1 }).waitFor()
    await p.getByText('sem conexão, tentando de novo').waitFor()
    assert.equal(await p.getByRole('link', { name: DUE }).count(), 0)
    assert.equal(await p.locator('.today').count(), 0)
  } finally {
    await p.context().setOffline(false)
    await p.context().close()
  }
})

test('anexo já visto não abre pelo endereço depois de sair: o navegador pergunta ao servidor antes de usar o que guardou', opts, async () => {
  const task = (await space()).tasks[0].id
  const sent = await fetch(`${base}/api/files?kind=task&id=${task}&name=visto.png`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: PNG })
  const { id } = (await sent.json()) as { id: number }
  const p = await sameSession()
  try {
    const open = async () => {
      await p.goto('about:blank')
      return (await p.goto(`${base}/api/files/${id}`))!
    }
    assert.equal((await open()).status(), 200)
    assert.equal((await open()).headers()['content-type'], 'image/png', 'com sessão, a imagem guardada continua valendo')
    // "Sair" só consegue apagar o cookie; o que o navegador guardou da imagem continua lá.
    await p.context().clearCookies()
    const after = await open()
    assert.equal(after.status(), 401)
    assert.deepEqual(await after.json(), { error: 'Entre com a sua senha.' })
  } finally {
    await p.context().close()
    await elsewhere('DELETE', `files/${id}`)
  }
})

// Fase 6 da rodada 2 (operação, medida e polimento). Cada cenário cria o próprio espaço por fora da tela e o apaga de
// vez no fim: nenhum conta com o que os cenários acima deixaram, só com a sessão.
/** Um espaço novo, com as colunas de sempre. `add` cria tarefa na primeira coluna; `open` leva a tela a ele; `drop` o apaga de vez. */
async function scratch(name: string) {
  const { id } = await elsewhere('POST', 'spaces', { name, color: '#2f6fde', icon: '' })
  const { statuses } = await api(`spaces/${id}`)
  const url = (view: string) => `${base}/#/e/${id}/${view}`
  return {
    id,
    url,
    add: (title: string, more: Record<string, unknown> = {}) => elsewhere('POST', 'tasks', { space_id: id, status_id: statuses[0].id, title, ...more }),
    // Do zero, como quem chega por um link: o cenário não conta com a tela que o anterior deixou.
    async open(view = 'quadro') {
      await page.goto('about:blank')
      await page.goto(url(view))
      await page.getByRole('heading', { name, level: 1 }).waitFor()
    },
    drop: async () => elsewhere('DELETE', `trash/${(await elsewhere('DELETE', `spaces/${id}`)).trash_id}`),
  }
}

test('/healthz responde 200 sem sessão; a API, sem sessão, continua pedindo a senha', opts, async () => {
  const res = await fetch(`${base}/healthz`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal((await fetch(`${base}/api/spaces`)).status, 401)
})

test('resposta grande da API vem com gzip quando o navegador pede: o quadro abre com todos os cartões, e a leitura guardada no aparelho é o texto, não os bytes comprimidos', opts, async () => {
  const N = 150
  const big = await scratch('Grande')
  try {
    const description = 'Conferir medidas, materiais e prazos com o fornecedor antes de fechar o pedido. '.repeat(4)
    for (let i = 1; i <= N; i++) await big.add(`Tarefa ${i} do espaço grande`, { description })
    const path = `/api/spaces/${big.id}`
    const [res] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === path && r.request().method() === 'GET'),
      big.open(),
    ])
    // O servidor só comprime para quem diz que aceita (conferido mais abaixo, por fora): o cabeçalho na resposta que o
    // navegador recebeu é a prova de que ele pediu.
    assert.equal((await res.allHeaders())['content-encoding'], 'gzip')
    assert.equal((await res.json()).tasks.length, N)
    await until(`os ${N} cartões na tela`, async () => (await cards().count()) === N)
    await until('a leitura guardada no aparelho, legível', () => guarded(page, path, `Tarefa ${N} do espaço grande`))

    // Por fora do navegador, os bytes que viajam: quem não aceita gzip recebe o texto inteiro.
    const plain = await fetch(`${base}${path}`, { headers: { cookie, 'accept-encoding': 'identity' } })
    const packed = await raw(path)
    assert.equal(plain.headers.get('content-encoding'), null)
    assert.equal(packed.headers.get('content-encoding'), 'gzip')
    const [whole, sent] = [Number(plain.headers.get('content-length')), Number(packed.headers.get('content-length'))]
    assert.equal((await bytes(plain)).length, whole)
    assert.equal((await packed.json()).tasks.length, N)
    assert.ok(whole > 50_000 && sent * 4 < whole, `${sent} bytes com gzip, ${whole} sem`)
  } finally {
    await big.drop()
  }
})

test('Gantt: duas dependências que desceriam pela mesma coluna descem separadas, e o desenho delas fica atrás das barras e dos marcos', opts, async () => {
  const s = await scratch('Rotas')
  try {
    const day = (n: number) => addDays(today(), n)
    // Duas bloqueadoras que terminam no mesmo dia, um marco no meio do caminho e as duas bloqueadas, uma linha abaixo da
    // outra: as duas linhas saem do mesmo ponto e, antes desta fase, desciam uma em cima da outra.
    const a = await s.add('Lixar', { start_date: day(1), due_date: day(3) })
    const b = await s.add('Emassar', { start_date: day(1), due_date: day(3) })
    await s.add('Vistoria', { due_date: day(5) })
    await s.add('Pintar', { start_date: day(6), due_date: day(8), blocked_by: [a.id] })
    await s.add('Envernizar', { start_date: day(6), due_date: day(8), blocked_by: [b.id] })
    await s.open('gantt')
    const bar = (title: string) => page.getByRole('list', { name: 'Tarefas com data' }).getByRole('button', { name: new RegExp(`^${title}, `) })
    const links = page.locator('svg.gantt-links path')
    await until('as duas linhas de dependência', async () => (await links.count()) === 2)
    const d = await links.evaluateAll((list) => list.map((p) => p.getAttribute('d')!))
    // "M<x> <y>H…": de onde a linha sai. O último "H<x>V" antes da ponta de seta: a coluna por onde ela desce.
    const from = d.map((path) => Number(/^M([\d.]+) /.exec(path)![1]))
    const down = d.map((path) => Number(/H([\d.]+)V[\d.]+H[\d.]+M/.exec(path)![1]))
    assert.equal(from[0], from[1], 'as duas bloqueadoras terminam no mesmo ponto')
    assert.ok(Math.abs(down[0]! - down[1]!) >= 4, `as descidas ficam a 4 px ou mais uma da outra: ${down.join(' e ')}`)
    // Nenhum trecho vertical de uma linha fica em cima do de outra: nem a descida, nem o toco de saída da que desvia
    // (da barra da bloqueadora até a borda da linha dela), que antes ficava em cima da descida da vizinha.
    const upright = d.flatMap((path, line) => {
      const [, x0, y0, rest] = /^M([\d.]+) ([\d.]+)(.*?)M/.exec(path)!
      let [x, y] = [Number(x0), Number(y0)]
      const out: { line: number; x: number; top: number; bottom: number }[] = []
      for (const [, axis, n] of rest!.matchAll(/([HV])([\d.]+)/g)) {
        if (axis === 'H') x = Number(n)
        else {
          out.push({ line, x, top: Math.min(y, Number(n)), bottom: Math.max(y, Number(n)) })
          y = Number(n)
        }
      }
      return out
    })
    assert.ok(upright.length >= 3, `uma das duas linhas desvia: ${d.join(' | ')}`)
    for (const p of upright) for (const q of upright) {
      assert.ok(p.line === q.line || Math.abs(p.x - q.x) >= 4 || p.bottom <= q.top || q.bottom <= p.top, `trechos verticais sobrepostos: ${d.join(' | ')}`)
    }

    // Atrás: no ponto do meio do marco e de uma barra, o desenho das linhas está lá, por baixo. O desenho não recebe o
    // ponteiro (pointer-events: none); só para esta pergunta ele passa a receber, senão não entraria na pilha.
    const above = (target: Locator) => target.evaluate((el) => {
      const svg = document.querySelector<SVGElement>('svg.gantt-links')!
      svg.style.pointerEvents = 'auto'
      const r = el.getBoundingClientRect()
      const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      svg.style.pointerEvents = ''
      const top = stack.findIndex((e) => el.contains(e))
      return top >= 0 && stack.indexOf(svg) > top
    })
    assert.equal(await bar('Vistoria').evaluate((el) => el.classList.contains('milestone')), true)
    assert.equal(await above(bar('Vistoria')), true, 'o marco fica por cima do desenho das linhas')
    assert.equal(await above(bar('Pintar')), true, 'a barra fica por cima do desenho das linhas')
  } finally {
    await s.drop()
  }
})

test('menu "Filtrar": os grupos "Etiqueta", "Prioridade" e "Prazo" têm rótulo, e a prioridade "Urgente" não liga a etiqueta "urgente"', opts, async () => {
  const s = await scratch('Filtros')
  try {
    await s.add('Com a etiqueta', { tags: ['urgente'] })
    await s.add('Com a prioridade', { priority: 4 })
    await s.add('Sem nada')
    await s.open()
    const menu = page.getByRole('menu', { name: /^Filtrar/ })
    const option = (group: string, name: string) => menu.getByRole('group', { name: group, exact: true }).getByRole('menuitemradio', { name, exact: true })
    await search().getByRole('button', { name: 'Filtrar', exact: true }).click()
    assert.deepEqual(await menu.getByRole('group').evaluateAll((list) => list.map((g) => g.getAttribute('aria-label'))), ['Etiqueta', 'Prioridade', 'Prazo'])
    // O rótulo à vista de cada grupo (em maiúsculas pelo CSS; o texto é o mesmo do nome do grupo).
    assert.deepEqual(await menu.locator('.menu-group').allTextContents(), ['Etiqueta', 'Prioridade', 'Prazo'])
    assert.ok(await menu.locator('.menu-group').first().isVisible())
    assert.equal(await option('Etiqueta', 'urgente').count(), 1)
    assert.equal(await option('Prazo', 'Só atrasadas').count(), 1)

    await option('Prioridade', 'Urgente').click()
    await same('os cartões na tela', () => cards().allInnerTexts(), ['Com a prioridade'])
    await search().getByText('1 de 3').waitFor()
    await search().getByRole('button', { name: 'Filtrar: 1 ligado' }).click()
    assert.equal(await option('Prioridade', 'Urgente').getAttribute('aria-checked'), 'true')
    assert.equal(await option('Etiqueta', 'urgente').getAttribute('aria-checked'), 'false')
    // E o contrário: trocando a prioridade pela etiqueta, o cartão que fica é o outro.
    await option('Prioridade', 'Urgente').click()
    await until('os três cartões de volta', async () => (await cards().count()) === 3)
    await search().getByRole('button', { name: 'Filtrar', exact: true }).click()
    await option('Etiqueta', 'urgente').click()
    await same('os cartões na tela', () => cards().allInnerTexts(), ['Com a etiqueta'])
    await clearFilter()
    await until('os três cartões de volta', async () => (await cards().count()) === 3)
  } finally {
    await s.drop()
  }
})

test('aviso do lembrete do dia: o texto e, depois de um "·", o botão "Ver", como no aviso de "Desfazer"', opts, async () => {
  const s = await scratch('Avisos')
  // Janela nova = aparelho que ainda não avisou hoje.
  const p = await sameSession()
  try {
    await s.add('Venceu ontem', { due_date: addDays(today(), -1) })
    await p.goto(s.url('quadro'))
    /** O texto do aviso, o que vem logo depois dele e o enfeite entre os dois (um ::after: não entra no texto lido). */
    const parts = (toast: Locator) => toast.locator('> span').evaluate((el) =>
      [el.textContent, el.nextElementSibling?.textContent, getComputedStyle(el, '::after').content.split(' ')[0]])
    const notice = p.locator('.toast', { has: p.getByRole('button', { name: 'Ver' }) })
    await notice.waitFor()
    const [text, action, dot] = await parts(notice)
    assert.match(text!, /^\d+ atrasadas?( e \d+ para hoje)?$/)
    assert.deepEqual([action, dot], ['Ver', '"·"'])

    await cardMenu(p, 'Venceu ontem').click()
    await p.getByRole('menuitem', { name: 'Excluir', exact: true }).click()
    const undo = p.locator('.toast', { hasText: 'Tarefa excluída' })
    await undo.waitFor()
    assert.deepEqual(await parts(undo), ['Tarefa excluída', 'Desfazer', '"·"'])
  } finally {
    await p.context().close()
    await s.drop()
  }
})

test('quadro memorizado: o título mudado no painel aparece no cartão na hora, com o painel ainda aberto', opts, async () => {
  const s = await scratch('Memo')
  try {
    await s.add('Aparar a grama')
    await s.add('Regar o jardim')
    await s.open()
    await card('Aparar a grama').click()
    const field = dialog('Aparar a grama').getByLabel('Título', { exact: true })
    await field.fill('Cortar a grama')
    await saved('PATCH', '/api/tasks/', () => field.press('Enter'))
    // O painel é uma janela modal: o quadro atrás dele está inerte, e os cartões são lidos pela classe, não pelo papel.
    await same('os cartões atrás do painel', () => page.locator('.bd-card .bd-title').allInnerTexts(), ['Cortar a grama', 'Regar o jardim'])
    await closePanel(dialog('Cortar a grama'))
    await card('Cortar a grama').waitFor()
  } finally {
    await s.drop()
  }
})

test('link de um espaço criado por fora, com o app já aberto: a tela pergunta ao servidor e abre o espaço; o de um espaço que não existe pergunta uma vez só e volta ao último usado', opts, async () => {
  const here = await scratch('Daqui')
  let other: Awaited<ReturnType<typeof scratch>> | undefined
  try {
    await here.open()
    // Criado depois de a tela ler a lista de espaços: ela não o conhece.
    other = await scratch('De fora')
    await page.goto(other.url('gantt'))
    await page.getByRole('heading', { name: 'De fora', level: 1 }).waitFor()
    assert.equal(new URL(page.url()).hash, `#/e/${other.id}/gantt`)

    let asked = 0
    const count = (r: { url(): string; method(): string }) => void (new URL(r.url()).pathname === '/api/spaces' && r.method() === 'GET' && asked++)
    page.on('request', count)
    await page.goto(`${base}/#/e/999999/docs`)
    await until('o endereço do último espaço usado, na aba em que ficou', async () => new URL(page.url()).hash === `#/e/${other!.id}/gantt`)
    await page.getByRole('heading', { name: 'De fora', level: 1 }).waitFor()
    await sleep(300)
    page.off('request', count)
    // Uma pergunta (a sincronia de 60 s pode somar outra); em laço seriam dezenas.
    assert.ok(asked === 1 || asked === 2, `leituras da lista de espaços: ${asked}`)
  } finally {
    await other?.drop()
    await here.drop()
  }
})

// O app no celular (toque, telas estreitas e deitado) e a oferta de instalar.
const PHONE = { hasTouch: true, isMobile: true }
const TITLE = 'Conferir o orçamento da reforma da cozinha com o pedreiro'

test('celular em pé e deitado: nenhuma tela rola de lado, os botões têm 44 px de altura e o título do doc aparece inteiro', opts, async () => {
  const s = await scratch('Celular')
  try {
    await s.add(TITLE, { due_date: today(), tags: ['obra'] })
    const doc = await elsewhere('POST', 'docs', { space_id: s.id, title: TITLE, content: 'Texto' })
    await elsewhere('POST', 'bookmarks', { space_id: s.id, title: TITLE, url: 'https://exemplo.example' })
    await Promise.all([[360, 740], [430, 932], [844, 390], [915, 412]].map(async ([width, height]) => {
      const p = await sameSession({ ...PHONE, viewport: { width: width!, height: height! } })
      const check = async (where: string) => assert.deepEqual(await p.evaluate(() => {
        const root = document.querySelector('dialog[open]') ?? document.body
        const wrong = [document.scrollingElement!, ...document.querySelectorAll('.view, dialog[open], .sidebar')]
          .filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `rola de lado: ${e.className}`)
        for (const e of root.querySelectorAll<HTMLElement>('.btn, .icon-btn, .tab, .input, .segments button')) {
          const { height, right } = e.getBoundingClientRect()
          if (!e.checkVisibility({ visibilityProperty: true }) || e.closest('[inert]') || height === 0) continue
          if (height < 43.5) wrong.push(`baixo (${height}): ${e.ariaLabel ?? e.innerText}`)
          if (right > innerWidth + 1 && !e.closest('.bd, .gantt')) wrong.push(`fora da tela: ${e.ariaLabel ?? e.innerText}`)
        }
        return wrong
      }), [], `${where} em ${width}x${height}`)

      for (const [view, ready] of [
        ['quadro', '.bd-card'], ['gantt', '.gantt-bar'], ['docs', '.docs-item'], ['bookmarks', '.marks-card'], [`docs/${doc.id}`, '.docs-title'],
      ] as const) {
        await p.goto(s.url(view))
        await p.locator(ready).first().waitFor()
        await check(view)
      }
      const title = p.getByLabel('Título do doc')
      assert.ok(await title.evaluate(({ parentElement: e }) => e!.scrollHeight <= e!.clientHeight + 1 && e!.scrollWidth <= e!.clientWidth + 1), 'título do doc cortado')
      await title.fill('Um título muito comprido '.repeat(12))
      assert.ok((await p.locator('.docs-title').boundingBox())!.height < 150, 'o título enorme tomou o lugar do texto')
      await title.fill(TITLE)
      await p.setViewportSize({ width: width!, height: 180 })
      const text = (await p.getByLabel('Texto do doc em Markdown').or(p.getByRole('region', { name: 'Visualização' })).first().boundingBox())!
      assert.ok(text.height >= 139, `sobraram ${text.height} px para o texto com o teclado aberto`)
      await p.setViewportSize({ width: width!, height: height! })

      await p.goto(s.url('quadro'))
      // Deitado, a gaveta (até 760 px) e a barra lateral rolam até o fim, com a lista de espaços inteira.
      await p.setViewportSize({ width: width! > 760 ? width! : 740, height: 320 })
      const toggle = p.locator('button[aria-label="Espaços"]')
      if (await toggle.isVisible()) await toggle.tap()
      const side = p.getByRole('navigation', { name: 'Espaços' })
      await until('a lista de espaços sem corte', () => side.locator('.spaces').evaluate((e) => e.scrollHeight <= e.clientHeight + 1))
      const leave = side.getByRole('button', { name: 'Sair' })
      await leave.scrollIntoViewIfNeeded()
      await until('"Sair" ao alcance', async () => { const b = (await leave.boundingBox())!; return b.y >= 0 && b.y + b.height <= 321 })
      await p.keyboard.press('Escape')
      await p.setViewportSize({ width: width!, height: height! })
      await p.locator('.main:not([inert])').waitFor()
      await p.getByRole('button', { name: 'Nova tarefa', exact: true }).tap()
      const create = p.getByRole('dialog', { name: 'Nova tarefa' })
      await create.waitFor()
      await check('nova tarefa')
      // Com o teclado aberto sobra perto de metade da tela: o botão de criar continua à vista.
      await p.setViewportSize({ width: width!, height: 300 })
      const box = (await create.getByRole('button', { name: 'Criar tarefa' }).boundingBox())!
      assert.ok(box.y + box.height <= 300, `"Criar tarefa" fora da tela em ${width}x300`)
      await p.context().close()
    }))
  } finally {
    await s.drop()
  }
})

test('no toque, segurar o cartão o arrasta, e deslizar sobre os cartões só rola a coluna', opts, async () => {
  const s = await scratch('Dedo')
  const p = await sameSession({ ...PHONE, viewport: { width: 390, height: 600 } })
  try {
    for (let i = 1; i <= 12; i++) await s.add(`Tarefa ${i}`)
    await p.goto(s.url('quadro'))
    const cards = p.locator('.bd-list .bd-card .bd-title') // sem a cópia que segue o dedo
    await cards.nth(11).waitFor()
    const before = await cards.allInnerTexts()
    const cdp = await p.context().newCDPSession(p)
    const touch = (type: string, x: number, y: number) =>
      cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const middle = async (n: number) => {
      const b = (await p.locator('.bd-card').nth(n).boundingBox())!
      return [b.x + b.width / 3, b.y + b.height / 2] as const
    }
    const slide = async (x: number, from: number, to: number) => {
      for (let i = 1; i <= 10; i++) {
        await touch('touchMove', x, from + ((to - from) * i) / 10)
        await sleep(16)
      }
    }
    const list = p.locator('.bd-list').first()

    // Primeiro o arraste: depois de deslizar, a coluna ainda anda um pouco sozinha.
    const [x0, y0] = await middle(0)
    const [, y2] = await middle(2)
    await touch('touchStart', x0, y0)
    await sleep(350)
    await slide(x0, y0, y2 + 10)
    await touch('touchEnd', x0, y2)
    await until('o cartão mudar de lugar', async () => (await cards.allInnerTexts()).indexOf(before[0]!) > 0)

    const moved = await cards.allInnerTexts()
    const [x, y] = await middle(4)
    await touch('touchStart', x, y)
    await slide(x, y, y - 150)
    await touch('touchEnd', x, y)
    await until('a coluna rolar', () => list.evaluate((e) => e.scrollTop > 50))
    assert.deepEqual(await cards.allInnerTexts(), moved)
  } finally {
    await p.context().close()
    await s.drop()
  }
})

test('"Instalar app": no Android abre a pergunta do navegador e some; no iPhone explica o caminho; instalado, não aparece', opts, async () => {
  const open = async (standalone?: boolean) => {
    const p = await sameSession({ ...PHONE, viewport: { width: 390, height: 844 } })
    if (standalone !== undefined) await p.addInitScript((value) => Object.defineProperty(navigator, 'standalone', { value }), standalone)
    await p.goto(base)
    await p.locator('button[aria-label="Espaços"]').tap()
    await p.getByRole('button', { name: 'Sair' }).waitFor()
    return { p, button: p.getByRole('button', { name: 'Instalar app' }) }
  }

  const android = await open()
  assert.equal(await android.button.count(), 0, 'sem convite do navegador não há o que oferecer')
  await android.p.evaluate(() => dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: async () => { document.documentElement.dataset.perguntou = 'sim' },
  })))
  await android.button.tap()
  await android.button.waitFor({ state: 'detached' })
  assert.equal(await android.p.evaluate(() => document.documentElement.dataset.perguntou), 'sim')

  const iphone = await open(false)
  await iphone.button.tap()
  await iphone.p.getByRole('dialog', { name: 'Instalar app' }).getByText('Adicionar à Tela de Início').waitFor()

  const installed = await open(true)
  assert.equal(await installed.button.count(), 0)
  for (const { p } of [android, iphone, installed]) await p.context().close()
})
