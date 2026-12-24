# Projetos

Gestão de projetos enxuta para uma pessoa: cada **Espaço** tem Quadro (Kanban), Gantt, Docs em Markdown e Bookmarks.

## Rodar no seu PC

Precisa do Node 24 ou mais novo.

1. `npm install`
2. Copie `.env.example` para `.env` e preencha `APP_PASSWORD`.
3. `npm run build`
4. `npm start` e abra http://localhost:3000

Para mexer no código, rode `npm run dev:api` e `npm run dev` em dois terminais e abra http://localhost:5173.
Testes: `npm test`.

Visual: design system "zuchinali", com versões Clara e Escura. Cores, fontes e as regras de uso ficam no topo de
`src/styles.css`; as cores de espaços e colunas, em `COLORS` (`src/ui.tsx`).

## Publicar

Qualquer hospedagem que rode um `Dockerfile` e ofereça disco persistente serve (Railway, Fly.io, um VPS).

1. Crie o serviço a partir desta pasta; o `Dockerfile` é detectado sozinho.
2. Crie um **volume montado em `/data`**. Sem ele, os dados somem a cada publicação.
3. Defina a variável `APP_PASSWORD` com uma senha longa.
   Num servidor seu atrás do nginx, ponha também `proxy_set_header X-Real-IP $remote_addr;` no nginx e
   `CLIENT_IP_HEADER=x-real-ip` no app: o limite de tentativas de senha passa a valer por visitante. Railway e Fly são
   detectados sozinhos.
4. Use HTTPS (Railway e Fly já dão) e só uma instância: o SQLite não é compartilhado entre várias.

Verificação de saúde: `/healthz`.

## Dados

- Tudo fica num arquivo SQLite (`DB_PATH`). **Baixar backup**, na barra lateral, gera uma cópia íntegra.
- Para restaurar: pare o servidor, apague `projetos.db-wal` e `projetos.db-shm`, ponha o backup no lugar de `projetos.db` e inicie.
- Trocar `APP_PASSWORD` desconecta todos os aparelhos.

## O que saber antes de usar

- Alterações feitas sem conexão ficam guardadas no navegador e são enviadas quando ela volta, mesmo se a aba fechar.
  Abrir o app, porém, exige conexão.
- Se a mesma tarefa mudar em dois aparelhos, etiquetas e subtarefas são juntadas e as duas versões da descrição ficam
  no texto. Nos docs, você escolhe qual versão fica.
- No Gantt, arrastar é só com o mouse. No toque, toque na tarefa para mudar as datas.

## Como está organizado

| Pasta | O que tem |
|---|---|
| `server/` | API JSON, login e arquivos estáticos; só módulos do Node |
| `shared/types.ts` | Tipos usados pelos dois lados |
| `src/store.ts`, `src/api.ts` | Estado, mudanças otimistas e a fila de gravações |
| `src/views/` | Uma tela por arquivo |
| `test/` | Testes (`node --test`) |
