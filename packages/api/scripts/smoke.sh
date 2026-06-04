#!/usr/bin/env bash
# Smoke gate for R4.1 slice mínimo. Boots @usetheo/rag-api via
# `pnpm start`, polls /v1/healthz, then exercises POST /v1/collections
# with curl, asserts HTTP 201 + body contains "id":"col_, tears down.
# Exit 0 on success, non-zero otherwise.
#
# Endpoint logic is added in commit 4 (R4.1 T3.x). This script is
# committed alongside the scaffold so the gate is reviewable next to
# the API package from day 1.

set -uo pipefail

PORT="${PORT:-8787}"
HEALTH_URL="http://127.0.0.1:${PORT}/v1/healthz"
ENDPOINT="http://127.0.0.1:${PORT}/v1/collections"

PORT="$PORT" pnpm --silent start >/tmp/theo-rag-api-smoke.log 2>&1 &
SERVER_PID=$!

cleanup() {
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null
    wait "$SERVER_PID" 2>/dev/null
  fi
}
trap cleanup EXIT

for _ in $(seq 1 50); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

if ! curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
  echo "[smoke] server did not become ready on $HEALTH_URL" >&2
  echo "--- server log tail ---" >&2
  tail -n 30 /tmp/theo-rag-api-smoke.log >&2 || true
  exit 1
fi

RESPONSE=$(curl -s -o /tmp/theo-rag-api-smoke-body.json -w "%{http_code}" \
  -X POST "$ENDPOINT" \
  -H 'content-type: application/json' \
  -d '{"name":"smoke-test"}')

if [ "$RESPONSE" != "201" ]; then
  echo "[smoke] expected HTTP 201, got $RESPONSE" >&2
  cat /tmp/theo-rag-api-smoke-body.json >&2 || true
  exit 1
fi

if ! grep -q '"id":"col_' /tmp/theo-rag-api-smoke-body.json; then
  echo "[smoke] body did not contain id:col_ prefix" >&2
  cat /tmp/theo-rag-api-smoke-body.json >&2
  exit 1
fi

echo "[smoke] OK — HTTP 201 + id:col_ prefix verified"
echo "--- response body ---"
cat /tmp/theo-rag-api-smoke-body.json
echo
exit 0
