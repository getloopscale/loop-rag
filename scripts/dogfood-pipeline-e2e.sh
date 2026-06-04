#!/usr/bin/env bash
#
# R1.5 dogfood gate — Goal SMART metric `e2e_assertions_passing == 3`.
#
# Per plan r1-5-pipeline-orchestrator v1.1 T5.1. Behavioral gate (NOT
# grep-only): invokes the e2e integration test against a live pgvector
# container + deterministic stub LlmProvider, then parses vitest output
# to count the 3 Goal SMART assertions that passed.
#
# LOOPKNOWLEDGE_PG_URI MUST be set; we do NOT silent-skip — pattern locked by
# R1.4.x.2 T5.1 precedent.

set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-5-pipeline-orchestrator.json"
mkdir -p "$(dirname "$EVIDENCE")"

if [ -z "${LOOPKNOWLEDGE_PG_URI:-}" ]; then
  echo "DOGFOOD FAIL: LOOPKNOWLEDGE_PG_URI not set — cannot run the behavioral e2e test"
  exit 1
fi

E2E_FILE="tests/integration/pipeline/e2e.test.ts"

if [ ! -f "$E2E_FILE" ]; then
  echo "DOGFOOD FAIL: e2e test missing at $E2E_FILE"
  exit 1
fi

# Anchored grep: the 3 Goal SMART assertions must be declared as
# distinct it() blocks in the e2e file. Prevents drift where someone
# renames the assertions while the script keeps reporting metric=3
# from stale counts.
declare -a HITS=()
declare -a MISSES=()

check_assertion() {
  local id="$1" pattern="$2"
  if grep -qE "$pattern" "$E2E_FILE"; then
    HITS+=("$id")
  else
    MISSES+=("$id")
  fi
}

check_assertion "ingest_doc_id_chunk_count" 'Goal SMART \(a\) ingest'
check_assertion "query_top1_contains_fact"  'Goal SMART \(b\) query'
check_assertion "answer_citation_chunk_id"  'Goal SMART \(c\) answer'

if [ "${#MISSES[@]}" -gt 0 ]; then
  echo "DOGFOOD FAIL: missing Goal SMART assertion declarations:"
  printf '  - %s\n' "${MISSES[@]}"
  exit 1
fi

# Behavioral: run the actual e2e suite. F-4-style insight (R1.4.x.2):
# anchored grep alone proves only existence, not correctness.
echo "[INFO] Running pipeline e2e behaviorally..."
TMP_LOG="$(mktemp -t pipeline-e2e-XXXXXX.log)"
trap 'rm -f "$TMP_LOG"' EXIT

if npm run test:integration -- "$E2E_FILE" --reporter=verbose 2>&1 | tee "$TMP_LOG" >/dev/null; then
  echo "[INFO] e2e suite for $E2E_FILE passed"
else
  echo "DOGFOOD FAIL: e2e suite execution failed"
  tail -40 "$TMP_LOG"
  exit 1
fi

# Count "Goal SMART" matches in vitest output — 3 expected (one per
# scenario above).
PASSED=$(grep -cE "Goal SMART \([abc]\)" "$TMP_LOG" || true)

emit_json_array() {
  if [ "$#" -eq 0 ]; then
    printf '[]'
  else
    local out=""
    for elem in "$@"; do out+="\"$elem\","; done
    printf '[%s]' "${out%,}"
  fi
}

HITS_JSON=$(emit_json_array "${HITS[@]+"${HITS[@]}"}")
MISSES_JSON=$(emit_json_array "${MISSES[@]+"${MISSES[@]}"}")

cat > "$EVIDENCE" <<EOF
{
  "e2e_assertions_passing": $PASSED,
  "hits": $HITS_JSON,
  "misses": $MISSES_JSON
}
EOF

echo "Passed: $PASSED / 3"
echo "Hits: ${HITS[*]:-(none)}"
echo "Misses: ${MISSES[*]:-(none)}"

if [ "$PASSED" -ne 3 ]; then
  echo "DOGFOOD FAIL: e2e_assertions_passing=$PASSED (want 3)"
  exit 1
fi

echo "DOGFOOD PASS: e2e_assertions_passing=3 (BEHAVIORAL)"
