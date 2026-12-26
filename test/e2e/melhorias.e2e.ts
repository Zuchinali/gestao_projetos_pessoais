// Cenários independentes: cada um cria o próprio espaço e a própria janela, e vários rodam ao mesmo tempo. Servidor em
// memória próprio, separado do app.e2e.ts. Rode com "npm run test:e2e".
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
import { createApp } from '../../server/app.ts'
import { openDb } from '../../server/db.ts'
import { addDays, dayTitle, today } from '../../src/dates.ts'

const WAIT = Number(process.env.E2E_ESPERA) || 10_000
const PASSWORD = randomBytes(12).toString('hex')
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
let state: Awaited<ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>>

before(async () => {
  if (!browser) return
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(base)
  await page.getByLabel('Senha').fill(PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await page.getByRole('heading', { name: 'Crie seu primeiro espaço' }).waitFor()
  state = await context.storageState()
  await context.close()
})
after(async () => {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  db.close()
})

const api = async (method: string, path: string, body?: unknown) => {
  const cookie = state.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
  const res = await fetch(`${base}/api/${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.ok(res.ok, `${method} ${path}: ${res.status}`)
  return (await res.json()) as any
}
async function until<T>(what: string, fn: () => Promise<T>): Promise<NonNullable<T>> {
  for (const end = Date.now() + WAIT; ; await sleep(50)) {
    const value = await fn()
    if (value) return value
    assert.ok(Date.now() < end, `Esperei demais por: ${what}`)
  }
}
/** Um espaço novo, com as três colunas de sempre, e uma janela aberta nele. */
async function setup(name: string, options: BrowserContextOptions = {}) {
  const { id } = await api('POST', 'spaces', { name, color: '#2f6fde' })
  const data = () => api('GET', `spaces/${id}`)
  const cols: number[] = (await data()).statuses.map((s: any) => s.id)
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 }, ...options, storageState: state })
  const page = await context.newPage()
  page.setDefaultTimeout(WAIT)
  page.on('dialog', (d) => void d.accept())
  return {
    id: id as number, cols, data, page, context,
    add: (title: string, extra: object = {}) => api('POST', 'tasks', { space_id: id, status_id: cols[0], title, ...extra }),
    task: async (title: string) => (await data()).tasks.find((t: any) => t.title === title),
    open: async (view: string) => {
      await page.goto(`${base}/#/e/${id}/${view}`)
      await page.getByRole('heading', { name, level: 1 }).waitFor()
    },
  }
}
const menu = (p: Page, label: string) => p.locator('[role^="menuitem"]').getByText(label, { exact: true })
/** Com uma janela aberta, ela tem a sua cópia dos avisos, e é a que responde: vem primeiro na página. */
const toast = (p: Page, text: string) => p.locator('.toast').filter({ hasText: text }).first()
const undo = (p: Page, text: string) => toast(p, text).getByRole('button', { name: 'Desfazer' }).click()
const dialog = (p: Page, name: string) => p.getByRole('dialog', { name, exact: true })
const cards = (p: Page, column: string) => p.getByRole('region', { name: column }).locator('[aria-roledescription="cartão"]').allInnerTexts()
const PHONE = { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } }

