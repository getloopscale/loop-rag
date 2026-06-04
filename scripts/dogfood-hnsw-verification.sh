#!/usr/bin/env bash
#
# R1.4.x.2 dogfood gate — Goal SMART metric `hnsw_test_robustness_passed == 5`.
#
# Per plan r1-4-x-2-hnsw-test-hardening v1.1 § Dogfood Evolution. Five
# cluster fixes (F-1, F-2, F-3, F-4, F-8) are each verified via an
# anchored grep (EC-4 absorbed — generic substring would yield false
# positives on comment text). After the grep checks pass, the script
# runs the actual integration test against the running pgvector
# container — proving the fixes are not just present in source but
# also actually pass at runtime (F-4 behavioral gate).
#
# LOOPKNOWLEDGE_PG_URI MUST be set; we do NOT silent-skip — the whole point
# of F-4 is to be behavioral, not grep-only.

set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-4-x-2-hnsw-test-hardening.json"
mkdir -p "$(dirname "$EVIDENCE")"

if [ -z "${LOOPKNOWLEDGE_PG_URI:-}" ]; then
  echo "DOGFOOD FAIL: LOOPKNOWLEDGE_PG_URI not set — cannot run the behavioral HNSW test"
  exit 1
fi

ABSORBED=0
declare -a HITS=()
declare -a MISSES=()

check() {
  local id="$1"
  local result="$2"
  if [ "$result" = "true" ]; then
    ABSORBED=$((ABSORBED + 1))
    HITS+=("$id")
  else
    MISSES+=("$id")
  fi
}

TEST_FILE="tests/integration/retrievers/vector-retriever.integration.test.ts"

# F-1: HNSW scenario uses borrowed client (pool.connect) + BEGIN +
# COMMIT — all three anchored to avoid hitting unrelated mentions in
# comments of other scenarios. (EC-4 absorbed.)
if grep -qE "await\s+pool\.connect\(\)" "$TEST_FILE" \
  && grep -qE "client\.query\('BEGIN'\)" "$TEST_FILE" \
  && grep -qE "client\.query\('COMMIT'\)" "$TEST_FILE"; then
  check "F-1" "true"
else
  check "F-1" "false"
fi

# F-2: buildRetrieveSql helper exists as an EXPORTED function in the
# _internal/ location AND is consumed by production
# (src/retrievers/vector-retriever.ts). Byte-equivalence between
# production and test SQL is closed by the spy unit test
# (`buildRetrieveSql_output_matches_vector_retriever_emitted_sql`),
# which we also verify exists.
if [ -f src/retrievers/_internal/build-retrieve-sql.ts ] \
  && grep -qE "^export\s+function\s+buildRetrieveSql" src/retrievers/_internal/build-retrieve-sql.ts \
  && grep -qE "buildRetrieveSql\(\{" src/retrievers/vector-retriever.ts \
  && grep -qE "buildRetrieveSql_output_matches_vector_retriever_emitted_sql" src/retrievers/__tests__/build-retrieve-sql.test.ts; then
  check "F-2" "true"
else
  check "F-2" "false"
fi

# F-3: HNSW scenario seeds ≥ 1000 chunks via SEED_COUNT constant or
# the named helper.
if grep -qE "SEED_COUNT\s*=\s*1000" "$TEST_FILE" \
  && grep -qE "seedThousandChunks\(" "$TEST_FILE"; then
  check "F-3" "true"
else
  check "F-3" "false"
fi

# F-4: this script itself exists and is invoked behaviorally below.
if [ -f scripts/dogfood-hnsw-verification.sh ]; then
  check "F-4" "true"
else
  check "F-4" "false"
fi

# F-8: ensureHnswIndex exported from tests/integration/_helpers/db.ts
# AND consumed in the HNSW scenario.
if grep -qE "^export\s+async\s+function\s+ensureHnswIndex" tests/integration/_helpers/db.ts \
  && grep -qE "await\s+ensureHnswIndex\(" "$TEST_FILE"; then
  check "F-8" "true"
else
  check "F-8" "false"
fi

# Behavioral: run the actual integration test. F-4 demands this be a
# real test invocation, not just a grep. The HNSW scenario itself
# encodes the F-1 transaction wrap, the F-3 seed scale, and the F-8
# helper consumption — its passing run is the final proof.
echo "[INFO] Running HNSW integration scenario behaviorally..."
TMP_LOG="$(mktemp -t hnsw-dogfood-XXXXXX.log)"
trap 'rm -f "$TMP_LOG"' EXIT
if npm run test:integration -- "$TEST_FILE" 2>&1 | tee "$TMP_LOG" >/dev/null; then
  if grep -qE "integration_uses_hnsw_index_under_seqscan_off" "$TMP_LOG"; then
    echo "[INFO] HNSW scenario executed (per vitest output)"
  fi
  echo "[INFO] Integration suite for $TEST_FILE passed"
else
  echo "DOGFOOD FAIL: integration test execution failed"
  cat "$TMP_LOG" | tail -40
  exit 1
fi

# Format helper for the evidence file — emits a JSON array even when
# the underlying bash array is empty (the bare `"${ARR[@]}"` expansion
# breaks with set -u when the array is empty on bash < 4.4).
emit_json_array() {
  if [ "$#" -eq 0 ]; then
    printf '[]'
  else
    local out=""
    for elem in "$@"; do
      out+="\"$elem\","
    done
    printf '[%s]' "${out%,}"
  fi
}

HITS_JSON=$(emit_json_array "${HITS[@]+"${HITS[@]}"}")
MISSES_JSON=$(emit_json_array "${MISSES[@]+"${MISSES[@]}"}")

cat > "$EVIDENCE" <<EOF
{
  "hnsw_test_robustness_passed": $ABSORBED,
  "hits": $HITS_JSON,
  "misses": $MISSES_JSON
}
EOF

echo "Absorbed: $ABSORBED / 5"
echo "Hits: ${HITS[*]:-(none)}"
echo "Misses: ${MISSES[*]:-(none)}"

if [ "$ABSORBED" -ne 5 ]; then
  echo "DOGFOOD FAIL: hnsw_test_robustness_passed=$ABSORBED (want 5)"
  exit 1
fi

echo "DOGFOOD PASS: hnsw_test_robustness_passed=5 (BEHAVIORAL)"
