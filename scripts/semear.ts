// Banco de mentira para a cópia de teste e para as medições: npm run semear -- caminho/novo.db [--tarefas 1000]
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'
import { createApi, deviceToday } from '../server/api.ts'
import { openDb } from '../server/db.ts'
import { addDays } from '../shared/repeat.ts'
import { PALETTE, type SpaceData } from '../shared/types.ts'

// O primeiro espaço é o grande: fica com cerca de 60% das tarefas, metade do total na primeira coluna.
// O ícone é a chave que a tela troca por um desenho (ICONS em src/App.tsx).
const ESPACOS: [nome: string, icone: string, colunas: string[]][] = [
  ['Trabalho', '💼', ['Em revisão', 'Bloqueado']],
  ['Casa', '🏠', ['Esperando orçamento']],
  ['Estudos', '📚', ['Revisar depois']],
  ['Finanças', '💰', ['Aguardando resposta', 'Algum dia']],
  ['Lançamento do app', '🚀', ['Em teste']],
]
const VERBOS = [
  'Revisar', 'Escrever', 'Agendar', 'Comprar', 'Corrigir', 'Planejar', 'Enviar', 'Organizar', 'Atualizar', 'Pesquisar',
  'Testar', 'Ligar para confirmar', 'Fechar', 'Preparar',
]
const OBJETOS = [
  'o relatório mensal', 'a proposta do cliente', 'o orçamento da reforma', 'as passagens', 'a apresentação',
  'o contrato de aluguel', 'a lista de compras', 'o backup das fotos', 'a planilha de gastos', 'o resumo do capítulo',
  'a página inicial', 'o formulário de cadastro', 'a reunião de equipe', 'os boletos', 'o plano de estudos',
  'a documentação da API',
]
const COMPLEMENTOS = [
  '', '', '', ' antes da reunião', ' com a Marina', ' até sexta', ' (segunda versão)',
  ' e mandar para aprovação do time inteiro antes do fechamento do trimestre',
]
const ETIQUETAS = [
  'urgente', 'casa', 'cliente', 'ideia', 'bug', 'financeiro', 'leitura', 'saúde', 'reunião', 'pesquisa', 'viagem', 'rotina',
]
const FRASES = [
  'O prazo combinado continua valendo, mas depende da resposta do fornecedor.',
  'Vale conferir os números **antes** de mandar para alguém.',
  'A versão anterior está guardada na pasta de arquivo, caso precise voltar.',
  'Ficou decidido que a parte visual entra só na segunda etapa.',
  'Ninguém lembrou de avisar o financeiro, então isso entra na lista de hoje.',
  'O teste com `dados reais` mostrou dois casos que o plano não cobria.',
  'Mais detalhes em [anotações da semana](https://notas.example/semana).',
  'Se sobrar tempo, dá para adiantar o que estava previsto para o mês que vem.',
]
const TIPOS_DE_DOC = ['Ata sobre', 'Notas sobre', 'Guia para', 'Ideias para', 'Checklist para', 'Rascunho sobre']
const TEMAS = [
  'orçamento doméstico', 'atalhos de teclado', 'gráfico de Gantt', 'método Kanban', 'escrita em Markdown',
  'reforma de cozinha', 'planejamento de viagem', 'estudo espaçado', 'revisão de código', 'investimentos de baixo risco',
]
// Domínios reservados (.example): a tela busca o favicon de cada link e a cópia de teste não deve bater em site de verdade.
const SITES = ['docs.exemplo.example', 'blog.receitas.example', 'noticias.example', 'wiki.estudos.example', 'videos.example']

/** Um PNG de verdade, listrado na diagonal em dois tons de cinza: imagem de exemplo para os anexos. */
function png(largura: number, altura: number): Buffer {
  const u32 = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const bloco = (tipo: string, dados: Buffer) => {
    const corpo = Buffer.concat([Buffer.from(tipo, 'latin1'), dados])
    return Buffer.concat([u32(dados.length), corpo, u32(crc32(corpo))])
  }
  // Um byte por ponto (tons de cinza); cada linha começa com o byte do filtro, 0.
  const linhas = Buffer.alloc((largura + 1) * altura)
  for (let y = 0; y < altura; y++) for (let x = 0; x < largura; x++) linhas[y * (largura + 1) + 1 + x] = (x + y) % 24 < 12 ? 0x55 : 0xaa
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    bloco('IHDR', Buffer.concat([u32(largura), u32(altura), Buffer.from([8, 0, 0, 0, 0])])),
    bloco('IDAT', deflateSync(linhas)),
    bloco('IEND', Buffer.alloc(0)),
  ])
}

