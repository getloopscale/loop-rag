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

worker_becomes() {
  local wanted=$1 limit=$2 started=$SECONDS state
  while state=$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q worker)"); [ "$state" != "$wanted" ]; do
    if [ $((SECONDS - started)) -ge "$limit" ]; then
      echo "the worker is still ${state} after ${limit} s, expected ${wanted}" >&2
      return 1
    fi
    sleep 1
  done
  echo "ok  the worker is ${wanted} ($((SECONDS - started)) s)"
}

compose build migrate
compose run --rm journey

# A worker that stops working has to show it, and a worker that comes back too (#420).
# The signal goes to every process: process 1 is tsx, and the worker is a child of it.
worker_becomes healthy 60
compose exec -T worker sh -c 'kill -STOP -1'
worker_becomes unhealthy 90
compose exec -T worker sh -c 'kill -CONT -1'
worker_becomes healthy 60
