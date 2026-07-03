# Edge Case Review — ingest-robustness (implementation plan)

Date: 2026-07-03
Plan analyzed: .claude/knowledge-base/plans/ingest-robustness-plan.md
Tasks analyzed: 6 (T1.1, T2.1, T2.2, T3.1, T4.1, T4.2)
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

(none — the plan already carries the 3-axis precedence, the race-recovery row in Failure scenarios, cross-tenant isolation T4.2, and the deleting-doc guard in T2.2 Deep Dives. Coverage Matrix 8/8, plan-confidence SHIPPABLE 98.0.)

## SHOULD TEST

### EC-1: version bump on a document currently `deleting` / `failed`
- **Affected task:** T2.2
- **Family:** State machine
- **Scenario:** a re-ingest by external_id lands while the existing doc is in `deleting` (soft-delete in flight) or terminal `failed`. Blindly `updateWithVersionBump` could resurrect a deleting doc or re-queue a failed one ambiguously.
- **Suggested test:** T2.2 asserts a re-ingest on a `deleting` doc is refused (typed 4xx / conflict), and a re-ingest on a `failed` doc creates a fresh version + re-queues (recovery is the desired behavior). The plan's Failure-scenarios row already names the `deleting` guard — add the `failed` case to the T2.2 RED set.

### EC-2: `document.version_created` payload must carry the NEW version number
- **Affected task:** T3.1
- **Family:** Contract completeness
- **Scenario:** a subscriber receiving `document.version_created` needs to know WHICH version was created; a payload without `version` forces a follow-up GET.
- **Suggested test:** T3.1's signed-subscriber test asserts the delivered payload contains `document_id` + `version` (= the bumped value) + `collection`. (Already noted in the plan's Unresolved Q1 = resolved-yes; fold into the RED assertion.)

## DOCUMENT

### EC-3: 3-axis precedence when TWO axes match at once (idempotency_key AND external_id)
- **Accepted risk / documented:** a request could carry BOTH an `idempotency_key` (matching a prior request) AND an `external_id` (matching an existing doc with new content). The plan's D2 precedence is: sha256 no-op → idempotency_key return-existing → external_id bump. So idempotency_key WINS (return-existing, no bump) — the request is a replay, honored as such. T4.1's matrix documents this ordering; no code change, just an explicit matrix row.

### EC-4: backfill of `version=1` on a large existing table
- **Accepted risk / documented:** the `ADD COLUMN version integer NOT NULL DEFAULT 1` rewrites nothing at write-time on modern Postgres (11+) — a non-volatile DEFAULT is a metadata-only change (no full-table rewrite). theo-rag targets pgvector on PG ≥ 15, so the migration is O(1). Documented so a reviewer does not flag a perceived table-rewrite risk.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 (EC-4) |
| T2.2 | 1 | 0 | 1 (EC-1) | 0 |
| T3.1 | 1 | 0 | 1 (EC-2) | 0 |
| T4.1 | 1 | 0 | 0 | 1 (EC-3) |

**Verdict:** PLAN OK — 0 MUST-FIX. The 2 SHOULD-TEST items (deleting/failed-state bump, version_created payload carries version) are folded into the T2.2 + T3.1 RED sets during `/implement`; the 2 DOCUMENT notes (dual-axis precedence, metadata-only backfill) are matrix/reviewer clarifications. Proceeds to `/implement`.
