#!/usr/bin/env bash
# Dev deploy — runs ON the dev host (165.227.121.20), invoked by the deploy-dev
# workflow over SSH after `publish` puts a fresh image on GHCR.
#
# Syncs the deploy-mirror checkout to the published commit, pulls the freshly-built
# GHCR image, and (re)starts api + worker. pgvector is left untouched. Fails the
# deploy (non-zero exit) if /v1/healthz never becomes healthy.
set -euo pipefail

REPO_DIR="${REPO_DIR:-/home/paulo/loopscale-data-plane/looprag}"
PORT="${API_PORT_HOST:-8787}"
COMPOSE=(docker compose -f docker-compose.yaml -f docker-compose.deploy.yml)

cd "$REPO_DIR"

# Sync the deploy mirror to the exact published develop commit. This is a deploy
# target, not a working tree — a hard sync is the intended idempotent behaviour.
git fetch --quiet origin develop
git reset --hard --quiet FETCH_HEAD

# Pull the just-built image and restart ONLY api + worker (pgvector stays up).
"${COMPOSE[@]}" pull api worker
"${COMPOSE[@]}" up -d api worker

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
