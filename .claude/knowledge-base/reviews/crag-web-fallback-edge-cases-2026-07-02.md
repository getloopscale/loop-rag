# Edge Case Review — crag-web-fallback (M3 plan)

Date: 2026-07-02
Tasks analyzed: 7 (T1.1–T1.4, T2.1–T2.2, T3.1)
Cases found: 5 (EDGE: 2, NEGATIVE: 3 | MUST FIX: 2, SHOULD TEST: 1, DOCUMENT: 2)

The plan already carries a strong `## Failure scenarios` table (5xx / 429 / timeout / bad-json / empty
/ missing-key), all fail-soft. The gaps below are the ones NOT covered by that table.

## MUST FIX

### EC-1: Web search uses the ORIGINAL question vs the retrieval-tuned rewrite — under-specified
- **Affected task:** T1.4 (branch) + D3
- **Kind:** EDGE (which valid input feeds the web call)
- **Family:** Input
- **Scenario:** at the corpus-miss branch, both `question` (original) and `rewritten` (retrieval-optimized) are in scope. D3's pseudo-code searches with `question`, but the blueprint's langgraph reference (`langgraph_crag.ipynb`) web-searches with the **transformed** query. The plan does not state which, nor why.
- **Impact:** a query-rewrite is tuned for **vector similarity**, not web search; silently picking the wrong one degrades web-answer quality. An implementer could reasonably pick either.
- **Suggested fix:** ≤1 sentence in D3/T1.4 — web search uses the **original `question`** (natural-language queries serve web engines better than a vector-retrieval-tuned rewrite); document this as a conscious divergence from langgraph. (Implementation stays `deps.webSearch.search(question, …)`.)

### EC-2: The answer cache key must include `corrective_web_fallback`
- **Affected task:** T2.2
- **Kind:** NEGATIVE (stale/incorrect cached result served)
- **Family:** State
- **Scenario:** `answers.ts:235` keys the semantic answer cache by request params (top_k/rerank/self_check/corrective/model). If the new flag is NOT added to that key, a corpus-miss answer computed with the flag OFF (no web) is served for a later flag-ON request (and vice-versa).
- **Impact:** a caller enabling web fallback gets a stale non-web answer from cache — the feature silently does nothing on a cache hit.
- **Suggested fix:** add `corrective_web_fallback` to the answer-cache key param set in `answers.ts` (the same place `corrective` is included). ≤3 lines. Add a T2.2 sub-task + a RED test asserting the cache key differs when the flag flips.

## SHOULD TEST

### EC-3: One malformed result should not drop ALL web results
- **Affected task:** T1.2
- **Kind:** NEGATIVE (partial-bad response)
- **Family:** Format
- **Scenario:** if `ResponseSchema` requires every element of `results` to have `{content:string,url:string}` and Tavily returns 5 good + 1 missing `url`, a strict `safeParse` on the whole array fails → `[]` (all 5 good results lost). r2r maps per-result (`tavily_extract.py` loop), tolerating individual bad entries.
- **Suggested test:** `test_skips_malformed_results_keeps_valid()` — parse `results` as `z.array(z.unknown())`, map with a per-item safeParse, **filter out** invalid items, keep the valid ones. Assert 5-good + 1-bad → 5 chunks (not `[]`). Absorb the per-item-filter into T1.2's mapper.

## DOCUMENT

### EC-4: `corrective_web_fallback` is a no-op unless `corrective` is also true
- **Kind:** EDGE (flag combination)
- **Accepted risk:** the web branch lives inside the corrective block (`corrective-retrieve.ts:39` early-returns when `corrective !== true` or grader/rewriter absent). So `corrective_web_fallback:true` with `corrective:false` does nothing. This is correct by design (web fallback IS the corpus-miss branch of the corrective flow) — document it in the OpenAPI field description (T2.2) so callers know to set both. No code change.

### EC-5: `maxResults` extreme / invalid values
- **Kind:** NEGATIVE (invalid input)
- **Accepted risk:** a caller-supplied `maxResults` of 0 / negative / huge is passed to Tavily, which clamps server-side. Not caller-exposed in M3 (the handler does not surface `maxResults`; the adapter default is 6). Documented as accepted; if `maxResults` becomes caller-facing later, clamp to `[1,20]` then. No code change now.

## Summary

| Task | EDGE | NEGATIVE | MUST FIX | SHOULD TEST | DOCUMENT |
|------|------|----------|----------|-------------|----------|
| T1.1 | 0 | 0 | 0 | 0 | 0 |
| T1.2 | 1 (EC-5) | 1 (EC-3) | 0 | 1 | 1 |
| T1.4 | 1 (EC-1) | 0 | 1 | 0 | 0 |
| T2.2 | 1 (EC-4) | 1 (EC-2) | 1 | 0 | 1 |
| T2.1/T3.1 | 0 | 0 | 0 | 0 | 0 |

**Coverage check:** every I/O-boundary task (T1.2 adapter, T1.4 branch, T2.2 handler) has both an EDGE and a NEGATIVE case considered. The adapter's transport failures are already in `## Failure scenarios`.

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (search-with-original + rationale), EC-2 (cache key), EC-3 (per-result resilience). EC-4/EC-5 documented.
