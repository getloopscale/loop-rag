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
COPY --from=builder /app /app
EXPOSE 8787
CMD ["pnpm", "--filter", "@usetheo/rag-api", "start"]