export function seed(db: DatabaseSync, { tarefas = 1000 } = {}) {
  // Gerador congruente linear com semente fixa: o mesmo banco a cada execução (fora as datas, que giram em torno de hoje).
  let semente = 20261224
  const rnd = () => (semente = (Math.imul(semente, 1664525) + 1013904223) >>> 0) / 2 ** 32
  const int = (n: number) => Math.floor(rnd() * n)
  const pick = <T>(list: readonly T[]): T => list[int(list.length)]!
  const chance = (p: number) => rnd() < p
  const lista = <T>(n: number, item: (i: number) => T) => Array.from({ length: n }, (_, i) => item(i))

  const hoje = deviceToday('') // a data local, a mesma que a tela "Hoje" vai usar
  const dia = (n: number) => addDays(hoje, n)
  const acao = () => `${pick(VERBOS)} ${pick(OBJETOS)}`

  function markdown(tamanho: number) {
    let md = ''
    while (md.length < tamanho) {
      md += [
        () => `## ${acao()}\n\n`,
        () => `${lista(2 + int(4), () => pick(FRASES)).join(' ')}\n\n`,
        () => `${lista(2 + int(4), () => `- ${acao()}`).join('\n')}\n\n`,
        () => `${lista(2 + int(3), () => `- [${chance(0.5) ? 'x' : ' '}] ${acao()}`).join('\n')}\n\n`,
        () => `> ${pick(FRASES)}\n\n`,
        () => '```ts\nconst total = itens.reduce((soma, item) => soma + item.valor, 0)\n```\n\n',
      ][int(6)]!()
    }
    return md
  }

  // Tudo passa pela API, para o resultado ser sempre um banco que o app aceita.
  const api = createApi(db)
  const criar = (tabela: string, body: Record<string, unknown>) =>
    api('POST', tabela, new URLSearchParams(), body) as { id: number }

  const espacos = ESPACOS.map(([name, icon, colunas], i) => {
    const { id } = criar('spaces', { name, icon, color: PALETTE[(i + 1) % PALETTE.length] })
    for (const coluna of colunas) criar('statuses', { space_id: id, name: coluna, color: pick(PALETTE), done: false })
    const { statuses } = api('GET', `spaces/${id}`, new URLSearchParams(), {}) as SpaceData
    return { id, colunas: statuses.map((s) => s.id), concluida: statuses.find((s) => s.done)!.id }
  })

  for (let i = 0; i < tarefas; i++) {
    const espaco = i < tarefas * 0.6 ? espacos[0]! : espacos[1 + (i % (espacos.length - 1))]!
    const inicio = int(61) - 15
    const comDatas = chance(0.7)
    criar('tasks', {
      space_id: espaco.id,
      status_id: i < tarefas * 0.5 ? espaco.colunas[0] : pick(espaco === espacos[0] ? espaco.colunas.slice(1) : espaco.colunas),
      title: acao() + pick(COMPLEMENTOS),
      description: chance(0.4) ? markdown(80 + int(600)) : '',
      priority: int(5),
      start_date: comDatas && chance(0.8) ? dia(inicio) : null,
      due_date: comDatas ? dia(inicio + int(15)) : null,
      tags: lista(int(4), () => pick(ETIQUETAS)),
      subtasks: chance(0.3) ? lista(1 + int(6), (j) => ({ id: `s${j}`, title: acao(), done: chance(0.4) })) : [],
    })
  }

  // Planejar no tempo, sempre nas mesmas tarefas do espaço grande, sem criar nenhuma: as que repetem, as com prazo por
  // estes dias e as dependências. Num banco pequeno, o que não tem tarefa para receber fica de fora.
  const grande = espacos[0]!
  const doGrande = (api('GET', `spaces/${grande.id}`, new URLSearchParams(), {}) as SpaceData).tasks
  const abertas = doGrande.filter((t) => t.status_id === grande.colunas[0]).map((t) => t.id)
  const mudar = (id: number | undefined, body: Record<string, unknown>) =>
    id !== undefined && api('PATCH', `tasks/${id}`, new URLSearchParams(), body)
  ;(['day', 'week', 'month', 'year'] as const).forEach((repeat, i) =>
    mudar(abertas[i], { repeat, start_date: null, due_date: dia([0, 2, 5, -1][i]!) }),
  )
  ;[0, 0, 1, 3, 6].forEach((n, i) => mudar(abertas[4 + i], { start_date: null, due_date: dia(n) }))
  const [a, b, c, d, e, f] = abertas.slice(9)
  const feita = doGrande.find((t) => t.status_id !== grande.colunas[0])?.id
  if (f !== undefined && feita !== undefined) {
    api('POST', `tasks/${feita}/move`, new URLSearchParams(), { status_id: grande.concluida })
    mudar(a, { start_date: dia(1), due_date: dia(3) })
    mudar(b, { start_date: dia(4), due_date: dia(8), blocked_by: [a] }) // em ordem: começa depois de a outra terminar
    mudar(c, { start_date: dia(2), due_date: dia(9) })
    mudar(d, { start_date: dia(4), due_date: dia(6), blocked_by: [c] }) // conflito: começa antes de a outra terminar
    mudar(e, { blocked_by: [feita] }) // quem bloqueava já foi concluída
    mudar(f, { start_date: dia(9), due_date: dia(12), blocked_by: [b, d] }) // fim da cadeia, com duas na frente
  }
  // Anexos de exemplo nas duas primeiras tarefas da primeira coluna: uma imagem (abre na tela) e dois textos (só baixam).
  const anexar = (id: number | undefined, name: string, data: Buffer) =>
    id !== undefined && api('POST', 'files', new URLSearchParams({ kind: 'task', id: String(id), name }), { data })
  anexar(abertas[0], 'esboço da tela.png', png(320, 180))
  anexar(abertas[0], 'anotações da reunião.txt', Buffer.from('Combinado: entregar a primeira versão na sexta.\nFalta confirmar o orçamento.\n'))
  anexar(abertas[1], 'lista.txt', Buffer.from('- pão\n- café\n- pilhas\n'))

  // Só o servidor grava a data de conclusão, e para ele tudo foi concluído agora. Direto no banco, espalha pelos últimos
  // 15 dias: cerca de metade fica dentro de "concluídas na semana".
  db.exec(`UPDATE tasks SET done_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || (id % 15) || ' days', '-' || (id % 7) || ' hours')
    WHERE done_at IS NOT NULL`)

  for (let i = 0; i < 50; i++) {
    criar('docs', {
      space_id: espacos[i % espacos.length]!.id,
      title: i ? `${pick(TIPOS_DE_DOC)} ${pick(TEMAS)}` : 'Manual completo (doc grande)',
      content: markdown(i ? Math.floor(rnd() ** 3 * 20_000) : 50_000),
    })
  }

  for (let i = 0; i < 40; i++) {
    criar('bookmarks', {
      space_id: espacos[i % espacos.length]!.id,
      url: `https://${pick(SITES)}/artigo-${i + 1}`,
      title: `${pick(['Guia de', 'Como fazer', 'Referência de', 'Vídeo sobre', 'Artigo sobre'])} ${pick(TEMAS)}`,
      description: chance(0.5) ? pick(FRASES) : '',
    })
  }

  const contar = (tabela: string) => (db.prepare(`SELECT count(*) AS n FROM ${tabela}`).get() as { n: number }).n
  return {
    espacos: contar('spaces'),
    colunas: contar('statuses'),
    tarefas: contar('tasks'),
    docs: contar('docs'),
    bookmarks: contar('bookmarks'),
  }
}

