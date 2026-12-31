# looprag-api — server image. The api runs its TypeScript source directly via
# `tsx` (there is no compile step; looprag = packages/core is consumed as TS source
# via its `exports` → src/*.ts). So the runtime carries the source of api + core + a
# production dependency set that INCLUDES tsx (moved to dependencies). Multi-stage keeps
# pnpm's store + devDeps out of the final layer.
#
# M18: this image is what the hermetic edge e2e builds (loop-console tests/e2e) — the
# container the ForwardAuth isolation proof runs against.

# Base pinned by TAG and DIGEST. The digest makes the build reproducible (the one gap in
# a chain that is otherwise cosign-signed and SBOM/SLSA-attested); the tag states the
# intent — Node 22 on Alpine — which the image REQUIRES: `apk upgrade`, `corepack` and
# the non-root `node` user below all assume it.
#
# The tag is not decoration (issue #233). Until 2026-09-29 this line was a bare
# `node@sha256:…` digest, and Dependabot, with no tag to follow, tracked `node:latest`:
# 83a0df1e moved it from 22-alpine (16e22a5) to Node 26.5.0 on Debian trixie (0473e7d),
# where `apk` does not exist and corepack is no longer bundled, so every build died at
# the first RUN. .github/dependabot.yml keeps the digest fresh inside the 22 line and
# refuses a semver-major bump for `node`.
FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS builder
WORKDIR /app
RUN corepack enable
# Manifests first (layer cache); looprag = packages/core, consumed by the api.
# The MCP server role (src/mcp.ts, getloopscale/loop-runtime#477) also needs looprag-mcp and
# looprag, which — unlike core — are consumed from their compiled dist/.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/contract/package.json ./packages/contract/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY packages/api/package.json ./packages/api/package.json
RUN pnpm install --frozen-lockfile
# Source (contract, core and api run via tsx — no dist build; sdk and mcp are compiled here).
COPY packages/contract ./packages/contract
COPY packages/core ./packages/core
COPY packages/sdk ./packages/sdk
COPY packages/mcp ./packages/mcp
COPY packages/api ./packages/api
RUN pnpm --filter looprag run build && pnpm --filter looprag-mcp run build

# The models that read pictures come with the image, so that OCR needs no network (#539).
FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS ocr-models
COPY scripts/download-ocr-models.sh /tmp/
RUN sh /tmp/download-ocr-models.sh /ocr-models

FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Node 22: `undici@8` (the SSRF-pinned Agent in connectors/web-page-fetcher) declares
# `engines: node >=22.19.0` — on Node 20 it throws `webidl.util.markAsUncloneable is not a
# function` at import and the worker crash-loops. CI already tests on Node 22; the image
# must match, or green tests ship a dead container.
# The app uses pnpm (via corepack), NEVER npm. Drop the npm CLI that ships in the base
# image — its vendored deps (tar/sigstore/cross-spawn/glob/minimatch) carry the bulk of
# the fixable HIGH CVEs the Trivy gate blocks on, and nothing in this image invokes npm.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
RUN corepack enable
COPY --from=builder /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=builder /app/package.json ./
COPY --from=builder /app/packages/contract ./packages/contract
COPY --from=builder /app/packages/core ./packages/core
COPY --from=builder /app/packages/sdk ./packages/sdk
COPY --from=builder /app/packages/mcp ./packages/mcp
COPY --from=builder /app/packages/api ./packages/api
COPY --from=ocr-models /ocr-models ./ocr-models
ENV LOOPRAG_OCR_MODELS=/app/ocr-models
# --prod drops devDeps but KEEPS tsx (now a dependency of looprag-api) so the
# `tsx src/server.ts` start command resolves; the workspace symlink resolves
# looprag → packages/core (its exports point at src/*.ts, transpiled by tsx).
RUN pnpm install --frozen-lockfile --prod
# Drop the package manager once the tree is installed — the same reasoning as the npm
# removal above, one step further. pnpm ships its own vendored `tar`, `minimatch`,
# `glob` and `cross-spawn`, and Trivy scans them: `tar@7.5.16` (CVE-2026-59873,
# CRITICAL, gzip-bomb DoS) reached the image through corepack's pnpm, NOT through this
# repo's lockfile, which resolves `tar@7.5.20` — already above the 7.5.19 fix. Nothing
# in the running container invokes a package manager; the entrypoint calls tsx directly.
RUN corepack disable && rm -rf /usr/local/lib/node_modules/corepack \
      /usr/local/bin/corepack /usr/local/bin/pnpm /usr/local/bin/pnpx \
      /root/.cache/node/corepack
