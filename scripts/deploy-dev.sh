#!/usr/bin/env bash
# Dev deploy — runs ON the dev host (165.227.121.20), invoked by the publish workflow's
# deploy-dev job over SSH after a fresh image lands on GHCR. The workflow syncs this
# checkout to the published commit and logs into GHCR *before* calling this script; here
# we only pull the image and (re)start api + worker. pgvector is left untouched. Fails
# the deploy (non-zero exit) if /v1/healthz never becomes healthy.
set -euo pipefail

PORT="${API_PORT_HOST:-8787}"
COMPOSE=(docker compose -f docker-compose.yaml -f docker-compose.deploy.yml)

cd "$(dirname "$0")/.."

# Pull the just-built app image (api/worker only — pgvector is the pinned base image).
"${COMPOSE[@]}" pull api worker
# Bring up pgvector + api + worker together so all three share the compose network and
# api/worker resolve the DB by service name (pgvector:5432). pgvector binds a non-default
# host port (POSTGRES_PORT in .env) to avoid colliding with a sibling pgvector on this
# shared box; its named volume (looprag_pgdata) preserves data across recreation.
"${COMPOSE[@]}" up -d pgvector api worker

# Health gate — the deploy only succeeds when the API answers healthy.
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/v1/healthz" >/dev/null 2>&1; then
    echo "deploy ok — /v1/healthz healthy on :${PORT}"
    "${COMPOSE[@]}" ps api worker
    exit 0
  fi
  sleep 2
done

echo "deploy FAILED — /v1/healthz not healthy after 60s" >&2
"${COMPOSE[@]}" logs --tail=50 api worker || true
exit 1
