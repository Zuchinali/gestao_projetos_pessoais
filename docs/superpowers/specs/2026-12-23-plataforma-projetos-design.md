# Plataforma de projetos: desenho

**Status:** aprovado em 2026-12-23. Atualizado em 2026-12-25, depois da rodada 2.

As seções até "Decisões técnicas" descrevem a primeira versão e ficam como registro. A seção **"Rodada 2"**, no fim,
descreve a ferramenta como ela é hoje. Onde as duas discordam, vale a "Rodada 2".

## Intenção
Ter só a parte do ClickUp que interessa (o Espaço, com Quadro, Gantt, Docs e Bookmarks), rápida e enxuta.
Prioridade: Quadro > Gantt > Docs > Bookmarks. Lema: o básico bem feito.

## Quem usa
Uma pessoa, de qualquer lugar (PC e celular). Senha única, publicado na internet.

> Hoje: a publicação na internet foi adiada. O app roda no computador do dono; veja "Rodada 2".

## O que faz
- **Espaços**: barra lateral com nome, cor e ícone. Abas: Quadro, Gantt, Docs, Bookmarks.
- **Quadro**: colunas são os status; criar, renomear, pintar, reordenar, excluir. Arrastar cartões entre colunas e
  dentro delas; criar tarefa direto na coluna. O cartão mostra prioridade, etiquetas, prazo (vermelho se atrasado) e
  progresso das subtarefas. Clicar abre os detalhes, com descrição em Markdown e subtarefas.
- **Gantt**: as mesmas tarefas, com a cor do status. Arrastar a barra muda as datas; puxar a ponta muda a duração (com o
  mouse; no toque, tocar na tarefa abre o painel com as datas).
  Zoom dia/semana/mês, linha de hoje, lista das tarefas sem data para agendar.
- **Docs**: lista de documentos Markdown; editar, visualizar, salvamento automático.
- **Bookmarks**: link, título, descrição e busca.

## Fora desta versão
Dependências entre tarefas, comentários, notificações, anexos, automações, várias contas.

> Hoje: dependências, lembretes e anexos entraram na rodada 2. Comentários, automações e várias contas continuam fora.

## Seria um fracasso se
Perdesse texto digitado, um arraste "voltasse" sozinho, ou fosse inutilizável no celular.

## Abordagens
1. **Node + SQLite num arquivo, hospedado com volume** (escolhida): backup é um arquivo, zero serviços extras.
2. Só no navegador (localStorage): descartada; limpar o histórico apaga tudo e não funciona de outro aparelho.
3. Banco gerenciado (Postgres): custo e operação sem ganho para uma pessoa.

## Decisões técnicas (minhas)
- Node 24 (TypeScript nativo, `node:http`, `node:sqlite`) no servidor; React + Vite na tela; `@dnd-kit` para arrastar
  (toque e teclado prontos); `marked` + `DOMPurify` para Markdown. O Gantt é próprio.
- Sessão em cookie assinado com chave derivada da senha: trocar a senha desconecta todos os aparelhos.
- Dois aparelhos abertos: a tela recarrega ao voltar o foco; Docs detectam conflito e não sobrescrevem em silêncio.
- Datas são `AAAA-MM-DD`, sem hora nem fuso.
- Botão de baixar backup do banco.

---

# Rodada 2

**Status:** as seis fases foram implementadas entre 2026-12-24 e 2026-12-25.
Plano: `docs/superpowers/plans/2026-12-24-rodada-2.md`. Como usar e operar: `docs/MANUAL.md`.

## Intenção
Passar de "o básico bem feito" para "muito bom em tudo", sem mudar o tamanho da ideia. Quatro resultados:

- **Nada se perde**: lixeira, histórico dos docs, backup automático, migrações com cópia antes.
- **Tudo se acha**: busca em tudo, filtros, tela Hoje.
- **O dia a dia é rápido**: atalhos, criar tarefa de qualquer lugar, o app abre na hora.
- **O Gantt planeja de verdade**: dependências, marcos, tarefas que repetem.

