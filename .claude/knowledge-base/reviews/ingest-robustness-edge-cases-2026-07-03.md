# Discover Edge Case Review — ingest-robustness

Date: 2026-07-03
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/ingest-robustness-plan.md
Research questions analyzed: 6
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 1, DOCUMENT: 2)

All 8 cited reference paths verified to exist (r2r document.py, llama-index ingestion/pipeline.py + tests + schema.py + pyproject, stripe-node Events.ts, inngest types.ts, r2r pyproject). No fabricated citation → no MUST-FIX.

## MUST FIX

(none — every cited path resolves; the plan explicitly names the theo-rag-already-ships boundary so the blueprint cannot re-derive shipped infra)

## SHOULD TEST

### EC-1: llama-index upserts by `ref_doc_id`, theo-rag will upsert by `external_id` — the mapping must be explicit
- **Affected question:** Q2
- **Family:** Interpretation
- **Scenario:** `_handle_upserts` keys on `ref_doc_id` + a content hash; theo-rag's stable identity is `(collection_id, external_id)` and its hash is `sha256_hash`. If the blueprint copies llama-index verbatim it may imply a global doc-id rather than a workspace/collection-scoped external_id.
- **Suggested halt-loop checkpoint:** "In Q2, state the identity-key MAPPING explicitly: llama-index `ref_doc_id`+hash ≈ theo-rag `(collection_id, external_id)`+`sha256_hash`; the update must stay workspace/collection-scoped (isolation)."

## DOCUMENT

### EC-2: r2r `version` is a scalar STRING — theo-rag chose an integer counter
- **Accepted risk:** Q1 will show r2r stores `version: str`. theo-rag's DoD chose `version: integer default 1` (a monotonic counter). The blueprint must note the deliberate divergence (integer counter is simpler + orderable; string version is r2r's ingestion-run label). Not a defect — a documented choice.

### EC-3: stripe/inngest events are a TAXONOMY, not a delivery mechanism — theo-rag reuses its own signed delivery
- **Accepted risk:** Q3 borrows only the NAMING convention (`resource.action`, past-tense verb) from stripe/inngest — NOT their delivery/signing (theo-rag already has HMAC-SHA256 signed delivery). The blueprint must scope Q3 to naming only, per the D2 already-ships boundary.

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 0 | 1 (EC-2) |
| Q2 | 1 | 0 | 1 (EC-1) | 0 |
| Q3 | 1 | 0 | 0 | 1 (EC-3) |
| Q4–Q6 | 0 | 0 | 0 | 0 |

**Verdict:** DISCOVERY PLAN OK — no MUST-FIX; the SHOULD-TEST (identity-key mapping) is a halt-loop guard folded into `/discover-execute`; the 2 DOCUMENT notes (integer-vs-string version, naming-only borrow) are blueprint nuances. Proceeds to `/discover-execute` as-is.
