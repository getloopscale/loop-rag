#!/usr/bin/env bash
#
# R1.4.x dogfood gate — Goal SMART metric `retrievers_hardening_gates_passed == 8`.
#
# Per plan v1.1 § Dogfood Evolution + T4.1 EC-2:
#   1. Reset the evidence file (so a stale 8 from a previous run cannot
#      silently mask a regression).
#   2. Run the CONTRACT suite first — covers scenario #6
#      (ParamBuilder unit test under src/retrievers/__tests__/).
#   3. Run the INTEGRATION suite — covers scenarios 1-5, 7, 8 +
#      the `zzz-hardening-aggregator.test.ts` which writes the final
#      `retrievers_hardening_gates_passed` field.
#   4. Read the field via jq and assert == 8.

set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.json"
LOG=".claude/knowledge-base/dogfood/evidence/r1-4-x-retrievers-hardening.log"

mkdir -p "$(dirname "$EVIDENCE")"
rm -f "$EVIDENCE"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] R1.4.x dogfood gate starting" | tee "$LOG"

# 1) Contract suite: param-builder unit test records scenario #6
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Running contract suite (src/retrievers/__tests__)" | tee -a "$LOG"
npm test -- src/retrievers/__tests__/ 2>&1 | tee -a "$LOG"

# 2) Integration suite: scenarios 1-5, 7, 8 + aggregator
#    LOOPKNOWLEDGE_PG_URI MUST be set for the integration scenarios that touch
#    real pgvector to actually run (otherwise describeIntegration SKIPs).
if [ -z "${LOOPKNOWLEDGE_PG_URI:-}" ]; then
  echo "FATAL: LOOPKNOWLEDGE_PG_URI is not set; aggregator integration scenarios will SKIP and gate cannot reach 8" | tee -a "$LOG"
  exit 1
fi

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Running integration suite (tests/integration/retrievers + tests/integration/embedders)" | tee -a "$LOG"
npm run test:integration -- \
  tests/integration/retrievers/ \
  tests/integration/embedders/ 2>&1 | tee -a "$LOG"

# 3) Compute the aggregate metric HERE (not in vitest). Rationale: vitest's
#    `zzz-` alphabetical-last trick only orders WITHIN a directory; across
#    `tests/integration/retrievers/` + `tests/integration/embedders/` the
#    aggregator file might run before some embedder tests have recorded
#    their passes, producing a stale count. Doing the intersection in bash
#    AFTER both vitest invocations completed is race-free.
if [ ! -f "$EVIDENCE" ]; then
  echo "DOGFOOD FAIL: evidence file $EVIDENCE was not created by the test suites" | tee -a "$LOG"
  exit 1
fi

LOCKED='["T0.1 default_tokenizer_dispose_chains","T0.1 injected_tokenizer_lifecycle_not_disposed","T0.2 wraps_raw_tokenizer_error_in_embedder_error","T0.3 oversized_txt_exists_and_exceeds_safety_margin","T1.1 filter_composer_resolves_at_public_path","T2.1 ParamBuilder_bind_returns_placeholder_and_pushes_value","T2.2 rerank_undefined_does_not_throw","T3.1 integration_filter_gt_real_pgvector"]'

VALUE=$(jq --argjson locked "$LOCKED" '[.passed_titles[] | select($locked | index(.) != null)] | unique | length' "$EVIDENCE")
PASSED_COUNT=$(jq -r '.passed_titles | length' "$EVIDENCE")

# Write the authoritative metric back to the evidence file.
TMP="${EVIDENCE}.tmp"
jq --argjson value "$VALUE" '. + {retrievers_hardening_gates_passed: $value}' "$EVIDENCE" > "$TMP"
mv "$TMP" "$EVIDENCE"

echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] passed_titles count: $PASSED_COUNT" | tee -a "$LOG"
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] retrievers_hardening_gates_passed: $VALUE" | tee -a "$LOG"

if [ "$VALUE" != "8" ]; then
  echo "DOGFOOD FAIL: retrievers_hardening_gates_passed=$VALUE (want 8)" | tee -a "$LOG"
  echo "Missing scenarios (compare with plan v1.1 § Phase 4 T4.1 Deep Dive table):" | tee -a "$LOG"
  jq '.passed_titles' "$EVIDENCE" | tee -a "$LOG"
  exit 1
fi

echo "DOGFOOD PASS: retrievers_hardening_gates_passed=$VALUE" | tee -a "$LOG"
