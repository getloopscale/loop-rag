# Discover Edge Case Review — retrieval-parity-pack

Date: 2026-07-03
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/retrieval-parity-pack-plan.md
Research questions analyzed: 6
Edge cases found: 4 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 2)

All 9 cited reference paths were verified to exist on disk, and the line-exact citations
(`node_recency.py:171` `time_decay=0.99`, `:205` decay formula, `:172` `last_accessed_key`,
`r2r/.../document.py:99` `document_type`) were spot-checked accurate. No citation is fabricated
or drifted → no MUST-FIX. The remaining items are execution robustness + interpretation guards.

## MUST FIX

(none — every cited path resolves and the formula/field line numbers are accurate)

## SHOULD TEST

### EC-1: `ast-grep` binary not on PATH — Fase A queries would fail as written
- **Affected question:** Q1, Q2, Q3, Q4 (every question whose Fase A uses `ast-grep run`)
- **Family:** Method / Tools
- **Scenario:** During `/discover-execute`, the plan's Fase A commands (`ast-grep run -p '...'`) invoke a binary named `ast-grep`, which is NOT on PATH (only `/usr/bin/sg` exists, and `sg` is ambiguous — it may be the util-linux `sg`, not ast-grep). The Fase A hotspot-mapping step errors out.
- **Impact:** None on the blueprint substance — Fase B (Read) is the substance and every target file is already located to a line range. Fase A is only a convenience hotspot map here.
- **Suggested halt-loop checkpoint:** "If `ast-grep`/`sg` is unavailable or errors, SKIP Fase A and go straight to Fase B Read at the cited line range (the files are small and pre-located) — do NOT mark the question BLOCKED for a missing Fase-A tool."

### EC-2: llama-index carries TWO content-type models — conflating them corrupts the Q3 answer
- **Affected question:** Q3
- **Family:** Interpretation
- **Scenario:** llama-index models content-type in two distinct ways: (a) `ObjectType` enum (`schema.py:227` — TEXT/IMAGE/INDEX/DOCUMENT/MULTIMODAL, a *node-class* discriminator via `get_type()`) and (b) `mimetype: str = "text/plain"` (`schema.py:779` — a MIME string on `TextNode`). A blueprint that merges these into one "content_type field" would misrepresent the prior art and mis-inform theo-rag's field-name ADR.
- **Impact:** Wrong recommendation for `chunk_content_type` (MIME string vs enum vs node-class).
- **Suggested halt-loop checkpoint:** "In Q3, capture ObjectType (node-class enum) and `mimetype` (MIME string) as SEPARATE rows; the theo-rag recommendation must pick ONE model explicitly and say why (default `text` string ≈ llama-index `mimetype` simplified, not the ObjectType enum)."

## DOCUMENT

### EC-3: Per-document cap is NOT FOUND in any reference — the negative IS the finding
- **Accepted risk:** Q2 will return "NOT FOUND" for a per-document cap in both llama-index and r2r (only MMR exists, as diversity, not a hard per-doc cap). This is expected and already declared in ADR D2. The blueprint MUST state this negative explicitly and conclude `max_chunks_per_document` is a theo-rag-original simple cap (not a ported algorithm). Not a defect — honest prior-art gap.

### EC-4: llama-index time-decay reads `__last_accessed__`, not ingestion time — semantic mismatch to note
- **Accepted risk:** llama-index's `TimeWeightedPostprocessor` decays by a `__last_accessed__` metadata timestamp (recency-of-*access*), whereas theo-rag's `recency_bias` will decay by `chunks.created_at` (recency-of-*ingestion*). The decay FORMULA ports cleanly (`(1-decay)**hours_passed`); only the timestamp SOURCE differs. The blueprint must note this so the M10 ADR picks `created_at` deliberately and does not blindly copy the `__last_accessed__` mutate-on-read behavior (llama-index writes the access time back at `node_recency.py:222` — theo-rag must NOT mutate chunks on retrieval).

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 1 | 0 | 1 (EC-1) | 1 (EC-4) |
| Q2 | 1 | 0 | 0 | 1 (EC-3) |
| Q3 | 1 | 0 | 1 (EC-2) | 0 |
| Q4 | 1 | 0 | (EC-1 shared) | 0 |
| Q5 | 0 | 0 | 0 | 0 |
| Q6 | 0 | 0 | 0 | 0 |

**Verdict:** DISCOVERY PLAN OK — no MUST-FIX; the 2 SHOULD-TEST items are halt-loop robustness guards (tool fallback + content-type disambiguation) and the 2 DOCUMENT items are prior-art nuances the blueprint must surface honestly. Plan proceeds to `/discover-plan-confidence` as-is; the SHOULD-TEST guards are folded into `/discover-execute` behavior.
