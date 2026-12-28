#!/usr/bin/env bash
# The checks of the service under load. They take about 20 minutes each and all the processors, so they
# belong on a machine for it: the workflow "Integration (Postgres)" runs them when started by hand.
#   run.sh ingest   four workers, with a model provider of its own
#   run.sh search   the vector search of one customer among many
#   run.sh capacity a small part of the test with 50,000 customers, and a backup restored. At this size it
#                   shows that the test works, and nothing about 50,000 customers.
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
  # With LOAD_KEEP set the data stays: at full size it takes long to write.
  if [ -z "${LOAD_KEEP:-}" ]; then compose down --volumes --remove-orphans >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap finish EXIT

compose build migrate
if [ "${1:-}" = search ]; then
  compose up --detach --wait pgvector
  compose run --rm search
  exit
fi
if [ "${1:-}" = capacity ]; then
  # The limit of each key that the service has when nobody sets one: it is what holds the abuser back.
  export LOAD_RATE_LIMIT_RPM=
  compose up --detach --wait pgvector
  compose run --rm migrate
  compose run --rm capacity seed
  compose up --detach --wait --scale worker=2 api worker model-provider
  measured=0
  compose run --rm --no-deps capacity load || measured=$?
  # Nothing writes from here on, so the backup and the original have to be equal.
  compose stop api worker
  compose run --rm --no-deps capacity search || measured=$?
  compose run --rm capacity fingerprint | tee "$log"
  jobs=${CAPACITY_BACKUP_JOBS:-4}
  since=$SECONDS
  compose exec -T pgvector pg_dump -U looprag -Fd -j "$jobs" -f /var/lib/postgresql/backup looprag
  echo "the backup took $((SECONDS - since)) s and has $(compose exec -T pgvector du -sh /var/lib/postgresql/backup | cut -f1)"
  since=$SECONDS
  compose exec -T pgvector createdb -U looprag restored
  compose exec -T pgvector pg_restore -U looprag -d restored -j "$jobs" --exit-on-error /var/lib/postgresql/backup
  took=$((SECONDS - since))
  if [ "$took" -le 3600 ]; then echo "ok     the backup is restored in 1 hour: ${took} s"; else echo "FAILED the backup is restored in 1 hour: ${took} s"; measured=1; fi
  CAPACITY_DATABASE=restored compose run --rm capacity fingerprint | diff "$log" - && echo 'ok     the restored backup is equal, row by row'
  exit "$measured"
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
