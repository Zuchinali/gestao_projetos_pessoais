// Capturas de tela para conferência humana: node test/e2e/capturas.ts
// Usa a pasta dist (gere antes com "npx vite build" ou "npm run test:e2e"), sobe o servidor em memória com os dados de
// scripts/semear.ts numa porta livre e grava os PNG em test/e2e/capturas/, que fica fora do git.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { chromium, type Locator } from 'playwright-core'
import { seed } from '../../scripts/semear.ts'
import { createApi } from '../../server/api.ts'
import { createApp } from '../../server/app.ts'
import { openDb } from '../../server/db.ts'
import type { Doc, FileInfo, Space, SpaceData } from '../../shared/types.ts'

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
const pedir = <T>(metodo: string, caminho: string, corpo: Record<string, unknown> = {}, consulta: Record<string, string> = {}) =>
  createApi(db)(metodo, caminho, new URLSearchParams(consulta), corpo) as T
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
// Anexos: a tarefa semeada com uma imagem e um texto. A mesma imagem entra num doc, depois do primeiro parágrafo; e um
// doc novo, que nenhuma janela abre, serve para a tela "sem conexão e nunca aberto aqui".
const anexada = tasks.find((t) => t.files > 1)!
const { data: imagem } = db.prepare("SELECT data FROM files WHERE type = 'image/png'").get() as { data: Uint8Array }
const ilustrado = ler<Doc>(`docs/${docs.findLast((d) => d.id !== doc.id)!.id}`)
const noDoc = pedir<FileInfo>('POST', 'files', { data: imagem }, { kind: 'doc', id: String(ilustrado.id), name: 'esboço da tela.png' })
const [titulo, ...resto] = ilustrado.content.split('\n')
pedir('PATCH', `docs/${ilustrado.id}`, { content: [titulo, '', `![${noDoc.name}](/api/files/${noDoc.id})`, ...resto].join('\n'), rev: ilustrado.rev })
const nuncaAberto = pedir<Doc>('POST', 'docs', { space_id: espaco.id, title: 'Roteiro da visita', content: 'Chegar às 9h.' })
// Mexido "ontem": em tela larga a aba Docs abre sozinha o doc mexido por último, e este não pode ser aberto por ninguém.
db.prepare('UPDATE docs SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 864e5).toISOString(), nuncaAberto.id)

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
      const foto = async (tela: string, alvo = page) => {
        await alvo.evaluate(() => document.fonts.ready.then(() => {}))
        // O ponteiro fica onde foi o último clique: fora do caminho, para nada sair com cara de "mouse em cima".
        await alvo.mouse.move(0, 0)
        const arquivo = `${tela}-${largura}x${altura}-${nome}.png`
        // animations: 'disabled' leva as entradas suaves (janela, painel, gaveta) direto ao fim.
        await alvo.screenshot({ path: resolve(pasta, arquivo), animations: 'disabled' })
        console.log(arquivo)
      }
      /** Espera as imagens de dentro de `onde` carregarem: a miniatura e a imagem do doc vêm do servidor. */
      const carregadas = (onde: Locator) => onde.locator('img').evaluateAll((lista) =>
        Promise.all(lista.map((img) => (img as HTMLImageElement).decode())).then(() => {}))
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
      // O menu aberto, com a etiqueta marcada: os grupos "Etiqueta", "Prioridade" e "Prazo", cada um com o seu rótulo.
      await filtro.getByRole('button', { name: /^Filtrar/ }).click()
      await page.getByRole('menu', { name: /^Filtrar/ }).getByRole('group', { name: 'Prioridade' }).waitFor()
      await foto('filtro-menu')
      await page.keyboard.press('Escape')
      await filtro.getByRole('button', { name: 'Limpar' }).click()

      await page.goto(`${base}/#/e/${espaco.id}/quadro/${tarefa.id}`)
      const painel = page.getByRole('dialog', { name: tarefa.title })
      await painel.getByLabel('Título', { exact: true }).waitFor()
      await foto('painel')
      await painel.getByRole('button', { name: 'Fechar' }).click()
      await painel.waitFor({ state: 'detached' })

      // Painel com anexos: a imagem com miniatura e o arquivo com ícone. Fechado, o cartão dela mostra o clipe com o número.
      await page.goto(`${base}/#/e/${espaco.id}/quadro/${anexada.id}`)
      const comAnexos = page.getByRole('dialog', { name: anexada.title })
      await comAnexos.locator('.file-row').nth(1).waitFor()
      await comAnexos.locator('.tp-files').scrollIntoViewIfNeeded()
      await carregadas(comAnexos.locator('.tp-files'))
      await foto('painel-anexos')
      await comAnexos.getByRole('button', { name: 'Fechar' }).click()
      await comAnexos.waitFor({ state: 'detached' })
      await page.locator('.bd-card', { hasText: anexada.title }).scrollIntoViewIfNeeded()
      await foto('quadro-clipe')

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

      // Doc com imagem: o texto em edição (com a barra que ganhou o botão "Imagem") e a leitura.
      await page.goto(`${base}/#/e/${espaco.id}/docs/${ilustrado.id}`)
      const modo = (rotulo: string) => page.getByRole('group', { name: 'Modo de exibição' }).getByRole('button', { name: rotulo }).click()
      await modo('Editar')
      await page.getByRole('button', { name: 'Imagem', exact: true }).waitFor()
      await foto('doc-imagem-edicao')
      await modo('Visualizar')
      const leitura = page.getByRole('region', { name: 'Visualização' })
      await leitura.locator('img').waitFor()
      await carregadas(leitura)
      await foto('doc-imagem-leitura')
      await modo('Editar')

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

      // Nova versão: numa janela com o relógio do Playwright, a olhada do app em "/" recebe um HTML que cita outro
      // script; um minuto depois sai o aviso, que fica até ser dispensado.
      const outra = await context.newPage()
      outra.setDefaultTimeout(15_000)
      await outra.clock.install()
      await outra.goto(`${base}/#/e/${espaco.id}/quadro`)
      await outra.locator('[aria-roledescription="cartão"]').first().waitFor()
      await outra.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
      const html = (await (await fetch(base)).text()).replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-outraversao.js')
      await context.route(`${base}/`, (r) => (r.request().resourceType() === 'fetch' ? r.fulfill({ contentType: 'text/html', body: html }) : r.fallback()))
      await outra.clock.fastForward(61_000)
      await outra.locator('.toast', { hasText: 'Nova versão disponível' }).waitFor()
      await foto('nova-versao', outra)
      await context.unroute(`${base}/`)
      await outra.close()

      // Sem conexão, depois de uma visita normal: o app abre com o que o aparelho guardou e avisa no topo. O doc que
      // este aparelho nunca abriu diz isso; e "Sair" pergunta antes.
      await page.goto(`${base}/#/e/${espaco.id}/quadro`)
      await page.locator('[aria-roledescription="cartão"]').first().waitFor()
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
      await context.setOffline(true)
      await page.reload()
      await page.locator('[aria-roledescription="cartão"]').first().waitFor()
      await page.locator('.save-state.offline').first().waitFor()
      await foto('sem-conexao')
      await page.goto(`${base}/#/e/${espaco.id}/docs/${nuncaAberto.id}`)
      await page.getByText('Este doc ainda não foi aberto neste aparelho.').waitFor()
      await foto('sem-conexao-doc')
      // No celular o "Sair" fica na gaveta de espaços.
      if (largura <= 760) await page.getByRole('button', { name: 'Espaços', exact: true }).click()
      await page.getByRole('button', { name: 'Sair' }).click()
      await page.getByRole('alertdialog', { name: 'Sair sem conexão?' }).waitFor()
      await foto('sem-conexao-sair')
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
