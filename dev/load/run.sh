#!/usr/bin/env bash
# The checks of the service under load. They take about 20 minutes each and all the processors, so they
# belong on a machine for it: the workflow "Integration (Postgres)" runs them when started by hand.
#   run.sh ingest   four workers, with a model provider of its own
#   run.sh search   the vector search of one customer among many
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
if [ "${1:-}" = search ]; then
  compose up --detach --wait pgvector
  compose run --rm search
  exit
fi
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
