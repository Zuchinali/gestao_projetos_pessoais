// As telas novas: caixa de entrada, compartilhar, atalhos do ícone, backups, ajustes e o aviso com o app fechado.
// Servidor próprio, num banco em arquivo (voltar a um backup troca os dados de todo mundo). Rode com "npm run test:e2e".
import assert from 'node:assert/strict'
import { createECDH, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Browser, type Page } from 'playwright-core'
import { createApp } from '../../server/app.ts'
import { dailyBackup } from '../../server/backup.ts'
import { openDb } from '../../server/db.ts'
import { today } from '../../src/dates.ts'

const WAIT = Number(process.env.E2E_ESPERA) || 10_000
const PASSWORD = randomBytes(12).toString('hex')
let reason = ''
let browser: Browser | null = null
for (const channel of ['msedge', 'chrome']) {
  browser ??= await chromium.launch({ channel, headless: true }).catch((err) => ((reason = String(err).split('\n')[0]!), null))
}
const opts = { timeout: 60_000, skip: browser ? false : `Nem o Edge nem o Chrome abriram, teste de tela pulado. ${reason}` }
const root = mkdtempSync(join(tmpdir(), 'projetos-e2e-'))
const db = openDb(join(root, 'projetos.db'))
const place = { dir: join(root, 'backups'), name: 'projetos' }
const server = createApp({ db, password: PASSWORD, dist: resolve(import.meta.dirname, '../../dist'), backups: place })
let base = ''
let page: Page
let cookie = ''
const errors: string[] = []

async function enter(password: string) {
  const context = await browser!.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true })
  const p = await context.newPage()
  p.setDefaultTimeout(WAIT)
  p.on('pageerror', (e) => errors.push(String(e)))
  await p.goto(base)
  await p.getByLabel('Senha', { exact: true }).fill(password)
  await p.getByRole('button', { name: 'Entrar' }).click()
  await p.locator('.login-dialog').waitFor({ state: 'detached' })
  return p
}
const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}/api/${path}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  assert.ok(res.ok, `${method} ${path}: ${res.status}`)
  return (await res.json()) as any
}
async function until(what: string, fn: () => Promise<unknown>) {
  for (const end = Date.now() + WAIT; !(await fn()); await sleep(50)) assert.ok(Date.now() < end, `Esperei demais por: ${what}`)
}
const keepCookie = async () => {
  cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
}
const toast = (text: string | RegExp) => page.locator('.toast', { hasText: text }).last()
let space: { id: number }

