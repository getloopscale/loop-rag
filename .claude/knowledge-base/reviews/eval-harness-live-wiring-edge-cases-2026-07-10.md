# Edge Case Review — eval-harness-live-wiring

Date: 2026-07-10
Tasks analyzed: 3 (T1.1, T2.1, T3.1)
Cases found: 6 (EDGE: 3, NEGATIVE: 3 | MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 2)

## MUST FIX

### EC-1: gold labels can't be chunk `id`s for a freshly-ingested live corpus
- **Affected task:** T3.1
- **Kind:** NEGATIVE (invalid assumption — a wrong-by-construction test)
- **Family:** State
- **Scenario:** Chunk `id`s are generated at ingest, so `labeled-corpus.json` cannot hardcode
  `gold_chunk_ids` as chunk ids before the docs are ingested. With the default `matchOn: 'id'`, the
  live config's gold labels would never match → `recall_at_k` always 0, and `test_live_config_finds_
  planted_gold_chunk` would be un-passable (or worse, pass falsely at 0).
- **Impact:** the wiring test proves nothing; the whole live tier reports 0 by construction.
- **Suggested fix:** label the live corpus by **`document_id`** (deterministic — we set doc ids at
  ingest) and run the live config with `matchOn: 'document_id'` (already supported, `types.ts:73`
  `EvalDeps.matchOn`). Update T3.1 pseudo-code + the "finds planted gold" test to assert on document_id.

### EC-2: a corrupt/partial baseline JSON must fail-fast, not silently become "no baseline"
- **Affected task:** T3.1
- **Kind:** NEGATIVE (invalid input / failure)
- **Family:** Format
- **Scenario:** `readBaselineOrNull` returns null on ABSENT (correct) but, if it also swallows a JSON
  parse error as null, a corrupt baseline would silently skip regression detection — a regression could
  ship undetected (Rule 8 — a swallowed error is the most dangerous bug).
- **Impact:** silent loss of the regression guard — the exact failure the harness exists to prevent.
- **Suggested fix:** distinguish ABSENT (file not found → null, OK to skip diff on first run) from
  CORRUPT (present but unparseable → throw a typed error with the path). Add a NEGATIVE unit test in the
  T2.1 baseline test OR a T3.1 runner guard asserting the typed throw on malformed JSON.

## SHOULD TEST

### EC-3: precision/NDCG denominators at the empty/oversized boundary
- **Affected task:** T1.1
- **Kind:** EDGE (extreme of valid)
- **Suggested test:** `test_precision_at_k_empty_retrieved_is_zero` (retrieved `[]` → 0, not NaN) and
  `test_ndcg_at_k_gold_larger_than_k` (|gold| > k → IDCG computed over `min(k,|gold|)`, score ≤ 1, never
  > 1 and never divide-by-zero). Assert the exact boundary value.

### EC-4: embedder jitter could make the "finds planted gold" integration test flaky
- **Affected task:** T3.1
- **Kind:** EDGE (rare-but-real: real-model non-determinism)
- **Suggested test:** make the planted query near-verbatim the planted doc's text so recall is robust,
  and assert a LOW floor (`recall_at_k > 0`), not an exact score — the harness proves wiring, not a
  tuned number (mirrors r2r's existence/count assertions, `test_retrieval.py`).

## DOCUMENT

### EC-5: first live run against an OLD baseline (recall/mrr only) reports the 3 new metrics as "new"
- **Kind:** NEGATIVE-adjacent (schema evolution)
- **Accepted risk:** T2.1 already treats a metric absent in the prior baseline as `new`, never a
  regression — so the first run after adding precision/hit-rate/NDCG correctly does not false-alarm. No
  code change; noted so the executor keeps that branch.

### EC-6: small hand-curated corpus → metrics are illustrative, not statistically robust
- **Kind:** EDGE (accepted scope limit)
- **Accepted risk:** already captured as Drawback R1 — the corpus is honestly labeled a seed; growing it
  is a follow-up, not a blocker.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 | 0 |
| T2.1 | 0 | 1 | 0 | 0 | 1 |
| T3.1 | 2 | 2 | 2 | 1 | 1 |

**Coverage check:** every task touching an input boundary has both an EDGE and a NEGATIVE case
considered. **Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 + EC-2 (MUST FIX) into T3.1 before
`/plan-confidence`.
