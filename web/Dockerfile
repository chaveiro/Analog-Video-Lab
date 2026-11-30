FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim AS runtime
ENV NODE_ENV=production
ENV PORT=8080
WORKDIR /app
RUN npm install --omit=dev express
COPY --from=build /app/dist ./dist
COPY package*.json ./
COPY server.ts ./server.ts
RUN npm install -g tsx
EXPOSE 8080
CMD ["tsx", "server.ts"]
