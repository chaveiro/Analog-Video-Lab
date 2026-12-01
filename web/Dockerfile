# Build context: the repository root (the Documentation panel bundles ../docs/img, ../hardware and the
# encoder+decoder README.md, PROTOCOL.md and img/).
FROM node:22-slim AS build
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
COPY docs/ ../docs/
COPY hardware/ ../hardware/
COPY firmware/encoder+decoder/README.md firmware/encoder+decoder/PROTOCOL.md ../firmware/encoder+decoder/
COPY firmware/encoder+decoder/img/ ../firmware/encoder+decoder/img/
RUN npm run build

FROM node:22-slim AS runtime
ENV NODE_ENV=production
ENV PORT=8080
WORKDIR /app
RUN npm install --omit=dev express
COPY --from=build /app/web/dist ./dist
COPY web/package*.json ./
COPY web/server.ts ./server.ts
RUN npm install -g tsx
EXPOSE 8080
CMD ["tsx", "server.ts"]
