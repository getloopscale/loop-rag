#!/usr/bin/env bash
# Dogfood gate for R1.4 — runs the retrievers dogfood-gate suite, extracts
# pass/fail per named scenario, and writes evidence JSON.
#
# Plan: .claude/knowledge-base/plans/r1-4-retrievers-plan.md v1.1
#
# Aggregate metric `retrieval_top1_identity_recall` is 1 IFF BOTH stub
# gates pass:
#   - dogfood gate stub top1_identity_recall (query === fact → top-1 + score 1.0)
#   - dogfood gate stub pairwise_distinct (10 facts → 10 distinct top-1 ids)
#
# The OpenAI gate (semantic, expected_query path) is env-gated; CI
# typically lacks OPENAI_API_KEY and reports openai_skipped=true.
# The stub identity path runs against the real pgvector container
# (LOOPKNOWLEDGE_PG_URI required); when absent, vitest skips the gates and
# the aggregate is 0 with reason="pgvector_uri_missing".
#
# Pattern mirrors scripts/dogfood-embeddings.sh (R1.3) +
# scripts/dogfood-chunks-within-token-budget.sh (R1.2).

set -euo pipefail

EVIDENCE_DIR=".claude/knowledge-base/dogfood/evidence"
EVIDENCE_FILE="${EVIDENCE_DIR}/r1-4-retrievers.json"

mkdir -p "$EVIDENCE_DIR"

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

npm run test:integration -- tests/integration/retrievers/dogfood-gate.test.ts \
  --reporter=json --outputFile="$TMP" >/dev/null 2>&1 || true

if [[ ! -s "$TMP" ]]; then
  cat > "$EVIDENCE_FILE" <<JSON
{"metric_name":"retrieval_top1_identity_recall","value":0,"reason":"vitest produced no JSON output"}
JSON
  echo "Wrote $EVIDENCE_FILE with retrieval_top1_identity_recall=0 (no test output)"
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

STUB_ID=$(count_passed "dogfood gate stub top1_identity_recall")
STUB_DISTINCT=$(count_passed "dogfood gate stub pairwise_distinct")
STUB_ID_SKIPPED=$(count_skipped "dogfood gate stub top1_identity_recall")
OAI_SEM=$(count_passed "dogfood gate openai top1_semantic_recall")
OAI_SEM_SKIPPED=$(count_skipped "dogfood gate openai top1_semantic_recall")

# stub skipped iff entire describe block skipped (env-gate LOOPKNOWLEDGE_PG_URI).
if [[ "$STUB_ID_SKIPPED" -ge 1 ]]; then
  STUB_SKIPPED_BOOL="true"
  REASON="pgvector_uri_missing"
else
  STUB_SKIPPED_BOOL="false"
  REASON=""
fi

if [[ "$OAI_SEM_SKIPPED" -ge 1 ]]; then
  OAI_SKIPPED_BOOL="true"
else
  OAI_SKIPPED_BOOL="false"
fi

# Primary metric: 1 only when BOTH stub gates pass; 0 otherwise (including skipped).
if [[ "$STUB_ID" -eq 1 && "$STUB_DISTINCT" -eq 1 ]]; then
  VALUE=1
else
  VALUE=0
fi

if [[ -n "$REASON" ]]; then
  REASON_FIELD=", \"reason\": \"${REASON}\""
else
  REASON_FIELD=""
fi

cat > "$EVIDENCE_FILE" <<JSON
{
  "metric_name": "retrieval_top1_identity_recall",
  "value": ${VALUE}${REASON_FIELD},
  "observables": {
    "stub_top1_identity_recall_passed": ${STUB_ID},
    "stub_pairwise_distinct_passed": ${STUB_DISTINCT},
    "openai_top1_semantic_recall_passed": ${OAI_SEM},
    "stub_skipped": ${STUB_SKIPPED_BOOL},
    "openai_skipped": ${OAI_SKIPPED_BOOL}
  }
}
JSON

echo "Wrote $EVIDENCE_FILE with retrieval_top1_identity_recall=${VALUE}"