describe('melhorias', { concurrency: 4 }, () => {
  test('Hoje: uma seção por dia, quem começa hoje, o selo de bloqueada, e "Adiar" com Desfazer', opts, async () => {
    const s = await setup('Agenda')
    const free = await s.add('Agenda antes')
    const late = await s.add('Agenda atrasada', { due_date: addDays(today(), -2), start_date: addDays(today(), -4) })
    await s.add('Agenda começa', { start_date: today(), due_date: addDays(today(), 20), blocked_by: [free.id] })
    await s.add('Agenda amanhã', { due_date: addDays(today(), 1) })
    await s.add('Agenda depois', { due_date: addDays(today(), 3) })
    await s.page.goto(`${base}/#/hoje`)
    const row = (heading: string, title: string) => s.page.locator('.today section').filter({ has: s.page.locator('h2', { hasText: heading }) }).locator('.today-row', { hasText: title })
    await row('Atrasadas', 'Agenda atrasada').waitFor()
    await row('Começam hoje', 'Agenda começa').getByText('bloqueada').waitFor()
    await row('Amanhã', 'Agenda amanhã').waitFor()
    await row(dayTitle(addDays(today(), 3)), 'Agenda depois').waitFor()

    await s.page.getByRole('button', { name: 'Adiar Agenda atrasada' }).click()
    await menu(s.page, 'Amanhã').click()
    await row('Amanhã', 'Agenda atrasada').waitFor()
    await until('o prazo novo no servidor', async () => (await s.task('Agenda atrasada')).due_date === addDays(today(), 1))
    await undo(s.page, 'Adiada para amanhã')
    await row('Atrasadas', 'Agenda atrasada').waitFor()
    await until('as datas de antes', async () => { const t = await s.task('Agenda atrasada'); return t.due_date === late.due_date && t.start_date === late.start_date })

    await s.page.getByRole('button', { name: 'Adiar Agenda atrasada' }).click()
    await menu(s.page, 'Escolher data…').click()
    const pick = dialog(s.page, 'Adiar para')
    await pick.getByLabel('Nova data').fill(addDays(today(), 3))
    await pick.getByRole('button', { name: 'Adiar' }).click()
    await row(dayTitle(addDays(today(), 3)), 'Agenda atrasada').waitFor()

    // Nova tarefa sem espaço aberto: a janela pergunta em qual.
    await s.page.keyboard.press('n')
    const win = dialog(s.page, 'Nova tarefa')
    await win.getByLabel('Título').fill('Agenda nova')
    await win.getByLabel('Espaço').selectOption({ label: 'Agenda' })
    assert.equal(await win.getByRole('button', { name: 'Hoje' }).getAttribute('aria-pressed'), 'true', 'aberta na tela Hoje, já vem para hoje')
    await until('as colunas do espaço', () => win.getByLabel('Coluna').isEnabled())
    await win.getByLabel('Prioridade').selectOption({ label: 'Alta' })
    await win.getByLabel('Etiquetas').fill('casa, obra')
    await win.getByLabel('Título').press('Enter')
    const made = await until('a tarefa', () => s.task('Agenda nova'))
    await row('Hoje', 'Agenda nova').waitFor()
    assert.deepEqual([made.priority, made.tags, made.due_date], [3, ['casa', 'obra'], today()])
    await s.context.close()
  })

  test('Hoje: em andamento, próximo passo, adiar o início sem mexer no prazo, "Empurrar junto" e projeto sem data', opts, async () => {
    const s = await setup('Obra')
    const d = (n: number) => addDays(today(), n)
    await s.add('Obra em curso', {
      start_date: d(-1), due_date: d(21), subtasks: [{ id: 'a', title: 'medir', done: true }, { id: 'b', title: 'comprar tinta', done: false }],
    })
    await s.add('Obra começa', { start_date: today(), due_date: d(5) })
    const first = await s.add('Obra parede', { due_date: today() })
    await s.add('Obra pintura', { start_date: today(), due_date: d(2), blocked_by: [first.id] })
    const idle = await setup('Obra parada')
    await idle.add('um dia')
    await s.page.goto(`${base}/#/hoje`)
    const section = (heading: string) => s.page.locator('.today section').filter({ has: s.page.locator('h2', { hasText: heading }) })
    const going = section('Em andamento').locator('.today-row', { hasText: 'Obra em curso' })
    await going.getByText('Próximo: comprar tinta').waitFor()
    assert.equal(await going.getByRole('button', { name: /^Adiar/ }).count(), 0)

    await s.page.getByRole('button', { name: 'Adiar Obra começa' }).click()
    await menu(s.page, 'Amanhã').click()
    await until('só o início andou', async () => { const t = await s.task('Obra começa'); return t.start_date === d(1) && t.due_date === d(5) })

    // Quem depende dela começaria antes: o segundo aviso oferece empurrar, e o Desfazer devolve as duas.
    await s.page.getByRole('button', { name: 'Adiar Obra parede' }).click()
    await menu(s.page, 'Amanhã').click()
    const offer = toast(s.page, '1 tarefa que depende de “Obra parede” começaria antes')
    await offer.getByRole('button', { name: 'Desfazer' }).click()
    await until('a parede de volta', async () => (await s.task('Obra parede')).due_date === today())
    await section('Hoje').locator('.today-row', { hasText: 'Obra parede' }).waitFor()
    await s.page.getByRole('button', { name: 'Adiar Obra parede' }).click()
    await menu(s.page, 'Amanhã').click()
    await offer.getByRole('button', { name: 'Empurrar 1 junto' }).click()
    await until('a pintura empurrada', async () => { const t = await s.task('Obra pintura'); return t.start_date === d(1) && t.due_date === d(3) })
    await undo(s.page, '1 tarefa empurrada')
    await until('as duas de volta', async () => {
      const [a, b] = [await s.task('Obra parede'), await s.task('Obra pintura')]
      return a.due_date === today() && b.start_date === today() && b.due_date === d(2)
    })

    await s.page.getByText(/^Sem próxima data \(\d+\)$/).click()
    await s.page.locator('.today-idle').getByRole('link', { name: 'Obra parada' }).click()
    await s.page.getByRole('heading', { name: 'Obra parada', level: 1 }).waitFor()

    // "Fazer hoje": só o início muda. Depois disso ela já está na tela Hoje, e o item fica desligado.
    await s.page.getByRole('button', { name: 'Opções de um dia' }).click()
    await menu(s.page, 'Fazer hoje').click()
    await until('o início', async () => { const t = await idle.task('um dia'); return t.start_date === today() && t.due_date === null })
    await s.page.getByRole('button', { name: 'Opções de um dia' }).click()
    assert.ok(await s.page.getByRole('menuitem', { name: 'Fazer hoje' }).isDisabled())
    await idle.context.close()
    await s.context.close()
  })

  test('Quadro: concluir pelo círculo avisa quem foi liberada e tem Desfazer; ordenar a coluna; prazo pelo menu do cartão', opts, async () => {
    const s = await setup('Círculo')
    const a = await s.add('primeira', { due_date: addDays(today(), 5), priority: 1 })
    await s.add('segunda', { due_date: addDays(today(), 2), blocked_by: [a.id] })
    await s.add('terceira', { priority: 4 })
    await s.open('quadro')
    await s.page.getByRole('button', { name: 'Concluir primeira' }).click()
    await toast(s.page, 'Liberou: segunda').waitFor()
    await undo(s.page, 'Concluída')
    await until('a volta ao lugar', async () => (await cards(s.page, 'A fazer')).join() === 'primeira,segunda,terceira')
    await until('a volta no servidor', async () => (await s.task('primeira')).status_id === s.cols[0])

    const sort = async (label: string, expected: string) => {
      await s.page.getByRole('button', { name: 'Opções da coluna A fazer' }).click()
      await menu(s.page, label).click()
      await until(label, async () => (await cards(s.page, 'A fazer')).join() === expected)
      await until(`${label} no servidor`, async () => (await s.data()).tasks.filter((t: any) => t.status_id === s.cols[0]).map((t: any) => t.title).join() === expected)
    }
    await sort('Ordenar por prazo', 'segunda,primeira,terceira')
    await sort('Ordenar por prioridade', 'terceira,primeira,segunda')

    await s.page.getByRole('button', { name: 'Opções de terceira' }).click()
    await menu(s.page, 'Amanhã').click()
    await until('o prazo', async () => (await s.task('terceira')).due_date === addDays(today(), 1))
    await s.context.close()
  })

  test('Filtro: acha pela subtarefa, "Só livres" esconde a bloqueada, e a tarefa criada herda a etiqueta e a prioridade', opts, async () => {
    const s = await setup('Filtro')
    const a = await s.add('parede', { tags: ['obra'], priority: 3, subtasks: [{ id: 'a', title: 'lixar o reboco', done: false }] })
    await s.add('pintura', { tags: ['obra'], priority: 3, blocked_by: [a.id] })
    await s.add('mercado')
    await s.open('quadro')
    const field = s.page.getByRole('searchbox', { name: 'Filtrar tarefas' })
    const shown = (expected: string) => until(`só ${expected}`, async () => (await cards(s.page, 'A fazer')).join() === expected)
    await shown('parede,pintura,mercado')
    await field.fill('reboco')
    await shown('parede')
    await field.fill('')
    const pick = async (label: string) => {
      await s.page.getByRole('search').getByRole('button', { name: /^Filtrar/ }).click()
      await menu(s.page, label).click()
      await s.page.keyboard.press('Escape')
    }
    await pick('Só livres (nada bloqueia)')
    await shown('parede,mercado')
    await pick('obra')
    await pick('Alta')
    await shown('parede')
    const column = s.page.getByRole('region', { name: 'A fazer' })
    await column.getByRole('button', { name: 'Adicionar tarefa' }).click()
    await column.getByRole('textbox', { name: 'Nova tarefa em A fazer' }).fill('rodapé')
    await s.page.keyboard.press('Enter')
    await shown('parede,rodapé')
    const made = await until('a tarefa', () => s.task('rodapé'))
    assert.deepEqual([made.tags, made.priority], [['obra'], 3])
    await s.context.close()
  })

  test('Painel: lista colada vira subtarefas, arrastar muda a ordem, "Virar tarefa", atalho de prazo com "Empurrar junto", e as regras de repetição', opts, async () => {
    const s = await setup('Painel')
    const a = await s.add('base', { start_date: today(), due_date: addDays(today(), 1) })
    await s.add('depende', { start_date: addDays(today(), 1), due_date: addDays(today(), 2), blocked_by: [a.id] })
    await s.open(`quadro/${a.id}`)
    const panel = dialog(s.page, 'base')
    await panel.getByLabel('Nova subtarefa').evaluate((el) => {
      const data = new DataTransfer()
      data.setData('text/plain', '- areia\n- [x] cimento\n- brita')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    const subs = async () => (await s.task('base')).subtasks.map((x: any) => `${x.title}${x.done ? '*' : ''}`).join()
    await until('as três subtarefas', async () => (await subs()) === 'areia,cimento*,brita')
    await panel.getByRole('button', { name: 'Mover subtarefa brita' }).focus()
    await s.page.keyboard.press('Space')
    await sleep(150)
    await s.page.keyboard.press('ArrowUp')
    await sleep(250)
    await s.page.keyboard.press('Space')
    await until('a ordem nova', async () => (await subs()) === 'areia,brita,cimento*')
    await panel.getByRole('button', { name: 'Virar tarefa: areia' }).click()
    await until('a tarefa criada', () => s.task('areia'))
    await until('a subtarefa fora', async () => (await subs()) === 'brita,cimento*')

    await panel.getByRole('group', { name: 'Atalhos de prazo' }).getByRole('button', { name: '+1 semana' }).click()
    await toast(s.page, 'Prazo: ').getByRole('button', { name: 'Empurrar 1 junto' }).click()
    await until('a dependente empurrada', async () => (await s.task('depende')).start_date === addDays(today(), 8))
    assert.equal((await s.task('depende')).due_date, addDays(today(), 9), 'a duração continua')
    await undo(s.page, 'empurrada')
    await until('as duas de volta', async () => (await s.task('depende')).start_date === addDays(today(), 1) && (await s.task('base')).due_date === addDays(today(), 1))

    await panel.getByLabel('Repetir', { exact: true }).selectOption({ label: 'Toda semana' })
    await until('a repetição', async () => (await s.task('base')).repeat === 'week')
    await panel.getByRole('spinbutton').fill('2')
    await panel.getByRole('spinbutton').press('Enter')
    await until('a cada 2 semanas', async () => (await s.task('base')).repeat === 'week:2')
    await panel.getByRole('button', { name: 'Pular esta vez' }).click()
    await until('a próxima data', async () => (await s.task('base')).due_date === addDays(today(), 15))
    assert.equal((await s.task('base')).start_date, addDays(today(), 14))
    assert.equal((await s.data()).tasks.length, 3, 'pular não cria outra')
    await panel.getByLabel('Contar da conclusão').check()
    await until('contar da conclusão', async () => (await s.task('base')).repeat === 'week:2@done')
    await s.context.close()
  })

  test('Gantt no celular: tocar num dia agenda a tarefa sem data, com Desfazer', opts, async () => {
    const s = await setup('Toque', PHONE)
    await s.add('com data', { start_date: today(), due_date: addDays(today(), 2) })
    await s.add('sem data')
    await s.open('gantt')
    const lane = s.page.locator('.gantt-lane.free').first()
    await lane.scrollIntoViewIfNeeded()
    const box = (await lane.boundingBox())!
    const x = Math.max(box.x, 0) + 250
    await s.page.touchscreen.tap(x, box.y + box.height / 2)
    const t = await until('a data', async () => { const t = await s.task('sem data'); return t.due_date && t })
    assert.equal(t.start_date, t.due_date)
    await undo(s.page, 'Datas alteradas')
    await until('sem data de novo', async () => { const t = await s.task('sem data'); return !t.due_date && !t.start_date })
    await s.context.close()
  })

  test('Docs: fixar, duplicar, copiar link, mover de espaço, anexos, ampliar imagem e imprimir', opts, async () => {
    const s = await setup('Papéis')
    const other = await api('POST', 'spaces', { name: 'Arquivo morto', color: '#2f6fde' })
    await api('POST', 'docs', { space_id: s.id, title: 'Ata', content: 'x' })
    const doc = await api('POST', 'docs', { space_id: s.id, title: 'Zelo', content: 'Um texto.' })
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const cookie = state.cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    const send = async (name: string) => (await (await fetch(`${base}/api/files?kind=doc&id=${doc.id}&name=${name}`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream' }, body: png,
    })).json()) as any
    const [used] = [await send('planta.png'), await send('sobra.png')]
    await api('PATCH', `docs/${doc.id}`, { content: `Um texto.\n\n![planta](/api/files/${used.id})`, rev: doc.rev })
    await s.context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await s.page.addInitScript(() => {
      window.print = () => {
        document.documentElement.dataset.impresso = document.querySelector('.docs-preview img') instanceof HTMLImageElement && document.querySelector<HTMLImageElement>('.docs-preview img')!.naturalWidth > 0 ? 'com imagem' : 'sem imagem'
        dispatchEvent(new Event('afterprint'))
      }
    })
    await s.open(`docs/${doc.id}`)
    const list = s.page.locator('.docs-item-title')
    const option = async (label: string) => {
      await s.page.getByRole('button', { name: 'Opções do doc' }).click()
      await menu(s.page, label).click()
    }
    await until('a lista por título', async () => (await list.allInnerTexts())[0] === 'Ata')
    await option('Fixar no topo')
    await until('o fixado na frente', async () => (await list.allInnerTexts())[0]!.startsWith('Zelo'))
    await option('Copiar link')
    assert.equal(await s.page.evaluate(() => navigator.clipboard.readText()), `${base}/#/e/${s.id}/docs/${doc.id}`)

    // Em Editar: a visualização é montada só para o papel e some depois.
    await option('Imprimir')
    await until('a impressão', async () => (await s.page.evaluate(() => document.documentElement.dataset.impresso)) === 'com imagem')
    await s.page.locator('.docs-preview').waitFor({ state: 'detached' })

    // Ctrl+P do navegador: a visualização já está montada quando ele lê a página.
    assert.equal(await s.page.evaluate(() => {
      dispatchEvent(new Event('beforeprint'))
      const ready = !!document.querySelector('.docs-preview img')
      dispatchEvent(new Event('afterprint'))
      return ready
    }), true)

    await s.page.getByRole('group', { name: 'Modo de exibição' }).getByRole('button', { name: 'Visualizar' }).click()
    await s.page.locator('.docs-preview img').click()
    await s.page.locator('.image-full').waitFor()
    await s.page.keyboard.press('Escape')
    await s.page.locator('.image-full').waitFor({ state: 'detached' })
    await s.page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    await s.page.emulateMedia({ media: 'print' })
    const ink = await s.page.locator('.docs-preview .md').evaluate((e) => {
      const c = document.createElement('canvas').getContext('2d')!
      c.fillStyle = getComputedStyle(e).color
      c.fillRect(0, 0, 1, 1)
      return c.getImageData(0, 0, 1, 1).data[0]!
    })
    assert.ok(ink < 90, `no papel a letra é escura, mesmo no tema escuro (${ink})`)
    assert.deepEqual(await s.page.evaluate(() => ['.sidebar', '.topbar', '.docs-side', '.docs-bar', '.docs-preview', '.docs-title']
      .map((q) => document.querySelector(q)!.checkVisibility())), [false, false, false, false, true, true])
    await s.page.emulateMedia({ media: null })

    await option('Anexos')
    const win = dialog(s.page, 'Anexos do doc')
    await win.locator('li', { hasText: 'sobra.png' }).getByText('fora do texto').waitFor()
    assert.equal(await win.locator('li', { hasText: 'planta.png' }).getByText('fora do texto').count(), 0)
    await win.getByRole('button', { name: 'Remover sobra.png' }).click()
    await s.page.getByRole('alertdialog').getByRole('button', { name: 'Remover anexo' }).click()
    await until('um anexo a menos', async () => (await api('GET', `files?kind=doc&id=${doc.id}`)).length === 1)
    await undo(s.page, 'Anexo removido')
    await win.getByText('sobra.png').waitFor()
    await win.getByRole('button', { name: 'Remover planta.png' }).click()
    await s.page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar' }).click()
    assert.equal((await api('GET', `files?kind=doc&id=${doc.id}`)).length, 2)
    await win.getByRole('button', { name: 'Fechar' }).click()

    await option('Duplicar')
    await until('a cópia aberta', async () => (await s.page.getByLabel('Título do doc').inputValue()) === 'Zelo (cópia)')
    await option('Mover para outro espaço…')
    await dialog(s.page, 'Mover para outro espaço').getByRole('button', { name: 'Arquivo morto' }).click()
    await toast(s.page, 'Movido para Arquivo morto').getByRole('button', { name: 'Abrir' }).click()
    await s.page.getByRole('heading', { name: 'Arquivo morto', level: 1 }).waitFor()
    assert.deepEqual((await api('GET', `spaces/${other.id}`)).docs.map((d: any) => d.title), ['Zelo (cópia)'])
    assert.equal((await s.data()).docs.length, 2)
    await s.context.close()
  })

  test('Docs: o texto digitado antes de mover para outro espaço vai junto', opts, async () => {
    const s = await setup('Origem')
    const other = await api('POST', 'spaces', { name: 'Destino', color: '#2f6fde' })
    const doc = await api('POST', 'docs', { space_id: s.id, title: 'Carta', content: 'um' })
    await s.open(`docs/${doc.id}`)
    await s.page.getByLabel('Texto do doc em Markdown').fill('um dois três')
    await s.page.getByRole('button', { name: 'Opções do doc' }).click()
    await menu(s.page, 'Mover para outro espaço…').click()
    await dialog(s.page, 'Mover para outro espaço').getByRole('button', { name: 'Destino' }).click()
    await toast(s.page, 'Movido para Destino').waitFor()
    await s.page.getByRole('heading', { name: 'Origem', level: 1 }).waitFor()
    const moved = await api('GET', `docs/${doc.id}`)
    assert.deepEqual([moved.space_id, moved.content], [other.id, 'um dois três'])
    assert.equal(await s.page.locator('.docs-item').count(), 0)
    // O endereço antigo leva ao espaço novo.
    await s.page.goto(`${base}/#/e/${s.id}/docs/${doc.id}`)
    await s.page.getByRole('heading', { name: 'Destino', level: 1 }).waitFor()
    // Com ele aberto, outro aparelho o leva de volta: a tela vai atrás, sem dizer que foi excluído.
    await s.page.getByLabel('Texto do doc em Markdown').waitFor()
    await api('POST', `docs/${doc.id}/move-space`, { space_id: s.id })
    await s.page.evaluate(() => dispatchEvent(new Event('focus')))
    await s.page.getByRole('heading', { name: 'Origem', level: 1 }).waitFor()
    assert.equal((await s.data()).docs.length, 1)
    await api('POST', `docs/${doc.id}/move-space`, { space_id: other.id })
    assert.equal((await s.data()).docs.length, 0)
    await s.context.close()
  })

  test('Docs: texto digitado enquanto a mudança de espaço espera a conexão não se perde', opts, async () => {
    const s = await setup('Lenta')
    await api('POST', 'spaces', { name: 'Longe', color: '#2f6fde' })
    const doc = await api('POST', 'docs', { space_id: s.id, title: 'Bilhete', content: 'um' })
    await s.open(`docs/${doc.id}`)
    const text = s.page.getByLabel('Texto do doc em Markdown')
    await text.waitFor()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    await s.page.route(`**/api/docs/${doc.id}`, async (route) => {
      if (route.request().method() === 'PATCH') await held
      await route.continue()
    })
    await s.page.getByLabel('Título do doc').fill('Bilhete novo')
    await s.page.getByRole('button', { name: 'Opções do doc' }).click()
    await menu(s.page, 'Mover para outro espaço…').click()
    await dialog(s.page, 'Mover para outro espaço').getByRole('button', { name: 'Longe' }).click()
    await text.fill('um dois')
    release()
    await until('o texto no servidor', async () => (await api('GET', `docs/${doc.id}`)).content === 'um dois')
    await s.context.close()
  })

  test('Busca: abertos há pouco primeiro, e a palavra em destaque; Lixeira diz quando some', opts, async () => {
    const s = await setup('Achados')
    const t = await s.add('Comprar maçã verde')
    const gone = await s.add('Some depois')
    await api('DELETE', `tasks/${gone.id}`)
    await s.open(`quadro/${t.id}`)
    await dialog(s.page, 'Comprar maçã verde').getByRole('button', { name: 'Fechar' }).click()
    await s.page.keyboard.press('Control+k')
    await until('o último aberto na frente', async () => (await s.page.getByRole('option').first().innerText()).includes('Comprar maçã verde'))
    await s.page.getByRole('combobox', { name: 'Buscar em tudo' }).fill('maca')
    await until('o destaque', async () => (await s.page.getByRole('option').locator('mark').allInnerTexts()).join() === 'maçã')
    await s.page.keyboard.press('Escape')
    await s.page.goto(`${base}/#/lixeira`)
    await s.page.locator('.trash-row', { hasText: 'Some depois' }).getByText('some em 30 dias').waitFor()
    await s.context.close()
  })

  test('Celular em pé: barra de baixo com Hoje, Espaços, Buscar e Nova tarefa', opts, async () => {
    const s = await setup('Bolso', PHONE)
    await s.open('quadro')
    const bar = s.page.getByRole('navigation', { name: 'Ações' })
    const box = (await bar.boundingBox())!
    assert.ok(box.y + box.height > 830, 'no pé da tela')
    await bar.getByRole('button', { name: 'Nova tarefa' }).tap()
    await dialog(s.page, 'Nova tarefa').getByLabel('Título').fill('do bolso')
    await dialog(s.page, 'Nova tarefa').getByRole('button', { name: 'Criar tarefa' }).tap()
    await until('a tarefa', () => s.task('do bolso'))
    await dialog(s.page, 'Nova tarefa').getByRole('button', { name: 'Fechar' }).first().tap()
    await bar.getByRole('button', { name: 'Buscar' }).tap()
    await dialog(s.page, 'Buscar').waitFor()
    await s.page.keyboard.press('Escape')
    await bar.getByRole('link', { name: 'Hoje' }).tap()
    await s.page.getByRole('heading', { name: 'Hoje', level: 1 }).waitFor()
    await s.context.close()
  })

  test('Uso geral: recolher a barra, tema automático, arquivar espaço com Desfazer, e "Sair" pede confirmação', opts, async () => {
    const s = await setup('Gaveta')
    await s.add('vencida', { due_date: addDays(today(), -1) })
    await s.open('quadro')
    const side = s.page.getByRole('navigation', { name: 'Espaços' })
    await side.getByRole('link', { name: /^Gaveta\s*1 atrasada$/ }).waitFor()

    await s.page.getByRole('button', { name: 'Tema', exact: true }).click()
    await menu(s.page, 'Automático').click()
    const theme = () => s.page.evaluate(() => document.documentElement.dataset.theme)
    for (const colorScheme of ['dark', 'light'] as const) {
      await s.page.emulateMedia({ colorScheme })
      await until(`o tema ${colorScheme}`, async () => (await theme()) === colorScheme)
    }

    await side.getByRole('button', { name: 'Opções de Gaveta' }).click()
    await menu(s.page, 'Arquivar').click()
    const ask = s.page.getByRole('alertdialog', { name: 'Arquivar "Gaveta"?' })
    await ask.getByText('Ainda há 1 tarefa aberta, 1 com prazo.').waitFor()
    await ask.getByRole('button', { name: 'Cancelar' }).click()
    assert.equal((await api('GET', 'spaces')).find((x: any) => x.id === s.id).archived, false, 'cancelar não arquiva')
    await side.getByRole('button', { name: 'Opções de Gaveta' }).click()
    await menu(s.page, 'Arquivar').click()
    await ask.getByRole('button', { name: 'Arquivar' }).click()
    await side.getByText(/^Arquivados \(\d+\)$/).waitFor()
    await until('arquivado', async () => (await api('GET', 'spaces')).find((x: any) => x.id === s.id).archived)
    await undo(s.page, 'Espaço arquivado')
    await until('desarquivado', async () => !(await api('GET', 'spaces')).find((x: any) => x.id === s.id).archived)

    await side.getByRole('button', { name: 'Sair' }).click()
    await s.page.getByRole('alertdialog', { name: 'Sair?' }).getByRole('button', { name: 'Cancelar' }).click()

    await side.getByRole('button', { name: 'Recolher barra' }).click()
    await until('a barra fora da tela', async () => !(await side.isVisible()) || (await side.boundingBox())!.x < 0)
    await s.page.reload()
    await s.page.getByRole('button', { name: 'Espaços', exact: true }).click()
    await side.getByRole('button', { name: 'Fixar barra' }).click()
    await side.getByRole('button', { name: 'Recolher barra' }).waitFor()
    await s.context.close()
  })

  test('Sem conexão: um doc nunca aberto neste aparelho abre, e o aviso conta as alterações', opts, async () => {
    const s = await setup('Avião')
    const doc = await api('POST', 'docs', { space_id: s.id, title: 'Passagem', content: 'Portão 12' })
    await s.open('quadro')
    await s.page.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
    await s.page.evaluate(() => dispatchEvent(new Event('focus')))
    await until('a cópia do doc', () => s.page.evaluate(async (path) => !!(await caches.match(path)), `/api/docs/${doc.id}`))
    await s.context.setOffline(true)
    const column = s.page.getByRole('region', { name: 'A fazer' })
    await column.getByRole('button', { name: 'Adicionar tarefa' }).click()
    await column.getByRole('textbox', { name: 'Nova tarefa em A fazer' }).fill('sem rede')
    await s.page.keyboard.press('Enter')
    await s.page.getByText('Sem conexão. 1 alteração para enviar.').first().waitFor()
    await s.page.goto(`${base}/#/e/${s.id}/docs/${doc.id}`)
    await until('o texto do doc', async () => (await s.page.getByLabel('Texto do doc em Markdown').inputValue()) === 'Portão 12')
    await s.context.setOffline(false)
    await until('a tarefa no servidor', () => s.task('sem rede'))
    await s.context.close()
  })
})
