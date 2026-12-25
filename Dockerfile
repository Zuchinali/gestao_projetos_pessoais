# Estágio de build: instala, confere e compila. Teste que falha derruba o build, e a imagem não sai.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# tsc, testes de unidade e vite build. A imagem não tem navegador (nem é para ter): os testes de
# test/markdown.test.ts que precisam de um pulam sozinhos, com o motivo escrito; os de tela (test/e2e) não rodam aqui.
RUN npm run check

# O servidor não usa nenhum pacote do npm: só o Node, o código dele e a tela já compilada.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/projetos.db PORT=3000
COPY --from=build /app/package.json ./
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/dist ./dist
# Para restaurar um backup com o contêiner parado (npm run restaurar).
COPY --from=build /app/scripts/restaurar.ts ./scripts/
# De propósito, sem VOLUME e sem criar /data: em produção o servidor recusa subir quando a pasta do banco não existe,
# e é essa recusa que obriga a montar o volume. Com a pasta na imagem, um "docker run" sem -v subiria e perderia os dados.
# ponytail: o processo roda como root. Com USER node o volume montado em /data nasce do root e o banco não abre
# (ensaiado: "unable to open database file"). Trocar quando a hospedagem entregar o volume já gravável por outro
# usuário, ou com uma entrada que faça chown e largue o privilégio (setpriv).
EXPOSE 3000
# A imagem slim não tem curl: a checagem usa o próprio Node. Só o status de /healthz importa (200 com o banco respondendo).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server/index.ts"]