## Quem usa, e onde roda
Uma pessoa, com uma senha, no computador e no celular. **A publicação na internet ficou para depois** (decisão do dono).
Hoje o servidor roda no computador dele. O celular acessa pela rede Wi-Fi da casa, pelo endereço do computador.

Consequência: instalar como app, abrir sem conexão, notificações do navegador e as leituras guardadas no aparelho
exigem `https` ou `localhost`. Funcionam no computador e não funcionam no celular pelo endereço da rede local. O resto
funciona nos dois.

## O que a ferramenta faz hoje

### Espaços e navegação
- Barra lateral com os espaços (nome, cor, ícone), "Hoje" com contador, Lixeira, Atalhos, Baixar backup e Sair.
- Cada espaço tem as abas Quadro, Gantt, Docs e Bookmarks. O app lembra a última aba de cada espaço.
- Temas claro e escuro. Sem escolha guardada, vale o tema do sistema.
- Atalhos de teclado: `1` a `4` trocam de aba, `H` Hoje, `N` nova tarefa, `Ctrl+K` busca, `/` filtro ou busca, `T` hoje
  no Gantt, `?` lista de atalhos. Um ouvinte só, ignorado em campos de texto e com janelas abertas.

### Quadro
- Colunas são os status: criar, renomear, pintar, reordenar, excluir. Cartões arrastáveis com mouse, toque e teclado.
- Filtros por texto, etiqueta, prioridade e prazo ("Só atrasadas"). O menu "Filtrar" agrupa em Etiqueta, Prioridade e
  Prazo. Os mesmos filtros valem no Gantt.
- Coluna concluída: cartões esmaecidos, ordenados pela data de conclusão; mostra os 30 últimos e "Mostrar N anteriores".
- Cada tarefa guarda a data em que foi concluída.
- "Nova tarefa" no topo e na tecla `N`: título, espaço, coluna e prazo, com "Hoje" e "Amanhã".
- Menu da tarefa: Duplicar, Mover para outro espaço, Copiar link.
- Cartão mostra "bloqueada" enquanto uma tarefa da qual ela depende não estiver concluída.

### Gantt
- Barras com a cor do status; arrastar muda as datas, puxar a ponta muda a duração. No toque, um toque longo pega a
  barra. No teclado, setas movem 1 dia e Shift + setas mudam a duração.
- Tarefa só com prazo vira **marco** (losango).
- **Dependências**: linha do fim da bloqueadora ao início da bloqueada. A palavra "conflito" aparece quando a tarefa
  começa antes de a bloqueadora terminar. O Gantt avisa e não muda datas sozinho.
- As linhas desviam umas das outras e de barras, marcos e títulos quando há coluna livre por perto; senão passam por
  trás e, num trecho muito cheio, duas linhas podem descer encostadas.
- Zoom Dia, Semana e Mês; linha de hoje; fins de semana marcados; botão "Concluídas"; lista das tarefas sem data.

### Tarefas
- Título, descrição em Markdown, prioridade, etiquetas, subtarefas, início e prazo.
- **Repetição**: todo dia, semana, mês ou ano; exige prazo. Ao concluir, o servidor cria a próxima na mesma transação,
  na primeira coluna não concluída, com as subtarefas desmarcadas e as datas avançadas. A concluída perde a repetição.
- **Dependências** ("Bloqueada por" e "Bloqueia"), só entre tarefas do mesmo espaço. O servidor recusa círculos.
- **Anexos**: botão, arrastar ou colar no painel da tarefa.

### Docs
- Markdown com editar, visualizar e salvamento automático. Conflito entre aparelhos não sobrescreve em silêncio.
- **Histórico**: o servidor guarda a versão anterior a cada 10 minutos de edição, ou quando o texto encolhe muito.
  Mantém 50 versões por doc. Menu do doc, "Histórico": ver e restaurar.
- Colar ou arrastar uma imagem insere o anexo no texto.
- Link para outra tarefa ou doc do app abre no próprio app.

### Bookmarks
- Link, título, descrição e busca.

