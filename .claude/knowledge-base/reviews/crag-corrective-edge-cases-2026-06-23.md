# Edge Case Review — crag-corrective (M1)

Date: 2026-06-23
Tasks analyzed: 6 (T1.1, T1.2, T2.1, T2.2, T3.1, T3.2)
Edge cases found: 4 (MUST FIX: 2, SHOULD TEST: 1, DOCUMENT: 1)

## MUST FIX

### EC-1: re-retrieve returning fewer/zero chunks makes the answer WORSE than no-corrective
- **Affected task:** T2.1
- **Family:** State
- **Scenario:** Grader says "not relevant" → rewrite → `queryImpl(rewritten)` returns `[]` (the rewrite drifted, or the corpus genuinely lacks the answer — the case M3's web fallback will handle). Plan Q1 says "keep the re-retrieved set". But an EMPTY re-retrieved set means the answer is now generated from NO chunks — strictly worse than the original retrieval that at least had something.
- **Impact:** `corrective=true` can degrade answer quality (empty context) vs `corrective=false` — a regression that defeats the feature's purpose ("SEM WORKAROUNDS").
- **Suggested fix:** in `correctiveRetrieve`, only adopt the re-retrieved set when it is non-empty: `const re = await queryImpl(deps, rewritten, opts); return re.length > 0 ? re : chunks;`. (Keeps the original when the rewrite finds nothing — the genuine "corpus miss" case is M3's web fallback.)

### EC-2: relevance grade LLM call is wasted when no rewriter is injected
- **Affected task:** T2.1
- **Family:** Resource
- **Scenario:** `opts.corrective === true && deps.grader !== undefined` but `deps.rewriter === undefined`. The plan's flow grades relevance (1 LLM call) THEN checks `deps.rewriter !== undefined` inside the `if` — so when there's no rewriter, the grade call ran but cannot be acted on. The grade is pure waste (cost + latency).
- **Impact:** wasted LLM call + latency on every corrective request in a grader-only deployment; corrective silently can't correct.
- **Suggested fix:** gate the WHOLE corrective block upfront on both deps: `if (opts.corrective !== true || deps.grader === undefined || deps.rewriter === undefined) return chunks;` — skip grading entirely when there is no rewriter to act on the verdict.

## SHOULD TEST

### EC-3: empty re-retrieve falls back to original (the EC-1 behavior)
- **Affected task:** T2.1
- **Suggested test:** `test_corrective_empty_reretrieve_keeps_original()` — grader "not relevant" + rewriter returns a query whose `queryImpl` yields `[]` → `correctiveRetrieve` returns the ORIGINAL non-empty chunks (not the empty re-retrieved set).

## DOCUMENT

### EC-4: abort during the re-retrieve (2nd `queryImpl`) is not honored
- **Affected task:** T2.1
- **Accepted risk:** `queryImpl` → `retriever.retrieve` does not thread an `AbortSignal` (pre-existing; `QueryOptions` has no signal field). So an abort that lands precisely during the re-retrieve DB call is not cancelled — it completes, then the result is returned. The abort DURING the grader/rewriter LLM calls IS honored (they receive `opts.signal` and re-throw). Threading abort into the retriever is a pre-existing gap (not introduced by M1) and out of scope; documented so the abort-propagation claim is precise (it covers the LLM hops, not the DB re-retrieve).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T2.1 | 4 | 2 (EC-1, EC-2) | 1 (EC-3) | 1 (EC-4) |

**Verdict:** PLAN NEEDS ADJUSTMENT (2 MUST FIX — absorbed into v1.1 below)
