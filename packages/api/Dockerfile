# R4.1 slice mínimo — server-only image. Multi-stage build keeps the
# runtime layer free of pnpm + devDeps. Mirrors the shape used by
# @usetheo/theo-memory.

FROM node:20-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
COPY package.json ./
COPY packages/rag ./packages/rag
COPY packages/api ./packages/api
RUN pnpm install --frozen-lockfile

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY --from=builder /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=builder /app/package.json ./
COPY --from=builder /app/packages/rag/package.json ./packages/rag/package.json
COPY --from=builder /app/packages/rag/dist ./packages/rag/dist
COPY --from=builder /app/packages/api/package.json ./packages/api/package.json
COPY --from=builder /app/packages/api/dist ./packages/api/dist
RUN pnpm install --frozen-lockfile --prod
EXPOSE 8787
CMD ["pnpm", "--filter", "@usetheo/rag-api", "start"]
