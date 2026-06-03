#!/usr/bin/env bash
#
# R1.4.x.1 dogfood gate — Goal SMART metric `review_caveats_absorbed == 10`.
#
# Cada uma das 10 MAJOR caveats reportadas por /review r1-4-x-retrievers-hardening
# é verificada via grep/check determinístico. Script é idempotente — pode rodar
# multiplas vezes sem side effects.

set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-4-x-1-review-caveats-cleanup.json"
mkdir -p "$(dirname "$EVIDENCE")"

ABSORBED=0
declare -a HITS=()
declare -a MISSES=()

check() {
  local id="$1"
  local result="$2"
  local weight="${3:-1}"
  if [ "$result" = "true" ]; then
    ABSORBED=$((ABSORBED + weight))
    HITS+=("$id")
  else
    MISSES+=("$id")
  fi
}

# F-2: T0.1 default test usa vi.mock + spy real (não vacuous not.toThrow)
if grep -q "vi.mock.*tiktoken-tokenizer" tests/integration/embedders/openai-embedder.test.ts \
  && grep -q "tokenizerInstance.dispose\|mockedFactory" tests/integration/embedders/openai-embedder.test.ts; then
  check "F-2" "true" 1
else
  check "F-2" "false" 1
fi

# F-3 + F-10: composeFilter assina (filter, builder: ParamBuilder) +
# ParamBuilder sem _offset/peekNext + ParamBuilder publico em barrel.
# (M-1 _offset removed acompanha mas nao conta no target=10 — M-1 e MINOR.)
if grep -q "builder: ParamBuilder" src/retrievers/filter-composer.ts \
  && ! grep -qE "_offset|peekNext\(" src/retrievers/_internal/param-builder.ts \
  && grep -q "ParamBuilder" src/retrievers/index.ts; then
  check "F-3+F-10" "true" 2
else
  check "F-3+F-10" "false" 2
fi

# F-4: c. alias JSDoc presente
if grep -q "c.\` alias\|hardcode the .c. alias" src/retrievers/filter-composer.ts; then
  check "F-4" "true" 1
else
  check "F-4" "false" 1
fi

# F-5 + F-6: dead exports removidos
if ! grep -q "export function computeAggregate\|export function resetEvidence\|export function readCurrentEvidence" tests/_helpers/dogfood-evidence.ts; then
  check "F-5+F-6" "true" 2
else
  check "F-5+F-6" "false" 2
fi

# F-7: CHANGELOG menciona EC-5 semantic clarification + F-7 ID
if grep -q "F-7 absorbed\|EC-5 semantic clarification" CHANGELOG.md; then
  check "F-7" "true" 1
else
  check "F-7" "false" 1
fi

# F-8: CHANGELOG menciona F-8 absorbed (SQL hardening backfill)
if grep -q "F-8 absorbed" CHANGELOG.md; then
  check "F-8" "true" 1
else
  check "F-8" "false" 1
fi

# F-9: HNSW EXPLAIN test presente
if grep -q "integration_uses_hnsw_index\|hasHnswScan\|enable_seqscan = off" tests/integration/retrievers/vector-retriever.integration.test.ts; then
  check "F-9" "true" 1
else
  check "F-9" "false" 1
fi

# F-11: redundant OPENAI_API_KEY assignment foi deletado
# Heuristica: occurrence count <= 1 no openai-embedder.test.ts
COUNT=$(grep -c "process.env.OPENAI_API_KEY = 'sk-test-1234'" tests/integration/embedders/openai-embedder.test.ts || true)
if [ "$COUNT" -le 1 ]; then
  check "F-11" "true" 1
else
  check "F-11" "false" 1
fi

# Write evidence
cat > "$EVIDENCE" <<EOF
{
  "review_caveats_absorbed": $ABSORBED,
  "hits": [$(printf '"%s",' "${HITS[@]}" | sed 's/,$//')],
  "misses": [$(printf '"%s",' "${MISSES[@]}" | sed 's/,$//')]
}
EOF

echo "Absorbed: $ABSORBED / 10"
echo "Hits: ${HITS[*]:-(none)}"
echo "Misses: ${MISSES[*]:-(none)}"

if [ "$ABSORBED" -ne 10 ]; then
  echo "DOGFOOD FAIL: review_caveats_absorbed=$ABSORBED (want 10)"
  exit 1
fi

echo "DOGFOOD PASS: review_caveats_absorbed=10"
