# Edge Case Review — retrieval-parity-pack (implementation plan)

Date: 2026-07-03
Plan analyzed: .claude/knowledge-base/plans/retrieval-parity-pack-plan.md
Tasks analyzed: 8 (T1.1–T4.2)
Cases found: 5 (EDGE: 3, NEGATIVE: 2 | MUST FIX: 0, SHOULD TEST: 3, DOCUMENT: 2)

The plan already bakes in the primary edges (empty result set, `cap=1`, future `created_at` clamp,
`recency_bias=false` byte-identical, invalid values → typed 4xx at the HTTP boundary, isolation
re-proof, backward-compat defaulted field). No MUST-FIX. The items below are additional interaction
edges worth a test or an explicit note — none require reworking the design.

## MUST FIX

(none — the design handles every input-boundary failure with a typed error or a documented no-op)

## SHOULD TEST

### EC-1: `max_chunks_per_document` cap interacts with `rerank_top_n`
- **Affected task:** T1.2 / T1.3
- **Kind:** EDGE (extreme of valid)
- **Scenario:** cap reduces the candidate set below `rerank_top_n` (e.g., cap=1 leaves 3 chunks, `rerank_top_n=10`). Reranker then returns ≤3, not 10.
- **Suggested test:** `test_cap_below_rerank_top_n_returns_capped_count()` — assert the response size == capped size, not `rerank_top_n`; documents the order (cap → top_k → rerank) is honored.

### EC-2: recency on a batch-ingested collection (near-identical `created_at`)
- **Affected task:** T2.2 / T2.3
- **Kind:** EDGE
- **Scenario:** a collection ingested in one batch has near-identical `created_at` across all chunks → the recency term is ~equal for all → `recency_bias=true` is effectively a no-op (correct, but a caller might expect it to "do something").
- **Suggested test:** `test_recency_is_near_noop_when_all_chunks_same_age()` — assert ordering is (near) unchanged; this is honest behavior, and the test pins it so nobody "fixes" it into per-document recency later.

### EC-3: `content_type` metadata holds a non-string (number/object/null)
- **Affected task:** T3.1
- **Kind:** NEGATIVE (invalid/unexpected stored data)
- **Scenario:** a future writer puts `metadata.content_type = 123` or `{}`; the serializer must not emit a non-string into the `z.string()` field.
- **Suggested test:** `test_non_string_content_type_falls_back_to_text()` — assert coercion/default to `'text'`, no schema parse error.

## DOCUMENT

### EC-4: `recency_bias` + `max_chunks_per_document` combined ordering
- **Kind:** EDGE
- **Accepted risk:** when both are set, the pipeline order is: recency re-weights scores → cap per document (on the re-weighted scores) → top_k → rerank. This is the intended composition (recency decides "newest-relevant", then diversity caps). The plan documents the order per-feature; a one-line note in the implementation summary that the COMBINED order is `recency → cap → top_k → rerank` is sufficient (no extra test beyond T4.1 parity + each feature's own test).

### EC-5: `LOOPKNOWLEDGE_RECENCY_DECAY` override with an out-of-range value
- **Kind:** NEGATIVE
- **Accepted risk:** if an operator sets `LOOPKNOWLEDGE_RECENCY_DECAY=1.5` or `-0.2` (outside `(0,1)`), the decay term degenerates. Mitigation is already implied by D1 ("bounded") — clamp the env-parsed decay to `(0,1)` at the composition root with a logged warning, rather than a hard crash (fail-safe for a config knob, consistent with `rules/error-handling.md` recoverable-vs-unrecoverable). Fold into T2.3 as a one-line clamp; no separate task.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1/T1.2/T1.3 | 1 (EC-1) | 0 | 0 | 1 | 0 |
| T2.2/T2.3 | 1 (EC-2) | 1 (EC-5) | 0 | 1 | 1 |
| T3.1 | 0 | 1 (EC-3) | 0 | 1 | 0 |
| T4.x | 1 (EC-4) | 0 | 0 | 0 | 1 |

**Coverage check:** every task touching an input boundary has both an EDGE and a NEGATIVE lens considered.

**Verdict:** PLAN OK — no MUST-FIX. The 3 SHOULD-TEST items (EC-1/EC-2/EC-3) are folded into the existing tasks' TDD lists as additional RED cases; the 2 DOCUMENT items (EC-4 combined-order note, EC-5 decay clamp) are one-line additions to T2.3 + the implementation summary. Plan proceeds to `/deps-audit` → `/plan-confidence`.
