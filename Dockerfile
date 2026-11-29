# Single-process deployment: Node 22 + built-in SQLite. Mount a persistent volume at /data.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data STATIC_DIR=/app/dist PORT=8787
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "dist-server/server/main.js"]
