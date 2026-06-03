#!/usr/bin/env bash
# Dogfood gate for R1.1 — extracts `loaded_chunks_count` from the vitest
# integration suite. Emits {"metric_name": "loaded_chunks_count", "value": N}
# at the evidence path declared in the plan's `## Dogfood Evolution` section.
#
# Plan: .claude/knowledge-base/plans/r1-1-loaders-plan.md (v1.1 T0.4 — EC-4 + EC-5)
#
# Why a wrapper instead of running vitest directly: Vitest 4 JSON does not
# expose `loaded_chunks_count` as a top-level field; it lists pass/fail per
# assertion. /dogfood-validate is a generic skill — it cannot know how to
# derive the metric. This script defines the extraction (count assertions
# whose title matches `loads .* fixture into >= 1 chunks` that passed) and
# writes the metric in the canonical shape /dogfood-validate consumes.

set -euo pipefail

EVIDENCE_DIR=".claude/knowledge-base/dogfood/evidence"
EVIDENCE_FILE="${EVIDENCE_DIR}/r1-1-loaders-loaded-chunks-count.json"

mkdir -p "$EVIDENCE_DIR"

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

# Run vitest integration; tolerate exit != 0 so the metric reflects reality
# even when tests fail.
npm run test:integration -- tests/integration/loaders/ \
  --reporter=json --outputFile="$TMP" >/dev/null 2>&1 || true

if [[ ! -s "$TMP" ]]; then
  echo '{"metric_name":"loaded_chunks_count","value":0,"reason":"vitest produced no JSON output"}' \
    > "$EVIDENCE_FILE"
  echo "Wrote $EVIDENCE_FILE with loaded_chunks_count=0 (no test output)"
  exit 0
fi

PASSED=$(jq '
  [ .testResults[]?.assertionResults[]?
    | select(.title | test("loads .* fixture into >= 1 chunks"))
    | select(.status == "passed")
  ] | length
' "$TMP")

printf '{"metric_name":"loaded_chunks_count","value":%d}\n' "$PASSED" \
  > "$EVIDENCE_FILE"

echo "Wrote $EVIDENCE_FILE with loaded_chunks_count=$PASSED"
