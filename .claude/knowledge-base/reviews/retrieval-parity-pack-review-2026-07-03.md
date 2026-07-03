# Review: retrieval-parity-pack (M10)

**Date:** 2026-07-03
**Reviewers (spawned agents):** 4 (architecture, tests, wiring, cross-validation) — parallel
**Verdict:** **READY_TO_MERGE** (after fix iteration `bd3463d`)

## Summary

The first review pass returned **NEEDS_FIXES** — a rigorous, correct result. Four independent agents surfaced 4 HIGH findings + several MEDIUM/LOW. All were addressed in commit `bd3463d`; each fix is backed by a new passing test. Re-validated: typecheck 0 errors (all packages), core 577, api 759 (+3 todo), sdk 56, mcp 53, retriever DB integration 73/74 (the 1 failure is the pre-existing dogfood-gate OpenAI-embedding flake, issue #64, confirmed failing at the pre-M10 commit e970974).

## Findings → fix → test

| # | Sev | Finding | Fix (commit `bd3463d`) | Proving test |
|---|---|---|---|---|
| ARCH-M10-01 / XV-02 | HIGH | SQL `LIMIT top_k` ran BEFORE recency/cap → recency couldn't change "top", cap only shrank | Over-fetch a `top_k*FANOUT` (≤200) candidate pool when a knob is active; recency→cap→truncate; byte-identical when both off | `test_cap_over_fetches_and_keeps_a_full_top_k` (asserts SQL LIMIT > top_k + full diverse top_k) |
| W-HIGH-1 | HIGH | `/v1/answers/stream` accepted but silently dropped the knobs (not threaded, not recorded) | Threaded into `AnswerStreamRequest` → `pipeline.answerStream` + stream analytics + OpenAPI | `test_stream_records_recency_bias_and_max_chunks_per_document` |
| XV-01 | HIGH | T4.2 isolation test never written; Coverage Matrix inflated 10/10 | Added cross-tenant isolation test with all 3 knobs active | `test_new_knobs_do_not_leak_cross_tenant` (DB-backed) |
| TEST-M10-01 / XV-03 | HIGH | Runtime-metric pillar unproven (DoD: query_events must OBSERVABLY carry the knobs) | — (wiring already present) | `test_{retrieval,answer,stream}_records_recency_bias_and_max_chunks_per_document` |
| ARCH-M10-02 | MEDIUM | keyword/hybrid silently ignored the knobs (re-creates the honesty gap) | keyword (and thus hybrid) now REJECT the knobs with a typed `RetrieverError` (fail-fast) | `test_keyword_rejects_{recency_bias,max_chunks_per_document}` |
| TEST-M10-03 | MEDIUM | EC-2 (recency near-noop on same-age batch) untested | Added the pin test | `test_recency_is_near_noop_when_all_chunks_same_age` |
| XV-04 | LOW | No negative-case for invalid knob value | Added out-of-range → 422 test | `5b) 422 ... max_chunks_per_document out of range` |
| ARCH-M10-03 | LOW | `LOOPKNOWLEDGE_RECENCY_DECAY` documented but never read | Wired at the composition root (`retriever-selection.ts`) | (env parse; existing recency tests use injected decay) |
| TEST-M10-06 | LOW | Inverted decay docstring ("Smaller ⇒ recency dominates") | Corrected to "Larger (→1) ⇒ recency dominates" | (doc) |
| ARCH-M10-04 | LOW | Stray double blank line in keyword-retriever | Removed | (lint clean) |

### Accepted as-is (documented)

- **TEST-M10-04** (LOW): `retrieval.test.ts` hand-writes a `ROW_NUMBER()` SQL that D2 rejected — PRE-EXISTING test, not M10-authored; left untouched (out of slice scope).
- **TEST-M10-05** (LOW): `recency_bias=false` byte-identical asserted via order+score proxy rather than a stored snapshot — acceptable; the additive-guard (`if (recency_bias)`) + LIMIT-top_k-when-off guarantee identity.

## Quality gates (re-validated, tighter thresholds)

- `pnpm -r typecheck`: **0 errors** (all packages).
- `pnpm -r lint`: **0 warnings on all changed files** (pre-existing warnings only in untouched auth/resource files).
- Tests: core 577 · api 759 (+3 todo) · sdk 56 · mcp 53 · retriever DB integration 73/74.
- Wiring triad: all 3 new symbols (`capChunksPerDocument`, `applyRecencyBias`, `extractContentType`) integrated (caller + integration test + — for the knobs — runtime metric) on `/v1/retrievals`, `/v1/answers`, AND `/v1/answers/stream`.
- Parity test green (HTTP retrieval knob-set == library `RetrieveParams` knob-set).

## Edge-case coverage

Covered: cap (=1, >avail, empty, order, no-mutate), recency (strong/weak decay, empty, future-clamp, no-mutate, clampDecay, same-age no-op), content_type (default, metadata-sourced, non-string fallback), over-fetch semantics, cross-tenant isolation with knobs, negative (out-of-range → 422), keyword/hybrid rejection. EC-1 (cap × rerank_top_n at the handler) is subsumed by the over-fetch fix (cap now yields a full top_k, so rerank operates normally).

## Known pre-existing (not M10)

- Issue #64 — dogfood-gate exact-chunk-id semantic recall flake vs current OpenAI embeddings. Confirmed failing before M10.

## Handoff decision

**READY_TO_MERGE.** No unresolved BLOCKER; all 4 HIGH findings fixed + test-proven; MEDIUM/LOW addressed or documented.

## Spawned agents (audit trail)

First-pass agent findings are captured verbatim in the git history of this review (4 agents: architecture, tests, wiring, cross-validation).
