# Plataforma de projetos: plano de implementação

**Goal:** app web de uma pessoa com Espaços contendo Quadro Kanban, Gantt, Docs e Bookmarks.
**Architecture:** servidor Node único (API JSON + estáticos) sobre um arquivo SQLite; SPA React que carrega o espaço
inteiro e aplica mudanças de forma otimista por uma fila (`src/store.ts`).
**Tech Stack:** Node >= 24, React 19, Vite, TypeScript, @dnd-kit, marked, DOMPurify, lucide-react.
**Spec:** docs/superpowers/specs/2026-12-23-plataforma-projetos-design.md

## Global Constraints
- Interface em português do Brasil. Nenhuma dependência além das do `package.json`.
- Cores e espaçamentos só pelos tokens de `src/styles.css`; funciona em claro e escuro, e em 375 px de largura.
- Toda escrita de dados passa por `src/store.ts`; nenhuma tela chama `fetch`.
- Datas são strings `AAAA-MM-DD`; contas de data só por `src/dates.ts`.
- HTML de Markdown só por `renderMarkdown` (`src/markdown.ts`), que sanitiza.

## Review Focus
- Soltar cartão em coluna vazia, na própria posição, ou com a rede caindo: nada some, erro avisa e a tela ressincroniza.
- Fechar o painel ou a aba logo após digitar: o texto é salvo.
- Tarefa só com prazo (sem início): aparece no Gantt como 1 dia e arrastar não inventa início.
- Doc editado em dois aparelhos: conflito é avisado, nada é sobrescrito em silêncio.
- URL `javascript:` ou HTML malicioso em Doc/descrição/bookmark: recusado ou sanitizado.

## Tasks
1. **Servidor** (`shared/types.ts`, `server/{db,auth,api,index}.ts`, `test/api.test.ts`): CRUD validado, mover com
   `before_id`, excluir coluna movendo tarefas, conflito de doc (409), login com limite, backup, CSP.
2. **Base da tela** (`src/{main,App,store,api,router,dates,markdown,ui}.ts(x)`, `styles.css`): login, barra lateral,
   abas, diálogo de espaço, avisos, confirmação.
3. **Quadro + painel da tarefa** (`src/views/{Board,TaskPanel}.tsx`, css próprio).
4. **Gantt** (`src/views/Gantt.tsx`, `src/gantt-math.ts`, `test/gantt-math.test.ts`, css próprio).
5. **Docs + Bookmarks** (`src/views/{Docs,Bookmarks}.tsx`, `src/md-edit.ts`, `test/md-edit.test.ts`, css próprio).
6. **Publicação** (`Dockerfile`, `README.md`, `.env.example`).
7. **Verificação** no navegador e revisão independente por ângulos (dados, segurança, interação, acessibilidade).
