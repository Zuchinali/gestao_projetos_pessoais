// Capturas de tela para conferência humana: node test/e2e/capturas.ts
// Usa a pasta dist (gere antes com "npx vite build" ou "npm run test:e2e"), sobe o servidor em memória com os dados de
// scripts/semear.ts numa porta livre e grava os PNG em test/e2e/capturas/, que fica fora do git.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { seed } from '../../scripts/semear.ts'
import { createApi } from '../../server/api.ts'
import { createApp } from '../../server/app.ts'
import { openDb } from '../../server/db.ts'
import type { Space, SpaceData } from '../../shared/types.ts'

const sair = (msg: string): never => {
  console.error(msg)
  process.exit(1)
}
const dist = resolve(import.meta.dirname, '../../dist')
if (!existsSync(resolve(dist, 'index.html'))) sair('Falta a pasta dist: rode "npx vite build" antes.')
const pasta = resolve(import.meta.dirname, 'capturas')
mkdirSync(pasta, { recursive: true })

const senha = randomBytes(12).toString('hex')
const db = openDb(':memory:')
seed(db, { tarefas: 120 })
// O primeiro espaço é o grande. A tarefa do painel é a primeira dele com descrição e subtarefas.
const ler = <T>(caminho: string) => createApi(db)('GET', caminho, new URLSearchParams(), {}) as T
const espaco = ler<Space[]>('spaces')[0]!
const { tasks } = ler<SpaceData>(`spaces/${espaco.id}`)
const tarefa = tasks.find((t) => t.description && t.subtasks.length) ?? tasks[0]!

const browser =
  (await chromium.launch({ channel: 'msedge' }).catch(() => null)) ??
  (await chromium.launch({ channel: 'chrome' }).catch(() => sair('Nem o Edge nem o Chrome abriram.')))
const server = createApp({ db, password: senha, dist })
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

try {
  for (const [largura, altura] of [[1280, 800], [375, 812]] as const) {
    for (const [tema, nome] of [['light', 'claro'], ['dark', 'escuro']] as const) {
      const context = await browser.newContext({ viewport: { width: largura, height: altura } })
      // Antes de a página carregar: public/theme.js lê esta escolha e põe data-theme no <html>.
      await context.addInitScript((t) => localStorage.setItem('tema', t), tema)
      const page = await context.newPage()
      page.setDefaultTimeout(15_000)
      const foto = async (tela: string) => {
        await page.evaluate(() => document.fonts.ready.then(() => {}))
        // O ponteiro fica onde foi o último clique: fora do caminho, para nada sair com cara de "mouse em cima".
        await page.mouse.move(0, 0)
        const arquivo = `${tela}-${largura}x${altura}-${nome}.png`
        // animations: 'disabled' leva as entradas suaves (janela, painel, gaveta) direto ao fim.
        await page.screenshot({ path: resolve(pasta, arquivo), animations: 'disabled' })
        console.log(arquivo)
      }
      const aba = (rotulo: string) => page.getByRole('navigation', { name: 'Seções do espaço' }).getByRole('link', { name: rotulo }).click()

      await page.goto(base)
      await page.getByLabel('Senha').fill(senha)
      await page.getByLabel('Senha').press('Enter')
      await page.locator('[aria-roledescription="cartão"]').first().waitFor()
      await foto('quadro')

      // As duas janelas abrem pelo atalho, que vale em qualquer largura (o botão "Atalhos" fica na gaveta no celular).
      for (const [tecla, janela, arquivo] of [['n', 'Nova tarefa', 'nova-tarefa'], ['?', 'Atalhos', 'atalhos']] as const) {
        await page.keyboard.press(tecla)
        await page.getByRole('dialog', { name: janela, exact: true }).waitFor()
        await foto(arquivo)
        await page.keyboard.press('Escape')
        await page.getByRole('dialog', { name: janela, exact: true }).waitFor({ state: 'detached' })
      }

      // Filtro ligado dos dois jeitos: texto sem acento no campo e uma etiqueta pelo menu. Nos dados semeados sobram 2 cartões.
      const filtro = page.getByRole('search', { name: 'Filtrar tarefas' })
      await filtro.getByRole('searchbox').fill('reuniao')
      await filtro.getByRole('button', { name: 'Filtrar' }).click()
      await page.getByRole('menuitemradio', { name: 'cliente', exact: true }).click()
      await filtro.getByText(/[1-9]\d* de \d+/).waitFor()
      await foto('quadro-filtro')
      await filtro.getByRole('button', { name: 'Limpar' }).click()

      await page.goto(`${base}/#/e/${espaco.id}/quadro/${tarefa.id}`)
      const painel = page.getByRole('dialog', { name: tarefa.title })
      await painel.getByLabel('Título', { exact: true }).waitFor()
      await foto('painel')
      await painel.getByRole('button', { name: 'Fechar' }).click()
      await painel.waitFor({ state: 'detached' })

      await aba('Gantt')
      await page.getByRole('list', { name: 'Tarefas com data' }).waitFor()
      await foto('gantt')

      await aba('Docs')
      const docs = page.getByRole('navigation', { name: 'Docs' }).getByRole('link')
      await docs.first().waitFor()
      // No celular a lista e o doc aberto são telas separadas.
      if (largura <= 760) await foto('docs-lista')
      await docs.first().click()
      await page.getByLabel('Texto do doc em Markdown').waitFor()
      await foto('docs')

      // A gaveta de espaços só existe até 760px; acima disso a barra lateral é fixa e já sai nas outras capturas.
      if (largura <= 760) {
        await aba('Quadro')
        await page.getByRole('button', { name: 'Espaços', exact: true }).click()
        await page.locator('.main[inert]').waitFor({ state: 'attached' })
        await foto('gaveta')
      }
      await context.close()
    }
  }
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
  db.close()
}
console.log(`Capturas em ${pasta}`)
