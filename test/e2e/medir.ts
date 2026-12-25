// Medição de desempenho: node test/e2e/medir.ts [--cpu 4] [--dist pasta]
// Mede a versão compilada (gere antes com "npx vite build") sobre o servidor de verdade, em 127.0.0.1 numa porta livre,
// com o banco de scripts/semear.ts numa pasta temporária: 1.000 tarefas, 600 delas no primeiro espaço e 500 na primeira
// coluna dele. Imprime uma tabela com as medianas. --cpu N deixa o navegador N vezes mais lento (4 é perto de um celular).
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { cpus, release, tmpdir, totalmem, type } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import { seed } from '../../scripts/semear.ts'
import { createApp } from '../../server/app.ts'
import { openDb } from '../../server/db.ts'
import type { Space, SpaceData } from '../../shared/types.ts'

const sair = (msg: string): never => {
  console.error(msg)
  process.exit(1)
}
const uso = 'Uso: node test/e2e/medir.ts [--cpu N] [--dist pasta], com N de 1 a 20.'
const args = (() => {
  try {
    return parseArgs({ options: { cpu: { type: 'string', default: '1' }, dist: { type: 'string', default: resolve(import.meta.dirname, '../../dist') } } }).values
  } catch {
    return sair(uso)
  }
})()
const lento = Number(args.cpu)
if (!(lento >= 1 && lento <= 20)) sair(uso)
// --dist: outra versão compilada, para comparar duas lado a lado.
const dist = resolve(args.dist)
if (!existsSync(resolve(dist, 'index.html'))) sair(`Falta ${resolve(dist, 'index.html')}: rode "npx vite build" antes.`)

const mediana = (lista: number[]) => lista.toSorted((a, b) => a - b)[Math.floor(lista.length / 2)]!
const num = (n: number, casas = 0) => n.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })
const linha = (rotulo: string, ...valores: string[]) => console.log(`  ${rotulo.padEnd(46)}${valores.map((v) => v.padStart(15)).join('')}`)

const browser =
  (await chromium.launch({ channel: 'msedge' }).catch(() => null)) ??
  (await chromium.launch({ channel: 'chrome' }).catch(() => sair('Nem o Edge nem o Chrome abriram.')))
const pasta = mkdtempSync(join(tmpdir(), 'medir-'))
// A limpeza fica na saída do processo, e não no finally: num Ctrl+C o Playwright fecha o navegador e encerra o processo
// (código 130) com o finally ainda parado em browser.close(). Vale também se o banco ou o servidor falharem ao abrir.
process.on('exit', () => {
  try {
    db.close()
  } catch {
    // o banco não chegou a abrir
  }
  rmSync(pasta, { recursive: true, force: true, maxRetries: 5 })
})
// As esperas dentro da página não têm limite de tempo: emperrada, a medição termina sozinha e diz por quê. Inteira, ela
// leva perto de 40 s; com --cpu 4, 80 s; com --cpu 20, 11 minutos.
setTimeout(() => sair(`A medição passou de ${5 * lento} minutos.`), 300_000 * lento).unref()
const db = openDb(join(pasta, 'medir.db'))
const { tarefas } = seed(db, { tarefas: 1000 })
const senha = randomBytes(12).toString('hex')
const server = createApp({ db, password: senha, dist })

/** O que `instrumento` e `medir` deixam na página. */
type Janela = { __aberto?: number; __react: { cartoes: number; componentes: number }; __quadro: Promise<number> }

/**
 * Roda dentro da página, antes do app. Anota em `__aberto` quando o quadro do espaço grande ficou desenhado (ms desde o
 * começo da navegação) e conta, em `__react`, o que o React redesenha a cada mudança de tela.
 * A contagem usa o gancho que o React oferece às ferramentas de desenvolvedor, que existe também na versão compilada: a
 * cada mudança ele entrega a árvore nova. Um componente foi redesenhado se é novo ou se tem a marca de trabalho feito
 * (flags & 1); subárvore reaproveitada inteira (mesmo filho de antes) não é visitada. Cartão = componente cujo elemento
 * é o <li class="bd-card">.
 */
