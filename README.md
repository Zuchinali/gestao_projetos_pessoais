# Projetos

Gestão de projetos pessoal com Quadro (Kanban), Gantt, Docs e Bookmarks. Instala no celular, funciona sem conexão e
guarda tudo num único arquivo SQLite.

Eu precisava de um ambiente totalmente meu para controlar meus projetos, ideias e informações essenciais para mim.
Então resolvi criar este, me inspirando em ferramentas como o ClickUp.

![Quadro com colunas, prioridades, prazos e etiquetas, no tema escuro](docs/imagens/quadro.png)

<sub>Todas as imagens usam dados fictícios, gerados por <code>scripts/semear.ts</code>.</sub>

## O que faz

- **Quadro**: colunas livres, arrastar com mouse, toque ou teclado, filtros por texto, etiqueta, prioridade e prazo.
- **Gantt**: as mesmas tarefas no tempo, com dependências, marcos e aviso de conflito de datas.
- **Docs** em Markdown, com histórico de versões e anexos.
- **Hoje**: atrasadas, do dia e próximos 7 dias, de todos os projetos.
- **Tarefas que repetem**, busca em tudo com `Ctrl+K`, caixa de entrada e lixeira de 30 dias.
- **Aviso da manhã** com o app fechado e prazos no Google Agenda.

![Gantt com dependências e um conflito de datas em vermelho](docs/imagens/gantt.png)

<p>
  <img src="docs/imagens/celular-quadro.png" width="32%" alt="Quadro no celular, tema escuro">
  <img src="docs/imagens/celular-hoje.png" width="32%" alt="Tela Hoje no celular, tema claro">
  <img src="docs/imagens/celular-gantt.png" width="32%" alt="Gantt no celular, tema claro">
</p>

## Tecnologias

| Parte | O que usa |
|---|---|
| Tela | React 19, TypeScript, Vite, dnd-kit, marked + DOMPurify |
| Servidor | Node 24, só com módulos nativos (`node:http`, `node:sqlite`, `node:crypto`) |
| Banco | SQLite, um arquivo, com anexos dentro |
| Testes | `node:test` e Playwright |
| Publicação | Docker, com deploy automático no Railway |

## Decisões técnicas

- **Servidor sem nenhum pacote do npm.** O Node 24 já traz HTTP, SQLite e criptografia, e executa TypeScript direto. A
  imagem de produção não tem `node_modules`: menos para atualizar e menos superfície de ataque.
- **SQLite em vez de um banco gerenciado.** Para uma pessoa só, o backup é copiar um arquivo e não há outro serviço para
  operar. O custo é rodar uma única instância.
- **Nada do que foi digitado se perde.** Sem conexão, as alterações entram numa fila no aparelho e são enviadas depois.
  Se dois aparelhos mexem no mesmo doc, o app mostra o conflito em vez de sobrescrever.
- **Mudança no banco com rede de proteção.** Antes de cada migração o servidor guarda uma cópia. Há também backup diário,
  conferido antes de valer, e restauração pela tela ou pelo terminal.
- **Gantt próprio**, desenhado para mostrar as mesmas tarefas do Quadro. O app avisa os conflitos de data, mas só empurra
  as tarefas se a pessoa pedir.
- **Segurança**: sessão em cookie `HttpOnly` e `SameSite=Strict`, limite de tentativas de senha, política de conteúdo
  (CSP), Markdown sanitizado e tipo de anexo decidido pelo conteúdo, nunca pelo nome.

## Qualidade

- **281 testes de unidade** e **92 testes de tela**, que abrem o app num navegador de verdade.
- O build do Docker roda a checagem de tipos e os testes de unidade: se um falha, a imagem não sai.
- Num espaço com 600 tarefas, o quadro abre em **0,26 s** no computador. O método e os outros números estão em
  [Desempenho](docs/MANUAL.md#desempenho).

## Rodar no seu computador

Precisa do **Node 24** ou mais novo.

```
npm install
```

Copie `.env.example` para `.env` e escreva uma senha de 12 caracteres ou mais em `APP_PASSWORD=`. Depois:

```
npm run build
```

```
npm start
```

Abra http://localhost:3000. Para começar com dados fictícios, crie um banco de exemplo e escreva `DB_PATH=demo/exemplo.db` no
`.env`, antes do `npm start`:

```
npm run semear -- demo/exemplo.db --tarefas 120
```

## Estrutura

| Pasta | O que tem |
|---|---|
| `server/` | API, login, backups, anexos e avisos |
| `src/` | A tela, em React |
| `shared/` | Tipos e regras usados pelos dois lados |
| `test/` | Testes de unidade e, em `test/e2e/`, os de tela |
| `docs/` | [Manual completo](docs/MANUAL.md), [especificação](docs/superpowers/specs/2026-12-23-plataforma-projetos-design.md) e [planos](docs/superpowers/plans/) |

A especificação e os planos foram escritos com apoio de IA (Claude Code) e ficam aqui como registro do processo.

## Limites conhecidos

Uma pessoa, uma senha, uma instância: não há contas nem permissões. A lista completa está no
[manual](docs/MANUAL.md#limites-conhecidos).

## Licença

[MIT](LICENSE). As fontes em `src/fonts/` (Inter e JetBrains Mono) são de seus autores e seguem a SIL Open Font License 1.1.