EXPOSE 8787
# Provenance for GET /v1/version (packages/api/src/server/handlers/version.ts), passed by
# .github/workflows/publish.yml. Without it every image answers `dev` and loop-console's status
# page cannot say which build runs. Local builds keep the sentinels.
ARG LOOPRAG_VERSION=dev
ARG LOOPRAG_GIT_SHA=unknown
ARG LOOPRAG_BUILD_TIME=unknown
ENV LOOPRAG_VERSION=${LOOPRAG_VERSION} \
    LOOPRAG_GIT_SHA=${LOOPRAG_GIT_SHA} \
    LOOPRAG_BUILD_TIME=${LOOPRAG_BUILD_TIME}
# Patch the Alpine packages (openssl, busybox and the rest) to clear the fixable CVEs the Trivy
# gate blocks on: the base image lags the Alpine security repository between digest bumps.
# OS_PATCH_RUN changes on every publish (.github/workflows/publish.yml passes the run id), so
# this layer never comes from the build cache. Without it BuildKit reused the layer of an older
# build and shipped packages Alpine had already fixed (#290). It sits last so the pnpm layers
# above stay cached. Local builds keep the default and may reuse the layer.
ARG OS_PATCH_RUN=local
RUN echo "patching OS packages for run ${OS_PATCH_RUN}" && apk upgrade --no-cache
# Security audit #7 (CWE-250): drop root. node:20-alpine ships a non-root `node` user;
# 8787 is a non-privileged port.
# The shared build workflow leaves these to the Dockerfile (getloopscale/loop-runtime#385).
LABEL org.opencontainers.image.title="looprag" \
      org.opencontainers.image.description="Document ingestion and cited answers API" \
      org.opencontainers.image.licenses="LicenseRef-Proprietary"
USER node
# Security audit #8 (CKV_DOCKER_2): liveness probe so orchestrators can detect a wedged
# process instead of routing to a dead container.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/v1/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# `pnpm --filter looprag-api start` would need the package manager at runtime.
# The script it resolves to is exactly `tsx src/server.ts` (packages/api/package.json),
# so invoke it directly and keep pnpm out of the shipped image entirely.
# The same image runs the other roles by overriding the command, never the entrypoint:
#   worker:  ["node_modules/.bin/tsx", "src/worker.ts"]
#            It opens no port. Its health probe is the age of a file it writes every 10 seconds:
#            find /tmp/looprag-worker.alive -mmin -1 | grep -q .
#   migrate: ["node_modules/.bin/tsx", "src/migrate.ts"]  (init container, before both;
#            reads LOOPRAG_MIGRATE_PG_URI — see README § Database roles and migrations)
#   mcp:     ["node_modules/.bin/tsx", "src/mcp.ts", "--host", "0.0.0.0", "--port", "18093"]
#            OAuth resource server (getloopscale/loop-runtime#477): LOOPRAG_MCP_RESOURCE + LOOPRAG_MCP_OAUTH_ISSUER
#            required, LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM=true behind the gateway, same
#            LOOPRAG_PG_URI (rag_app) as the API. Its health probe is
#            GET /.well-known/oauth-protected-resource, not /v1/healthz.
WORKDIR /app/packages/api
CMD ["node_modules/.bin/tsx", "src/server.ts"]