function instrumento() {
  type Fibra = { tag: number; flags: number; type: unknown; child: Fibra | null; sibling: Fibra | null; alternate: Fibra | null; memoizedProps: { className?: unknown } | null }
  const w = window as unknown as Janela & { __REACT_DEVTOOLS_GLOBAL_HOOK__: object }
  const olhar = (): unknown =>
    document.querySelectorAll('[aria-roledescription="cartão"]').length >= 500
      ? setTimeout(() => (w.__aberto = performance.now()))
      : requestAnimationFrame(olhar)
  olhar()
  const react = (w.__react = { cartoes: 0, componentes: 0 })
  const contar = (f: Fibra, antes: Fibra | null) => {
    // 0 e 15: componente de função, puro ou com memo.
    if ((f.tag === 0 || f.tag === 15) && (!antes || f.flags & 1)) {
      react.componentes++
      if (f.child?.type === 'li' && String(f.child.memoizedProps?.className).startsWith('bd-card')) react.cartoes++
    }
    if (antes && f.child === antes.child) return
    for (let filho = f.child; filho; filho = filho.sibling) contar(filho, filho.alternate)
  }
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot: (_: number, root: { current: Fibra }) => contar(root.current, root.current.alternate),
  }
}

try {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  if (port === 3000) throw new Error('O sistema deu a porta 3000, que é a do app de verdade: rode de novo.')
  const base = `http://127.0.0.1:${port}`

  // (a) O servidor, sem navegador: tamanho e tempo da resposta que abre o espaço grande.
  const entrada = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: senha }) })
  const cookie = entrada.headers.getSetCookie()[0]!.split(';')[0]!
  // O fetch do Node descomprime sozinho; o Content-Length continua sendo o que viajou. Os arquivos do app saem sem
  // ele: aí conta o corpo, comprimido como o servidor comprime.
  const pedir = async (caminho: string, compressao: 'identity' | 'gzip') => {
    const t0 = performance.now()
    const res = await fetch(base + caminho, { headers: { cookie, 'Accept-Encoding': compressao } })
    const corpo = await res.text()
    if ((res.headers.get('content-encoding') === 'gzip') !== (compressao === 'gzip')) throw new Error(`${caminho}: a resposta não veio como pedido (${compressao}).`)
    const viajou = res.headers.get('content-length') ?? (compressao === 'gzip' ? gzipSync(corpo) : Buffer.from(corpo)).length
    return { ms: performance.now() - t0, bytes: Number(viajou), corpo }
  }
  const espaco = (JSON.parse((await pedir('/api/spaces', 'identity')).corpo) as Space[])[0]!
  const rota = `/api/spaces/${espaco.id}`
  const dados = JSON.parse((await pedir(rota, 'identity')).corpo) as SpaceData
  const coluna = dados.statuses[0]!
  const naColuna = dados.tasks.filter((t) => t.status_id === coluna.id).length
  const respostas = { identity: [] as number[], gzip: [] as number[] }
  const tamanho = { identity: 0, gzip: 0 }
  for (let i = 0; i < 10; i++) {
    for (const c of ['identity', 'gzip'] as const) {
      const r = await pedir(rota, c)
      respostas[c].push(r.ms)
      tamanho[c] = r.bytes
    }
  }
  // O que o navegador baixa na primeira visita: o script e o estilo que o index.html cita.
  const pacote = await Promise.all(
    [...(await pedir('/', 'identity')).corpo.matchAll(/"(\/assets\/[^"]+\.(?:js|css))"/g)].map(async ([, arquivo]) => ({
      bruto: (await pedir(arquivo!, 'identity')).bytes,
      gzip: (await pedir(arquivo!, 'gzip')).bytes,
    })),
  )
  const soma = (campo: 'bruto' | 'gzip') => pacote.reduce((s, p) => s + p[campo], 0)

  /** Uma janela nova, sem nada guardado, já com a sessão. */
  const abrir = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    await context.addCookies([{ name: cookie.split('=')[0]!, value: cookie.split('=')[1]!, url: base }])
    await context.addInitScript(instrumento)
    const page = await context.newPage()
    page.setDefaultTimeout(60_000)
    const cdp = await context.newCDPSession(page)
    await cdp.send('Performance.enable')
    if (lento > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: lento })
    return { context, page, cdp }
  }
  const quadro = `${base}/#/e/${espaco.id}/quadro`
  const desenhado = async (page: Awaited<ReturnType<typeof abrir>>['page']) =>
    (await page.waitForFunction(() => (window as unknown as Janela).__aberto)).jsonValue() as Promise<number>

  // (b) Abrir o espaço: fria = janela nova a cada vez; com dados guardados = recarregar a mesma (service worker, cache
  // do navegador e a última resposta guardada pelo app).
  const fria: number[] = []
  for (let i = 0; i < 5; i++) {
    const { context, page } = await abrir()
    await page.goto(quadro)
    fria.push(await desenhado(page))
    await context.close()
  }
  const { page, cdp } = await abrir()
  await page.goto(quadro)
  await desenhado(page)
  const naTela = await page.locator('[aria-roledescription="cartão"]').count()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}))
  await page.waitForTimeout(1000) // a resposta do espaço termina de ser guardada no aparelho
  const guardada: number[] = []
  for (let i = 0; i < 5; i++) {
    await page.reload()
    guardada.push(await desenhado(page))
    await page.waitForTimeout(500)
  }

  type Medida = { quadro: number; cpu: number; cartoes: number; componentes: number }
  // TaskDuration ficaria com os quadros das animações (transição dos cartões, rolagem suave), que não seguram ninguém.
  const PARTES = ['ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration']
  const trabalho = async () =>
    (await cdp.send('Performance.getMetrics')).metrics.reduce((soma, m) => soma + (PARTES.includes(m.name) ? m.value : 0), 0)
  /**
   * Faz `acao` e mede, do toque (tecla, clique ou movimento do mouse) até a página passar 200 ms sem mudar:
   * `quadro`: ms do quadro mais demorado, do começo dele (ou do toque) até ser pintado. É por quanto tempo a tela ficou
   * parada: numa resposta que sai de uma vez só, é o tempo até ela aparecer;
   * `cpu`: ms de JavaScript, estilo e layout na linha principal do navegador;
   * e a contagem do React (veja `instrumento`).
   */
  async function medir(acao: () => Promise<unknown>): Promise<Medida> {
    await page.evaluate(() => {
      const w = window as unknown as Janela
      Object.assign(w.__react, { cartoes: 0, componentes: 0 })
      w.__quadro = new Promise<number>((resolve) => {
        let [t0, mudou, pintado, maior] = [0, 0, 0, 0]
        const marca = () => void (t0 ||= pintado = mudou = performance.now())
        for (const tipo of ['keydown', 'pointerdown', 'mousemove']) addEventListener(tipo, marca, { capture: true, once: true })
        const olho = new MutationObserver(() => (mudou = performance.now()))
        olho.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
        // O setTimeout roda logo depois de o quadro ser pintado.
        const bater = (): unknown =>
          requestAnimationFrame(() =>
            setTimeout(() => {
              const agora = performance.now()
              if (t0) maior = Math.max(maior, agora - pintado)
              pintado = agora
              if (!t0 || agora - mudou < 200) return bater()
              olho.disconnect()
              resolve(maior)
            }),
          )
        bater()
      })
    })
    const antes = await trabalho()
    await acao()
    const quadro = await page.evaluate(() => (window as unknown as Janela).__quadro)
    const cpu = ((await trabalho()) - antes) * 1000
    return { quadro, cpu, ...(await page.evaluate(() => (window as unknown as Janela).__react)) }
  }
  const vezes = async (n: number, acao: (i: number) => Promise<unknown>) => {
    const lista: Medida[] = []
    for (let i = 0; i < n; i++) lista.push(await medir(() => acao(i)))
    return lista
  }

  // (c) Arrastar na coluna de 500. Com o mouse: o segundo cartão, 20 movimentos de 15 px para baixo; Esc cancela. Com o
  // teclado, 5 vezes: Espaço pega o primeiro cartão, 4 setas para baixo, Espaço solta e grava.
  const cartoes = page.getByRole('region', { name: coluna.name }).locator('[aria-roledescription="cartão"]')
  const pego = page.locator('.bd-dragging')
  const caixa = (await cartoes.nth(1).boundingBox())!
  const [x, y] = [caixa.x + caixa.width / 2, caixa.y + caixa.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 10, y, { steps: 5 })
  await pego.waitFor()
  const mouse = await vezes(20, (i) => page.mouse.move(x + 10, y + 15 * (i + 1)))
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await pego.waitFor({ state: 'detached' })

  const [pegar, setas, soltar]: Medida[][] = [[], [], []]
  for (let i = 0; i < 5; i++) {
    await cartoes.first().focus()
    pegar.push(await medir(() => page.keyboard.press('Space')))
    await pego.waitFor()
    setas.push(...(await vezes(4, () => page.keyboard.press('ArrowDown'))))
    soltar.push(await medir(() => Promise.all([page.waitForResponse((r) => r.url().includes('/move')), page.keyboard.press('Space')])))
  }

  // (d) Digitar no filtro, uma letra por vez, e limpar; 5 vezes.
  const letras = 'reuniao'
  const [teclas, limpar]: Medida[][] = [[], []]
  let sobraram = 0
  for (let i = 0; i < 5; i++) {
    await page.getByRole('searchbox', { name: 'Filtrar tarefas por título' }).focus()
    teclas.push(...(await vezes(letras.length, (n) => page.keyboard.press(letras[n]!))))
    sobraram = await page.locator('.bd-card').count()
    limpar.push(await medir(() => page.getByRole('button', { name: 'Limpar' }).click()))
  }

  // (e) Abrir o painel de uma tarefa (clique no cartão) e fechar (Esc).
  const painel = page.locator('dialog[open]')
  const [abrirPainel, fecharPainel]: Medida[][] = [[], []]
  for (let i = 0; i < 5; i++) {
    abrirPainel.push(await medir(() => Promise.all([painel.waitFor(), cartoes.nth(3).click()])))
    fecharPainel.push(await medir(() => Promise.all([painel.waitFor({ state: 'detached' }), page.keyboard.press('Escape')])))
  }

  // (f) Abrir o Gantt, e voltar ao Quadro.
  const aba = (rotulo: string) => page.getByRole('navigation', { name: 'Seções do espaço' }).getByRole('link', { name: rotulo }).click()
  const gantt: Medida[] = []
  const volta: Medida[] = []
  for (let i = 0; i < 5; i++) {
    gantt.push(await medir(() => aba('Gantt')))
    volta.push(await medir(() => aba('Quadro')))
  }

  const maquina = `${cpus()[0]!.model.trim()}, ${cpus().length} núcleos, ${num(totalmem() / 2 ** 30)} GB, ${type()} ${release()}`
  console.log(`\nMedição de desempenho · ${new Date().toISOString().slice(0, 10)}`)
  console.log(`Banco: ${num(tarefas)} tarefas; espaço "${espaco.name}" com ${dados.tasks.length}, coluna "${coluna.name}" com ${naColuna} (${naTela} cartões na tela).`)
  console.log(`Ambiente: Edge ou Chrome instalado (Chromium ${browser.version()}), sem janela, 1280x800${lento > 1 ? `, processador ${lento}x mais lento` : ''}; ${maquina}; Node ${process.version}.`)

  console.log(`\nServidor · GET ${rota}`)
  linha('tamanho sem compressão', `${num(tamanho.identity)} B`)
  linha('tamanho com gzip', `${num(tamanho.gzip)} B`, `(${num((tamanho.gzip / tamanho.identity) * 100, 1)}%)`)
  linha('tempo de resposta sem gzip (mediana de 10)', `${num(mediana(respostas.identity), 1)} ms`)
  linha('tempo de resposta com gzip (mediana de 10)', `${num(mediana(respostas.gzip), 1)} ms`)
  linha('script e estilo do app', `${num(soma('bruto'))} B`, `gzip ${num(soma('gzip'))} B`)

  console.log('\nAbrir o espaço no navegador, até o quadro desenhado (mediana de 5)')
  linha('navegação fria (janela nova)', `${num(mediana(fria))} ms`)
  linha('com dados guardados (recarregar)', `${num(mediana(guardada))} ms`)

  const cabecalho = ['maior quadro', 'trabalho', 'cartões', 'componentes']
  const medidas = (rotulo: string, lista: Medida[]) => {
    const m = (campo: keyof Medida) => mediana(lista.map((x) => x[campo]))
    linha(rotulo, `${num(m('quadro'))} ms`, `${num(m('cpu'))} ms`, num(m('cartoes')), num(m('componentes')))
  }
  const pior = (lista: Medida[]) => [lista.reduce((a, b) => (b.quadro > a.quadro ? b : a))]
  console.log(`\nArrastar um cartão na coluna de ${naColuna}`)
  linha('', ...cabecalho)
  medidas('mouse: cada movimento de 15 px (mediana de 20)', mouse)
  medidas('mouse: o pior movimento', pior(mouse))
  medidas('teclado: pegar (mediana de 5)', pegar)
  medidas('teclado: cada seta (mediana de 20)', setas)
  medidas('teclado: a pior seta', pior(setas))
  medidas('teclado: soltar e gravar (mediana de 5)', soltar)

  console.log(`\nFiltrar por título, ${dados.tasks.length} tarefas no espaço ("${letras}": sobram ${sobraram} cartões)`)
  linha('', ...cabecalho)
  medidas(`cada tecla (mediana de ${teclas.length})`, teclas)
  medidas('a pior tecla', pior(teclas))
  medidas('limpar o filtro (mediana de 5)', limpar)

  console.log('\nPainel de uma tarefa, com o quadro grande atrás (mediana de 5)')
  linha('', ...cabecalho)
  medidas('abrir (clique no cartão)', abrirPainel)
  medidas('fechar (Esc)', fecharPainel)

  console.log('\nTrocar de aba no espaço grande (mediana de 5)')
  linha('', ...cabecalho)
  medidas('abrir o Gantt', gantt)
  medidas('voltar ao Quadro', volta)
  console.log('\nmaior quadro: por quanto tempo a tela ficou parada, do toque até pintar (17 ms é um quadro: não se nota).')
  console.log('trabalho: JavaScript, estilo e layout somados. cartões e componentes: quantos o React redesenhou.\n')
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
}