if (import.meta.main) {
  const sair = (msg: string): never => {
    console.error(msg)
    process.exit(1)
  }
  const uso = 'Uso: npm run semear -- caminho/novo.db [--tarefas 1000]'
  const args = (() => {
    try {
      return parseArgs({ allowPositionals: true, options: { tarefas: { type: 'string', default: '1000' } } })
    } catch {
      return sair(uso)
    }
  })()
  if (args.positionals.length !== 1 || !/^\d{1,6}$/.test(args.values.tarefas)) sair(uso)
  const caminho = resolve(args.positionals[0]!)
  if (existsSync(caminho)) sair('Este arquivo já existe: escolha outro caminho. O semear nunca escreve sobre um banco.')
  if (caminho.toLowerCase().split(/[\\/]/).slice(0, -1).includes('data')) {
    sair('Este caminho fica dentro de uma pasta chamada data, onde moram os dados de verdade: escolha outro lugar.')
  }
  const db = openDb(caminho)
  const c = seed(db, { tarefas: Number(args.values.tarefas) })
  db.close() // junta o -wal no arquivo, que assim pode ser copiado sozinho
  console.log(`${caminho}: ${c.espacos} espaços, ${c.colunas} colunas, ${c.tarefas} tarefas, ${c.docs} docs, ${c.bookmarks} bookmarks.`)
}
