#!/usr/bin/env bash
# Dogfood gate for R1.3 — runs the embedders dogfood-gate suite, extracts
# pass/fail per named scenario, and writes evidence JSON at the path
# declared in the plan's `## Dogfood Evolution`.
#
# Plan: .claude/knowledge-base/plans/r1-3-embedders-plan.md v1.1
#
# Aggregate metric `embeddings_determinism_and_separation` is 1 IFF BOTH
# stub gates pass:
#   - dogfood gate stub cosine_self_similarity == 1.0 for full corpus
#   - dogfood gate stub pairwise_max_cosine_between_distinct_inputs < 0.95
#
# The OpenAI provider tests are gated by `OPENAI_API_KEY` and report as
# augmentation — `openai_skipped=true` when the key is absent. CI never
# carries the key, so the aggregate is intentionally stub-driven to keep
# the gate reproducible offline (Goal SMART definition).
#
# Pattern mirrors scripts/dogfood-chunks-within-token-budget.sh (R1.2) and
# scripts/dogfood-loaded-chunks.sh (R1.1).

set -euo pipefail

EVIDENCE_DIR=".claude/knowledge-base/dogfood/evidence"
EVIDENCE_FILE="${EVIDENCE_DIR}/r1-3-embedders.json"

mkdir -p "$EVIDENCE_DIR"

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

# Tolerate non-zero exit so we still emit evidence on failure.
npm run test:integration -- tests/integration/embedders/dogfood-gate.test.ts \
  --reporter=json --outputFile="$TMP" >/dev/null 2>&1 || true

if [[ ! -s "$TMP" ]]; then
  cat > "$EVIDENCE_FILE" <<JSON
{"metric_name":"embeddings_determinism_and_separation","value":0,"reason":"vitest produced no JSON output"}
JSON
  echo "Wrote $EVIDENCE_FILE with embeddings_determinism_and_separation=0 (no test output)"
  exit 0
fi

count_passed() {
  jq --arg p "$1" '
    [ .testResults[]?.assertionResults[]?
      | select(.title | test($p))
      | select(.status == "passed")
    ] | length
  ' "$TMP"
}

count_skipped() {
  jq --arg p "$1" '
    [ .testResults[]?.assertionResults[]?
      | select(.title | test($p))
      | select(.status == "skipped" or .status == "pending" or .status == "todo")
    ] | length
  ' "$TMP"
}

STUB_SELF=$(count_passed "dogfood gate stub cosine_self_similarity == 1.0 for full corpus")
STUB_SEP=$(count_passed "dogfood gate stub pairwise_max_cosine_between_distinct_inputs < 0.95")

OAI_SELF=$(count_passed "dogfood gate openai cosine_self_similarity == 1.0 for full corpus")
OAI_SEP=$(count_passed "dogfood gate openai pairwise_max_cosine_between_distinct_inputs < 0.95")

OAI_SELF_SKIPPED=$(count_skipped "dogfood gate openai cosine_self_similarity == 1.0 for full corpus")
OAI_SEP_SKIPPED=$(count_skipped "dogfood gate openai pairwise_max_cosine_between_distinct_inputs < 0.95")

if [[ "$OAI_SELF_SKIPPED" -ge 1 && "$OAI_SEP_SKIPPED" -ge 1 ]]; then
  OAI_SKIPPED_BOOL="true"
else
  OAI_SKIPPED_BOOL="false"
fi

# Primary metric: 1 only when BOTH stub gates pass; 0 otherwise.
if [[ "$STUB_SELF" -eq 1 && "$STUB_SEP" -eq 1 ]]; then
  VALUE=1
else
  VALUE=0
fi

cat > "$EVIDENCE_FILE" <<JSON
{
  "metric_name": "embeddings_determinism_and_separation",
  "value": ${VALUE},
  "observables": {
    "stub_cosine_self_similarity_passed": ${STUB_SELF},
    "stub_pairwise_max_below_0_95_passed": ${STUB_SEP},
    "openai_cosine_self_similarity_passed": ${OAI_SELF},
    "openai_pairwise_max_below_0_95_passed": ${OAI_SEP},
    "openai_skipped": ${OAI_SKIPPED_BOOL}
  }
}
JSON

echo "Wrote $EVIDENCE_FILE with embeddings_determinism_and_separation=${VALUE}"
