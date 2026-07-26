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

# Version gate — assert the RUNNING image is the exact commit we deployed. The image
# carries the git sha as an OCI label (org.opencontainers.image.revision, stamped at
# build), so comparing it to the expected sha catches a stale `:develop` pull or a
# container that never recreated — the "did the version actually update?" failure this
# check exists for. EXPECTED_SHA is injected by the deploy job; falls back to HEAD.
EXPECTED_SHA="${EXPECTED_SHA:-$(git rev-parse HEAD)}"
RUNNING_SHA="$(docker inspect looprag_api --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null || true)"
if [ "$RUNNING_SHA" != "$EXPECTED_SHA" ]; then
  echo "deploy FAILED — running api image revision '${RUNNING_SHA}' != expected '${EXPECTED_SHA}'" >&2
  echo "  (a stale :develop image was pulled, or the container did not recreate)" >&2
  "${COMPOSE[@]}" ps api worker || true
  exit 1
fi
echo "version verified — api running image revision ${RUNNING_SHA}"

# Worker gate — the worker has NO HTTP surface, so a boot-crash loop is invisible to the
# API health checks: it once restarted 3342 times while every deploy reported green.
# Assert the container is genuinely up (status `running`) AND that its restart counter
# does not advance over a window — a boot-crash loop increments it every few seconds.
worker_status()   { docker inspect looprag_worker --format '{{.State.Status}}'  2>/dev/null || echo missing; }
worker_restarts() { docker inspect looprag_worker --format '{{.RestartCount}}' 2>/dev/null || echo -1; }
RESTARTS_BEFORE="$(worker_restarts)"
sleep 15
if [ "$(worker_status)" != "running" ] || [ "$(worker_restarts)" != "$RESTARTS_BEFORE" ]; then
  echo "deploy FAILED — worker unstable (status=$(worker_status), restarts ${RESTARTS_BEFORE}→$(worker_restarts))" >&2
  docker logs looprag_worker --tail 40 2>&1 | tail -40 >&2 || true
  exit 1
fi
echo "worker verified — running, no restarts in a 15s window"

# Health gate — the deploy only succeeds when the API is alive (liveness) AND its DB is
# reachable (readiness). Gating on readiness means a deploy that cannot reach Postgres is
# reported failed, never silently green.
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/v1/healthz" >/dev/null 2>&1 \
    && curl -fsS "http://127.0.0.1:${PORT}/v1/healthz/ready" >/dev/null 2>&1; then
    echo "deploy ok — /v1/healthz + /v1/healthz/ready green on :${PORT}"
    "${COMPOSE[@]}" ps api worker
    exit 0
  fi
  sleep 2
done

echo "deploy FAILED — liveness/readiness not green after 60s" >&2
"${COMPOSE[@]}" logs --tail=50 api worker || true
exit 1
