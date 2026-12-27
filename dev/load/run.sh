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
# Without --no-deps, `run` starts what the load depends on again, with one worker, and removes the others.
compose run --rm --no-deps load >"$log" 2>&1 &
load=$!
tail --follow --pid "$load" "$log" &

# Waits until the script says a line.
said() {
  until grep -q "$1" "$log"; do
    kill -0 "$load" 2>/dev/null || { wait "$load"; exit 1; }
    sleep 0.2
  done
}

# The documents wait for the workers, so that all of them have work when one is killed.
said 'pause the workers now'
[ "$(compose ps --quiet worker | wc -l)" = 4 ] || { echo 'FAILED four workers from the start to the end'; exit 1; }
compose pause worker
said 'let the workers go on'
compose unpause worker
said 'kill a worker now'
docker kill --signal KILL "$(compose ps --quiet worker | head -n 1)"
wait "$load"
