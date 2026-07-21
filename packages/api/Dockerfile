# @usetheo/rag-api — server image. The api runs its TypeScript source directly via
# `tsx` (there is no compile step; @usetheo/rag = packages/core is consumed as TS source
# via its `exports` → src/*.ts). So the runtime carries the source of api + core + a
# production dependency set that INCLUDES tsx (moved to dependencies). Multi-stage keeps
# pnpm's store + devDeps out of the final layer.
#
# M18: this image is what the hermetic edge e2e builds (theo-cloud tests/e2e) — the
# container the ForwardAuth isolation proof runs against.

FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
# Manifests first (layer cache); @usetheo/rag = packages/core, consumed by the api.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/api/package.json ./packages/api/package.json
RUN pnpm install --frozen-lockfile
# Source (both packages run via tsx — no dist build).
COPY packages/core ./packages/core
COPY packages/api ./packages/api

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Node 22: `undici@8` (the SSRF-pinned Agent in connectors/web-page-fetcher) declares
# `engines: node >=22.19.0` — on Node 20 it throws `webidl.util.markAsUncloneable is not a
# function` at import and the worker crash-loops. CI already tests on Node 22; the image
# must match, or green tests ship a dead container.
# Patch OS packages (libssl3/libcrypto3 et al.) to clear fixable CVEs the Trivy gate
# blocks on — the base image lags the alpine security repo between base-image bumps.
RUN apk upgrade --no-cache
# The app uses pnpm (via corepack), NEVER npm. Drop the npm CLI that ships in the base
# image — its vendored deps (tar/sigstore/cross-spawn/glob/minimatch) carry the bulk of
# the fixable HIGH CVEs the Trivy gate blocks on, and nothing in this image invokes npm.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
RUN corepack enable
COPY --from=builder /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=builder /app/package.json ./
COPY --from=builder /app/packages/core ./packages/core
COPY --from=builder /app/packages/api ./packages/api
# --prod drops devDeps but KEEPS tsx (now a dependency of @usetheo/rag-api) so the
# `tsx src/server.ts` start command resolves; the workspace symlink resolves
# @usetheo/rag → packages/core (its exports point at src/*.ts, transpiled by tsx).
RUN pnpm install --frozen-lockfile --prod
EXPOSE 8787
# Security audit #7 (CWE-250): drop root. node:20-alpine ships a non-root `node` user;
# 8787 is a non-privileged port.
USER node
# Security audit #8 (CKV_DOCKER_2): liveness probe so orchestrators can detect a wedged
# process instead of routing to a dead container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/v1/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "--filter", "@usetheo/rag-api", "start"]
