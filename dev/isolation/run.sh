#!/usr/bin/env bash
# Starts LoopRag from nothing, with PostgreSQL and a model provider only, and runs the journey in
# journey.mjs. Removes everything at the end. Needs Docker with Compose 2.24 or newer.
set -euo pipefail
cd "$(dirname "$0")/../.."

compose() {
  docker compose --project-name looprag-isolation \
    -f docker-compose.yaml -f dev/isolation/compose.yaml --profile journey "$@"
}

finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then compose logs --no-color --tail 80 || true; fi
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  exit "$status"
}
trap finish EXIT

compose build migrate
compose run --rm journey
