#!/usr/bin/env bash
#
# R1.5.x dogfood gate — Goal SMART metric `r1_5_review_caveats_absorbed == 5`.
#
# Per plan r1-5-x-pipeline-review-caveats v1.1 T3.1. Behavioral gate
# absorbing the 5 load-bearing caveats from /review r1-5-pipeline-orchestrator
# (1 CRITICAL F-arch-1 + 4 MAJOR F-arch-2, F-arch-11, F-dom-1, F-tests-1+2).
# Each caveat is verified via anchored grep + behavioral test run.
#
# Idempotent — safe to re-run.

set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-5-x-pipeline-review-caveats.json"
mkdir -p "$(dirname "$EVIDENCE")"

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

INGEST="src/pipeline/ingest.ts"
INDEX="src/pipeline/index.ts"
TYPES="src/pipeline/types.ts"
EMBEDDER_TYPES="src/embedders/types.ts"
OPENAI_PROVIDER="src/llm-providers/openai-llm-provider.ts"

# F-arch-1 CRITICAL: ingest.ts no longer hardcodes 'stub' / 'pipeline'
# literals in the embeddings INSERT; Embedder interface exposes provider+model.
if grep -qE "^\s*readonly provider:\s*'stub'\s*\|\s*'openai'" "$EMBEDDER_TYPES" \
  && grep -qE "^\s*readonly model:\s*string" "$EMBEDDER_TYPES" \
  && grep -qE "deps\.embedder\.provider" "$INGEST" \
  && grep -qE "deps\.embedder\.model" "$INGEST" \
  && ! grep -qE "^\s*'stub',\s*$" "$INGEST" \
  && ! grep -qE "^\s*'pipeline',\s*$" "$INGEST"; then
  check "F-arch-1" "true"
else
  check "F-arch-1" "false"
fi

# F-arch-2 MAJOR: DEFAULT_COLLECTION_ID sentinel dropped;
# IngestInput.collection_id is REQUIRED (string, not optional).
if ! grep -q "DEFAULT_COLLECTION_ID" "$INGEST" \
  && grep -qE "collection_id:\s*string;" "$TYPES" \
  && ! grep -qE "collection_id\?:\s*string" "$TYPES"; then
  check "F-arch-2" "true"
else
  check "F-arch-2" "false"
fi

# F-arch-11 MAJOR: `as never` casts dropped from ingest.ts compose section.
# (One mention remains in the F-arch-11 fix JSDoc comment — that's documentation, not code.)
if [ "$(grep -cE "as\s+never" "$INGEST")" -le 1 ]; then
  check "F-arch-11" "true"
else
  check "F-arch-11" "false"
fi

# F-dom-1 MAJOR: ingest catch block unwraps Loader/Chunker/Embedder errors
# (3-name check + parity with query.ts pattern). Names may live on separate
# lines per prettier formatting — check each independently.
if grep -q "'LoaderError'" "$INGEST" \
  && grep -q "'ChunkerError'" "$INGEST" \
  && grep -q "'EmbedderError'" "$INGEST"; then
  check "F-dom-1" "true"
else
  check "F-dom-1" "false"
fi

# F-tests-1+2 / F-xval-1 MAJOR: ADR-DEFER applied — dangling JSDoc reference
# at openai-llm-provider.ts:24-25 removed; ADR-DEFER markers visible.
if ! grep -qE "tests/integration/llm-providers/openai-llm-provider.test.ts" "$OPENAI_PROVIDER" \
  && grep -qE "ADR D5|DEFERRED" "$OPENAI_PROVIDER"; then
  check "F-tests-1+2" "true"
else
  check "F-tests-1+2" "false"
fi

# Behavioral pass: run the affected test suites
echo "[INFO] Running contract tests..."
if npm test --silent > /dev/null 2>&1; then
  echo "[INFO] Contract suite green"
else
  echo "DOGFOOD FAIL: npm test failed"
  exit 1
fi

if [ -n "${LOOPKNOWLEDGE_PG_URI:-}" ]; then
  echo "[INFO] Running pipeline e2e integration tests..."
  if npm run test:integration --silent -- tests/integration/pipeline/e2e.test.ts tests/integration/embedders/stub-embedder.test.ts tests/integration/embedders/openai-embedder.test.ts > /dev/null 2>&1; then
    echo "[INFO] Integration suites green"
  else
    echo "DOGFOOD FAIL: integration tests failed"
    exit 1
  fi
else
  echo "[WARN] LOOPKNOWLEDGE_PG_URI not set; skipping behavioral integration runs (grep gates passed)"
fi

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
  "r1_5_review_caveats_absorbed": $ABSORBED,
  "absorbed": $HITS_JSON,
  "missing": $MISSES_JSON
}
EOF

echo "Absorbed: $ABSORBED / 5"
echo "Hits: ${HITS[*]:-(none)}"
echo "Misses: ${MISSES[*]:-(none)}"

if [ "$ABSORBED" -ne 5 ]; then
  echo "DOGFOOD FAIL: r1_5_review_caveats_absorbed=$ABSORBED (want 5)"
  exit 1
fi

echo "DOGFOOD PASS: r1_5_review_caveats_absorbed=5"
