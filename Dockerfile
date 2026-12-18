# syntax=docker/dockerfile:1
FROM node:22-slim AS build
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=dev
COPY prisma ./prisma
COPY tsconfig*.json ./
COPY src ./src
RUN npx prisma generate && npm run build

FROM node:22-slim
# fonts-dejavu-core — кириллица в подписях шаблона почерка
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package*.json ./
COPY prisma ./prisma
COPY admin-panel ./admin-panel
COPY site ./site
RUN mkdir -p /data/uploads && chown -R node:node /data /app
USER node
EXPOSE 3000 3001
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/index.js"]
