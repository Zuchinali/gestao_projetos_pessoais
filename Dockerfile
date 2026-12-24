FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# O servidor não usa nenhum pacote do npm: só o Node, o código dele e a tela já compilada.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/projetos.db PORT=3000
COPY --from=build /app/package.json ./
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/dist ./dist
EXPOSE 3000
CMD ["node", "server/index.ts"]