before(async () => {
  if (!browser) return
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://localhost:${(server.address() as AddressInfo).port}`
  page = await enter(PASSWORD)
  await keepCookie()
})
after(async () => {
  await browser?.close()
  server.close()
  server.closeAllConnections()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

test('caixa de entrada: anota sem ter espaço nenhum, edita, exclui com volta e manda para um espaço', opts, async () => {
  await page.getByRole('button', { name: 'Anotar' }).click()
  await page.getByLabel('Texto').fill('Ligar para o pintor')
  await page.keyboard.press('Enter')
  await toast('Guardado na caixa de entrada').getByRole('button', { name: 'Ver' }).click()
  await page.getByText('Ligar para o pintor').waitFor()
  space = await api('POST', 'spaces', { name: 'Reforma', color: '#2f6fde' })
  await page.reload()
  await page.getByRole('link', { name: 'Caixa de entrada 1 para organizar' }).waitFor()

  await page.getByRole('button', { name: 'Excluir: Ligar para o pintor' }).click()
  await page.getByText('A caixa de entrada está vazia').waitFor()
  await toast('Excluído da caixa').getByRole('button', { name: 'Desfazer' }).click()
  await page.getByRole('button', { name: 'Organizar: Ligar para o pintor' }).click()
  await page.getByLabel('Texto').fill('Ligar para a pintora')
  await page.getByRole('button', { name: 'Tarefa', exact: true }).click()
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await toast('Virou tarefa').getByRole('button', { name: 'Abrir' }).click()
  await page.getByRole('dialog').getByLabel('Título').waitFor()
  assert.deepEqual((await api('GET', `spaces/${space.id}`)).tasks.map((t: any) => t.title), ['Ligar para a pintora'])
  assert.deepEqual(await api('GET', 'inbox'), [])
})

test('caixa de entrada: anotado sem conexão aparece na hora e vai quando ela volta', opts, async () => {
  await page.goto(`${base}/#/entrada`)
  await page.context().setOffline(true)
  await page.keyboard.press('i')
  await page.getByLabel('Texto').fill('ideia no metrô')
  await page.keyboard.press('Enter')
  await page.getByText('aguardando envio').waitFor()
  await page.context().setOffline(false)
  await page.getByRole('button', { name: 'Organizar: ideia no metrô' }).waitFor()
})

test('anotação recusada pelo servidor: o aviso deixa copiar o texto; organizar pelo teclado leva o foco à linha vizinha', opts, async () => {
  const gone = await api('POST', 'spaces', { name: 'Some', color: '#2f6fde' })
  await page.goto(`${base}/#/entrada`)
  await page.reload()
  await page.getByRole('button', { name: 'Organizar: ideia no metrô' }).waitFor()
  await page.keyboard.press('i')
  await page.getByLabel('Texto').fill('texto precioso')
  await page.getByRole('button', { name: 'Doc', exact: true }).click()
  await page.getByRole('combobox', { name: 'Espaço' }).selectOption({ label: 'Some' })
  await api('DELETE', `spaces/${gone.id}`)
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await page.getByRole('button', { name: 'Copiar o texto' }).waitFor()
  await page.reload()

  await api('POST', 'inbox', { text: 'vai virar tarefa' })
  await page.reload()
  await page.getByRole('button', { name: 'Organizar: vai virar tarefa' }).click()
  await page.getByRole('button', { name: 'Guardar', exact: true }).press('Enter')
  await toast('Virou tarefa').waitFor()
  await until('o foco na vizinha', () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Organizar: ideia no metrô'))
})

test('compartilhar: um link já vem como bookmark, no último espaço, e recarregar não repete', opts, async () => {
  await page.goto(`${base}/compartilhar?${new URLSearchParams({ title: 'Tinta boa', text: 'Tinta boa https://exemplo.com/tinta' })}`)
  assert.equal(await page.getByLabel('Texto').inputValue(), 'Tinta boa https://exemplo.com/tinta')
  assert.equal(await page.getByRole('button', { name: 'Bookmark' }).getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: 'Guardar', exact: true }).click()
  await toast('Virou bookmark').waitFor()
  assert.deepEqual((await api('GET', `spaces/${space.id}`)).bookmarks.map((b: any) => [b.title, b.url]), [['Tinta boa', 'https://exemplo.com/tinta']])
  await page.reload()
  await page.getByRole('heading', { name: 'Hoje', level: 1 }).waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
})

test('atalhos do ícone: nova tarefa e busca abrem direto; o número de pendências vai para o ícone', opts, async () => {
  await page.goto(`${base}/?acao=buscar`)
  await page.getByRole('combobox').waitFor()
  await page.goto(`${base}/?acao=tarefa`)
  await page.getByRole('dialog', { name: 'Nova tarefa' }).waitFor()
  const { statuses } = await api('GET', `spaces/${space.id}`)
  await api('POST', 'tasks', { space_id: space.id, status_id: statuses[0].id, title: 'Pagar', due_date: today() })
  await page.addInitScript(() => {
    ;(navigator as any).setAppBadge = async (n: number) => void ((window as any).numero = n)
  })
  await page.goto(`${base}/#/hoje`)
  await page.reload()
  await page.waitForFunction(() => (window as any).numero === 1)
})

test('backups: baixar tira o lembrete, e voltar para uma cópia guarda antes o estado de agora', opts, async () => {
  dailyBackup(db, place.dir, 14, new Date(2026, 0, 5), place.name)
  await api('POST', 'inbox', { text: 'depois da cópia' })
  await page.goto(`${base}/#/backups`)
  await page.reload()
  await page.getByRole('link', { name: /Backups nunca baixado/ }).waitFor()
  const down = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Baixar backup de agora' }).click()
  assert.equal((await down).suggestedFilename(), `projetos-${today()}.db`)
  const file = await (await down).path()
  await page.getByRole('link', { name: /Backups baixado hoje/ }).waitFor()

  await page.getByRole('button', { name: /^Voltar para esta cópia: 5 jan/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Voltar para esta cópia' }).click()
  await until('a cópia voltar', async () => (await api('GET', 'inbox')).every((i: any) => i.text !== 'depois da cópia'))
  await page.waitForURL((u) => u.hash !== '#/backups') // o app recarrega sozinho
  await page.goto(`${base}/#/backups`)
  await page.getByText('como estava antes de voltar').waitFor()

  await page.getByLabel('Arquivo do backup').setInputFiles(file)
  await toast('Cópia enviada').waitFor()
  await page.getByText('enviada por você').waitFor()
})

test('ajustes: o endereço do calendário liga, abre sem senha e desliga', opts, async () => {
  await page.goto(`${base}/#/ajustes`)
  await page.getByRole('button', { name: 'Criar endereço' }).click()
  const url = await page.getByLabel('Endereço').inputValue()
  assert.match(await (await fetch(url)).text(), /SUMMARY:Pagar/)
  await page.getByRole('region').or(page.locator('.panel', { hasText: 'Prazos no calendário' })).last().getByRole('button', { name: 'Desligar' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Desligar' }).click()
  await page.getByRole('button', { name: 'Criar endereço' }).waitFor()
  assert.equal((await fetch(url)).status, 404)
})

test('ajustes: trocar a senha mantém este aparelho dentro e tira o outro', opts, async () => {
  const other = await enter(PASSWORD)
  const next = randomBytes(12).toString('hex')
  const [now, nova, again] = [page.getByLabel('Senha atual'), page.getByLabel(/^Senha nova \(/), page.getByLabel('Senha nova, de novo')]
  await now.fill('errada')
  await nova.fill(next)
  await again.fill(`${next}x`)
  await page.getByRole('button', { name: 'Trocar senha' }).click()
  await page.getByText('não são iguais').waitFor()
  await again.fill(next)
  await page.getByRole('button', { name: 'Trocar senha' }).click()
  await page.getByText('A senha atual está incorreta.').waitFor()
  await now.fill(PASSWORD)
  await page.getByRole('button', { name: 'Trocar senha' }).click()
  await toast('Senha trocada').waitFor()
  await page.reload()
  await page.getByRole('heading', { name: 'Ajustes' }).waitFor()
  assert.equal(await page.locator('.login-dialog').count(), 0)
  await other.reload()
  await other.locator('.login-dialog').waitFor()
  await other.context().close()
  await keepCookie()
})

test('aviso da manhã: liga, muda a hora e desliga; a mensagem que chega com o app fechado vira notificação', opts, async () => {
  const device = createECDH('prime256v1')
  device.generateKeys()
  const context = page.context()
  await context.grantPermissions(['notifications'], { origin: base })
  // O navegador de teste não fala com o serviço de avisos: a inscrição é de mentira, o resto é o caminho de verdade.
  await context.addInitScript((keys) => {
    let sub: any = null
    PushManager.prototype.getSubscription = async () => sub
    ;(PushManager.prototype as any).subscribe = async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/teste'
      return (sub = { endpoint, options: { applicationServerKey: new ArrayBuffer(0) }, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => ((sub = null), true) })
    }
  }, { p256dh: device.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') })
  await page.goto(`${base}/#/ajustes`)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await page.getByRole('button', { name: 'Ligar neste aparelho' }).click()
  await toast('Aviso da manhã ligado').waitFor()
  await page.getByLabel('Hora').focus()
  await page.keyboard.press('ArrowUp')
  const rows = () => db.prepare('SELECT hour, tz FROM push').all().map((r) => ({ ...r }))
  await until('a hora nova', async () => (rows()[0] as any)?.hour === 7)
  assert.equal(rows().length, 1)
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'SELECT', 'o foco fica no campo da hora')
  await page.getByRole('button', { name: 'Sair dos outros aparelhos' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Sair dos outros' }).click()
  await toast('Os outros aparelhos saíram').waitFor()
  await until('o aviso deste aparelho continuar', async () => (rows()[0] as any)?.hour === 7)
  await keepCookie()

  const cdp = await context.newCDPSession(page)
  const registration = new Promise<string>((r) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => e.registrations[0] && r(e.registrations[0].registrationId)))
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId: await registration, data: JSON.stringify({ body: '3 atrasadas e 2 para hoje', count: 5 }) })
  const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.data.url]))
  // O lembrete local do dia pode já estar na tela: com a mesma etiqueta, a mensagem toma o lugar dele.
  await until('a notificação', async () => (await shown()).some((n) => n[1] === '3 atrasadas e 2 para hoje'))
  assert.deepEqual(await shown(), [['Projetos', '3 atrasadas e 2 para hoje', '/#/hoje']])

  const off = () => page.locator('.panel', { hasText: 'Aviso da manhã' }).getByRole('button', { name: 'Desligar' }).click()
  await off()
  await page.getByRole('button', { name: 'Ligar neste aparelho' }).waitFor()
  assert.deepEqual(rows(), [])
  // Desligar vale também sem conexão: a inscrição sai do navegador.
  await page.getByRole('button', { name: 'Ligar neste aparelho' }).click()
  await until('ligar de novo', async () => rows().length)
  await context.setOffline(true)
  await off()
  await page.getByRole('button', { name: 'Ligar neste aparelho' }).waitFor()
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).pushManager.getSubscription()), null)
  await context.setOffline(false)
})

test('nenhum erro de JavaScript nas telas novas', opts, () => assert.deepEqual(errors, []))
