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

# Security audit #8: prefer pinning the base image by digest
# (node:20-alpine@sha256:...) and bumping it via Dependabot/renovate so image
# contents do not drift between builds. Tag kept here for offline buildability.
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
# Security audit #7 (CWE-250): drop root. node:20-alpine ships a non-root `node`
# user; the copied app dir is world-readable and 8787 is a non-privileged port.
USER node
# Security audit #8 (CKV_DOCKER_2): liveness probe so orchestrators can detect a
# wedged process instead of routing traffic to a dead container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/v1/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "--filter", "@usetheo/rag-api", "start"]