### Hoje e lembretes
- Tela "Hoje": Atrasadas, Hoje, Próximos 7 dias e Concluídas na semana, de todos os espaços. Dá para concluir dali.
- Lembrete do dia: na primeira abertura do dia, aviso "3 atrasadas e 2 para hoje · Ver".
- "Ativar avisos" liga a notificação do navegador. **Só funciona com o app aberto.**

### Busca
- `Ctrl+K`, `/` ou a lupa: procura em tarefas, docs (inclusive o texto) e bookmarks de todos os espaços, ignorando
  acentos, até 50 resultados com trecho. Com o campo vazio, lista espaços e ações.

### Anexos
- Ficam **dentro do banco**. Até 10 MB por arquivo e 50 por tarefa ou doc. Enviar precisa de conexão.
- O tipo é decidido pelos primeiros bytes, nunca pelo nome. PNG, JPEG, GIF e WebP abrem na tela; todo o resto,
  inclusive SVG, só baixa.

### Lixeira
- Excluir manda para a lixeira, com "Desfazer" no aviso. Espaço e coluna com tarefas pedem confirmação antes.
  Coluna com tarefas não tem "Desfazer": as tarefas vão para a coluna escolhida e, restaurada, a coluna volta vazia.
- Os itens ficam 30 dias; a limpeza roda junto com o backup. Tela "Lixeira" com Restaurar, Excluir de vez e Esvaziar.
- Anexos e versões de um item só são apagados quando ele sai da lixeira de vez.

### Instalar e abrir sem conexão
- Manifesto e ícones para instalar como app.
- A última resposta de cada tela fica guardada e aparece enquanto a nova chega.
- `public/sw.js`, escrito à mão, guarda só a casca do app. Os dados nunca passam por ele.
- Alterações feitas sem conexão ficam numa fila no navegador e são enviadas quando ela volta.
- Mudança feita em outro aparelho aparece em até 60 segundos. Versão nova do app mostra "Nova versão disponível ·
  Recarregar".

## Dados: o que protege contra perda
- **Um arquivo SQLite**, com anexos dentro. Esquema na versão 6. Tabelas: `spaces`, `statuses`, `tasks`, `docs`,
  `bookmarks`, `writes`, `trash`, `doc_versions`, `files`.
- **Migrações** (`server/db.ts`): uma lista só de acréscimos. Antes de migrar um banco com dados, o servidor grava uma
  cópia `<nome>.antes-v<N>-<data e hora>.db` ao lado dele e mantém as 3 mais novas. Todas as migrações pendentes rodam
  numa transação só. Banco mais novo que o código é recusado.
- **Backup diário** (`server/backup.ts`): uma cópia por dia em `<pasta do banco>/backups` ou em `BACKUP_DIR`, feita com
  `VACUUM INTO`, conferida com `quick_check`. Ficam 14.
- **Baixar backup** na barra lateral: cópia íntegra do estado de agora.
- **Restaurar** (`npm run restaurar -- arquivo.db`): confere integridade, origem e versão; guarda o banco atual como
  `<nome>.antes-de-restaurar-<data>-<hora>.db`; troca. Recusa se o app estiver aberto.
- **Gravações repetidas** não gravam duas vezes: cada gravação leva uma chave, e o servidor devolve a mesma resposta.

## Operação
- **Variáveis de ambiente**: `APP_PASSWORD`, `PORT`, `DB_PATH`, `BACKUP_DIR`, `NODE_ENV`, `CLIENT_IP_HEADER`.
- **Senha**: mínimo de 8 caracteres em casa (aviso abaixo de 12) e de 12 com `NODE_ENV=production`. Com senha fraca o
  servidor não sobe e diz por quê, sem citar a senha.
- **Tentativas de senha**: 10 erros por visitante em 15 minutos, depois resposta 429. Cada senha errada deixa uma linha
  no registro; o bloqueio, uma só por visitante a cada 15 minutos.
- **`/healthz`**, sem sessão: 200 `{"ok":true}` com o banco respondendo, 503 `{"ok":false}` sem ele.
- **Mensagens de início em português**: porta ocupada, porta inválida, senha fraca, pasta do banco ausente em produção.
  Todas saem sem pilha de erro, com código de saída 1.
