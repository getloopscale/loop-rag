#!/usr/bin/env bash
# Runs the last release, upgrades it to this version, goes back and upgrades again, all on the same
# database. Each version reads the pages of the others and saves one. Needs the tags of the
# repository and Docker with Compose 2.24 or newer. Removes everything at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."

compose() {
  docker compose --project-name looprag-rollback -f docker-compose.yaml \
    -f dev/isolation/compose.yaml -f dev/isolation/rollback.compose.yaml --profile journey "$@"
}

finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then compose logs --no-color --tail 60 api worker migrate || true; fi
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  exit "$status"
}
trap finish EXIT

database() { compose exec -T pgvector psql -U looprag -d looprag -qAtc "$1"; }

# Replaces the service with a version of it. Only an upgrade runs the migrations.
run_version() {
  export LOOPRAG_IMAGE=$1
  if [ "$2" = upgrade ]; then compose run --rm migrate; fi
  compose up --detach --no-deps --wait api
  # Not --wait: the last release may have no health check that this compose file knows.
  compose up --detach --no-deps worker
  echo "== $1 with $(database 'SELECT count(*) FROM drizzle.__drizzle_migrations') migrations"
}

pages() {
  compose run --rm --no-deps journey node /isolation/rollback.mjs "$@"
  # The token that creates the first key works once. This opens it for the next version.
  database "UPDATE admin_bootstrap SET consumed = false, consumed_at = NULL WHERE id = 1"
}

# By date: the tags are on main, which this branch does not descend from.
release=$(git for-each-ref --count=1 --sort=-creatordate --format='%(refname:short)' 'refs/tags/v*')
echo "the last release is ${release}"
git archive "$release" | docker build --quiet --tag looprag:previous --file packages/api/Dockerfile -
docker build --quiet --tag looprag:isolation --file packages/api/Dockerfile .

export LOOPRAG_IMAGE=looprag:previous
compose up --detach --wait pgvector model-provider
run_version looprag:previous upgrade
pages first
run_version looprag:isolation upgrade
pages second first
run_version looprag:previous back
pages third first second
run_version looprag:isolation upgrade
pages fourth first second third
echo 'The two versions read the pages of each other: every step passed'
