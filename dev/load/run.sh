#!/usr/bin/env bash
# Four workers under load, with a model provider of its own. It takes about 20 minutes and all the
# processors, so it belongs on a machine for it: the workflow "Integration (Postgres)" runs it when
# started by hand with `ingest_load`.
set -euo pipefail
cd "$(dirname "$0")/../.."

compose() {
  docker compose --project-name looprag-load -f docker-compose.yaml -f dev/isolation/compose.yaml \
    -f dev/load/compose.yaml --profile load "$@"
}

log=$(mktemp)
finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then compose logs --no-color --tail 40 api worker || true; fi
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  exit "$status"
}
trap finish EXIT

compose build migrate
compose up --detach --wait --scale worker=4 api worker model-provider
compose run --rm load >"$log" 2>&1 &
load=$!
tail --follow --pid "$load" "$log" &

# One worker is killed when the script says that they all have work.
until grep -q 'kill a worker now' "$log"; do
  kill -0 "$load" 2>/dev/null || { wait "$load"; exit 1; }
  sleep 1
done
docker kill --signal KILL "$(compose ps --quiet worker | head -n 1)"
wait "$load"