- **Linha de início**: endereço, caminho do banco, versão do esquema e quantidade de tarefas.
- **Registro**: erro 5xx deixa uma linha com hora, método, caminho e o ponto do código. Nada do conteúdo vai ao registro.
- **Respostas JSON com gzip** acima de 1 kB. Anexos e backup não são comprimidos.
- **Segurança**: CSP restrita, cookie `HttpOnly` e `SameSite=Strict`; gravações vindas de formulário de outro site são
  recusadas.
- **Docker** (`Dockerfile`): os testes rodam dentro da construção; `HEALTHCHECK` em `/healthz`; a imagem não cria
  `/data`, e o servidor recusa subir sem um volume montado ali. Ensaiado só no computador do dono, sem publicar.

## Desempenho medido
Com 1.000 tarefas semeadas, num espaço de 600 tarefas com 500 numa coluna (25/12/2026, notebook, Edge sem janela):

- Abrir o quadro: 0,26 s na primeira visita, 0,18 s nas seguintes.
- Dados do espaço: 353 kB, cerca de 29 kB com gzip. Servidor responde em menos de 10 ms.
- Arrastar: 13 ms por movimento. Pegar um cartão: cerca de 0,25 s, uma vez por arraste.
- Filtro: 10 ms por tecla. Abrir o painel de uma tarefa ou o Gantt: menos de 0,1 s.
- Com o processador 4 vezes mais lento (simulação): abrir leva 1,3 s e pegar um cartão, 1,2 s.

Como repetir: `test/e2e/medir.ts` (veja `docs/MANUAL.md`).

## Decisões técnicas da rodada 2
- **Servidor continua sem dependências**: só módulos do Node. A única dependência nova é de desenvolvimento
  (`playwright-core`, para os testes de tela com o Edge ou o Chrome já instalados).
- **Anexos dentro do banco**: o backup continua sendo um arquivo só. O custo é o tamanho dos backups.
- **Dependências avisam, não mexem** nas datas.
- **Recorrência simples**: dia, semana, mês ou ano.
- **Excluir vira lixeira de 30 dias**, com "Desfazer" na hora.
- **Lembretes dentro do app**: avisar com o app fechado exige publicar na internet.
- **Service worker só para a casca**: o HTML vem sempre da rede primeiro, para nunca prender uma versão velha.
- **Quadro memorizado** (`React.memo` em quadro, coluna e cartão) e estado de rede ouvido por seletor: menos redesenho.
  Sem virtualização da lista.
- **Atalho com teto conhecido** leva um comentário `ponytail:` no código, com o limite e quando trocar.
- **Testes**: 257 de unidade (`npm test`) e 66 cenários de tela (`npm run test:e2e`).

## Continua de fora
Publicar na internet, comentários, várias contas, automações, calendário mensal, visão em lista, modelos, ações em
massa, controle de tempo, pastas de docs, aviso com o app fechado.

## Limites conhecidos e pendências
- **Não testado em aparelho de verdade**: toque longo, instalar na tela inicial e notificações foram conferidos só em
  simulação no navegador do computador.
- **Docker**: não ensaiado em hospedagem, nem a migração dentro do contêiner, nem o estado "unhealthy".
- **Backups no mesmo disco do banco**, a menos que `BACKUP_DIR` aponte para outro.
- **`scripts/restaurar.ts`** considera o app aberto só quando `/healthz` responde 200. Um app aberto com o banco fora
  do ar passaria por fechado. Proposta: tratar qualquer resposta como "aberto".
- **Banco mais novo que o código**: a mensagem sai em português, mas ainda acompanhada da pilha de erro do Node.
- **Gantt**: num trecho muito cheio, uma linha de dependência pode passar por trás de um marco ou descer encostada em
  outra linha (só 12 colunas são tentadas; o comentário `ponytail:` de `linkRoutes` diz como ampliar).
- **Pegar um cartão numa coluna de centenas** custa cerca de 0,25 s. `content-visibility: auto` nos cartões reduziu
  esse e outros tempos num ensaio, mas ficou de fora: precisa ser visto em tela de verdade e no celular.
