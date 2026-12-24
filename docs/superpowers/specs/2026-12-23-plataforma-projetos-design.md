# Plataforma de projetos: desenho

**Status:** aprovado em 2026-12-23.

## Intenção
Ter só a parte do ClickUp que interessa (o Espaço, com Quadro, Gantt, Docs e Bookmarks), rápida e enxuta.
Prioridade: Quadro > Gantt > Docs > Bookmarks. Lema: o básico bem feito.

## Quem usa
Uma pessoa, de qualquer lugar (PC e celular). Senha única, publicado na internet.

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
