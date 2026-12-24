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
import type { Doc, Space, SpaceData } from '../../shared/types.ts'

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
const pedir = <T>(metodo: string, caminho: string, corpo: Record<string, unknown> = {}) => createApi(db)(metodo, caminho, new URLSearchParams(), corpo) as T
const ler = <T>(caminho: string) => pedir<T>('GET', caminho)
const espacos = ler<Space[]>('spaces')
const espaco = espacos[0]!
const { tasks, docs, bookmarks } = ler<SpaceData>(`spaces/${espaco.id}`)
const tarefa = tasks.find((t) => t.description && t.subtasks.length) ?? tasks[0]!

// Histórico: a primeira gravação de um doc guarda o texto de antes, e a que encolhe muito também. São duas versões; no
// fim o doc volta ao texto original.
const doc = docs.map((d) => ler<Doc>(`docs/${d.id}`)).find((d) => d.content.length > 1500)!
let rev = doc.rev
for (const content of [doc.content.slice(0, doc.content.length / 2), 'Resumo.', doc.content]) {
  rev = pedir<Doc>('PATCH', `docs/${doc.id}`, { content, rev }).rev
}
// Lixeira: uma tarefa (excluída "ontem", para sair em outro grupo), um doc, um bookmark e um espaço inteiro.
const { trash_id } = pedir<{ trash_id: number }>('DELETE', `tasks/${tasks.findLast((t) => t !== tarefa)!.id}`)
db.prepare('UPDATE trash SET deleted_at = ? WHERE id = ?').run(new Date(Date.now() - 864e5).toISOString(), trash_id)
pedir('DELETE', `docs/${docs.find((d) => d.id !== doc.id)!.id}`)
pedir('DELETE', `bookmarks/${bookmarks[0]!.id}`)
pedir('DELETE', `spaces/${espacos.at(-1)!.id}`)
// Planejar no tempo: a tarefa semeada que começa antes de a bloqueadora terminar passa também a repetir. O painel dela
// mostra o "Repetir" preenchido, "Bloqueada por" com o aviso de conflito e "Bloqueia"; o cartão, o selo e o ícone.
const porId = new Map(tasks.map((t) => [t.id, t]))
const bloqueada = tasks.find((t) => t.start_date && t.blocked_by.some((id) => (porId.get(id)?.due_date ?? '') > t.start_date!))!
pedir('PATCH', `tasks/${bloqueada.id}`, { repeat: 'week' })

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
      // O lembrete do dia sai na primeira leitura da agenda. Fotografado, é dispensado, para não sair nas outras capturas.
      const lembrete = page.locator('.toast', { has: page.getByRole('button', { name: 'Ver' }) })
      await lembrete.waitFor()
      await foto('lembrete')
      await lembrete.getByRole('button', { name: 'Dispensar' }).click()
      await lembrete.waitFor({ state: 'detached' })
      await foto('quadro')

      // As duas janelas abrem pelo atalho, que vale em qualquer largura (o botão "Atalhos" fica na gaveta no celular).
      for (const [tecla, janela, arquivo] of [['n', 'Nova tarefa', 'nova-tarefa'], ['?', 'Atalhos', 'atalhos']] as const) {
        await page.keyboard.press(tecla)
        await page.getByRole('dialog', { name: janela, exact: true }).waitFor()
        await foto(arquivo)
        await page.keyboard.press('Escape')
        await page.getByRole('dialog', { name: janela, exact: true }).waitFor({ state: 'detached' })
      }

      // Busca (Ctrl+K, em qualquer largura): vazia lista os espaços e as ações; com texto, soma o que o servidor achar.
      const busca = page.getByRole('dialog', { name: 'Buscar', exact: true })
      await page.keyboard.press('Control+k')
      await busca.getByRole('option').first().waitFor()
      await foto('paleta')
      await busca.getByRole('combobox').fill('reuniao')
      await busca.getByText(/\d+ resultados?/).waitFor()
      await foto('busca')
      await page.keyboard.press('Escape')
      await busca.waitFor({ state: 'detached' })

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

      // Painel da tarefa bloqueada: o campo "Repetir"; depois a seção de dependências, e a busca do campo dela aberta.
      await page.goto(`${base}/#/e/${espaco.id}/quadro/${bloqueada.id}`)
      const dependente = page.getByRole('dialog', { name: bloqueada.title })
      await dependente.getByLabel('Repetir', { exact: true }).waitFor()
      await foto('painel-repetir')
      const campo = dependente.getByRole('combobox', { name: 'Adicionar tarefa que bloqueia esta' })
      await campo.scrollIntoViewIfNeeded()
      await foto('painel-dependencias')
      await campo.fill('reuniao')
      await dependente.getByRole('listbox').getByRole('option').first().waitFor()
      await foto('painel-dependencias-busca')
      await dependente.getByRole('button', { name: 'Fechar' }).click()
      await dependente.waitFor({ state: 'detached' })
      // De volta ao quadro: o cartão com o selo "bloqueada" e o ícone de repetição.
      await page.locator('.bd-card', { hasText: bloqueada.title }).scrollIntoViewIfNeeded()
      await foto('quadro-bloqueada')

      await aba('Gantt')
      await page.getByRole('list', { name: 'Tarefas com data' }).waitFor()
      await foto('gantt')
      // As linhas de dependência e a tarefa em conflito de datas.
      await page.locator('svg.gantt-links path.clash').waitFor({ state: 'attached' })
      // Só para baixo: a linha tem a largura do gráfico inteiro, e a rolagem de lado continua em "hoje".
      await page.locator('li.gantt-row', { hasText: bloqueada.title }).evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
      await foto('gantt-dependencias')

      await aba('Docs')
      const docs = page.getByRole('navigation', { name: 'Docs' }).getByRole('link')
      await docs.first().waitFor()
      // No celular a lista e o doc aberto são telas separadas.
      if (largura <= 760) await foto('docs-lista')
      await docs.first().click()
      await page.getByLabel('Texto do doc em Markdown').waitFor()
      await foto('docs')

      // Histórico do doc que ganhou versões: a lista e, escolhida a mais antiga, o texto dela.
      await page.goto(`${base}/#/e/${espaco.id}/docs/${doc.id}`)
      await page.getByRole('article', { name: doc.title }).getByRole('button', { name: 'Opções do doc' }).click()
      await page.getByRole('menuitem', { name: 'Histórico' }).click()
      const historico = page.getByRole('dialog', { name: 'Histórico' })
      const versoes = historico.getByRole('list', { name: 'Versões' }).getByRole('button')
      await versoes.first().waitFor()
      await foto('historico')
      await versoes.last().click()
      await historico.getByRole('region', { name: 'Texto desta versão' }).waitFor()
      await foto('historico-versao')
      await page.keyboard.press('Escape')
      await historico.waitFor({ state: 'detached' })

      // A gaveta de espaços só existe até 760px; acima disso a barra lateral é fixa e já sai nas outras capturas.
      if (largura <= 760) {
        await aba('Quadro')
        await page.getByRole('button', { name: 'Espaços', exact: true }).click()
        await page.locator('.main[inert]').waitFor({ state: 'attached' })
        await foto('gaveta')
      }

      // Hoje: o começo da tela e, numa janela alta o bastante para não rolar, as quatro seções de uma vez.
      // Trocar de rota fecha a gaveta do celular.
      await page.goto(`${base}/#/hoje`)
      await page.locator('.main:not([inert]) .today-row').first().waitFor()
      await foto('hoje')
      const inteira = await page.evaluate(() => {
        const view = document.querySelector('.view')!
        return Math.ceil(view.getBoundingClientRect().top + view.scrollHeight)
      })
      await page.setViewportSize({ width: largura, height: inteira })
      await foto('hoje-inteira')
      await page.setViewportSize({ width: largura, height: altura })

      // Lixeira com itens.
      await page.goto(`${base}/#/lixeira`)
      await page.locator('.main:not([inert]) .trash-row').first().waitFor()
      await foto('lixeira')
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
