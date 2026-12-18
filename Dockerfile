# Maschenwerk: App (statisch) + Sync-Server in einem Image
# Bauen:  docker build -t maschenwerk .
# Starten: docker run -p 8080:8080 -v maschenwerk-data:/data maschenwerk

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Pfad, unter dem die App ausgeliefert wird (wie BASE_PATH des Servers)
ARG BASE_PATH=/
ENV BASE_PATH=${BASE_PATH}
RUN npx vite build

FROM node:24-alpine
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/dist \
    DATABASE_PATH=/data/maschenwerk.db
WORKDIR /app
# package.json für "type": "module"; der Server braucht zur Laufzeit nur jose (ohne weitere Abhängigkeiten)
COPY package.json ./
COPY --from=build /app/node_modules/jose ./node_modules/jose
COPY server ./server
COPY src/sync/protocol.ts ./src/sync/protocol.ts
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.ts"]
