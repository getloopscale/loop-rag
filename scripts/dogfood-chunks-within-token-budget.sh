#!/usr/bin/env bash
# Dogfood gate for R1.2 — runs the chunker integration suite, derives
# `chunks_within_token_budget` + complementary observables, and writes
# evidence JSON at the path declared in the plan's `## Dogfood Evolution`.
#
# Plan: .claude/knowledge-base/plans/r1-2-chunkers-plan.md v1.1
#
# Pattern mirrors scripts/dogfood-loaded-chunks.sh (R1.1). Each named
# scenario in tests/integration/chunkers/dogfood-gate.test.ts maps to
# one observable; the script counts passed assertions and reports the
# binary ratio (gates are intentionally test-encoded, not numerically
# derived here, to keep this script generic).

set -euo pipefail

EVIDENCE_DIR=".claude/knowledge-base/dogfood/evidence"
EVIDENCE_FILE="${EVIDENCE_DIR}/r1-2-chunkers-within-token-budget.json"

mkdir -p "$EVIDENCE_DIR"

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

# Tolerate non-zero exit so we still emit evidence on failure.
npm run test:integration -- tests/integration/chunkers/dogfood-gate.test.ts \
  --reporter=json --outputFile="$TMP" >/dev/null 2>&1 || true

if [[ ! -s "$TMP" ]]; then
  echo '{"metric_name":"chunks_within_token_budget","value":0,"reason":"vitest produced no JSON output"}' \
    > "$EVIDENCE_FILE"
  echo "Wrote $EVIDENCE_FILE with chunks_within_token_budget=0 (no test output)"
  exit 0
fi

# Each named scenario corresponds to one observable. Pass = 1, fail = 0.
# `chunks_within_token_budget` is the AND of the recursive + heading-aware
# >= 0.99 gates.
RECURSIVE_BUDGET=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("dogfood gate recursive chunks_within_token_budget"))
    | select(.status == "passed")
  ] | length
' "$TMP")

HEADING_BUDGET=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("dogfood gate heading_aware chunks_within_token_budget"))
    | select(.status == "passed")
  ] | length
' "$TMP")

RECURSIVE_COUNT=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("chunk_count_recursive_5_to_15"))
    | select(.status == "passed")
  ] | length
' "$TMP")

HEADING_COUNT=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("chunk_count_heading_aware_3_to_20"))
    | select(.status == "passed")
  ] | length
' "$TMP")

ATOMIC=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("oversize_atomic_chunks_count == 0"))
    | select(.status == "passed")
  ] | length
' "$TMP")

# Primary metric: 1.0 only when BOTH budget gates pass; 0.0 otherwise.
if [[ "$RECURSIVE_BUDGET" -eq 1 && "$HEADING_BUDGET" -eq 1 ]]; then
  VALUE="1.0"
else
  VALUE="0.0"
fi

cat > "$EVIDENCE_FILE" <<JSON
{
  "metric_name": "chunks_within_token_budget",
  "value": ${VALUE},
  "observables": {
    "recursive_within_budget_passed": ${RECURSIVE_BUDGET},
    "heading_aware_within_budget_passed": ${HEADING_BUDGET},
    "chunk_count_recursive_5_to_15_passed": ${RECURSIVE_COUNT},
    "chunk_count_heading_aware_3_to_20_passed": ${HEADING_COUNT},
    "oversize_atomic_zero_passed": ${ATOMIC}
  }
}
JSON

echo "Wrote $EVIDENCE_FILE with chunks_within_token_budget=${VALUE}"
