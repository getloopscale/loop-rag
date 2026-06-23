# Review — M1 crag-corrective (`corrective` — relevance-gate + query-rewrite)

**Date:** 2026-06-23
**Slice:** M1 CRAG corrective retrieval
**Implementation:** commit `e9c7a08` → absorption `fe110cf`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, api-design, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | NEEDS_FIXES | 0 | 0 | 1 | 2 | 1 |
| tests | NEEDS_FIXES | 0 | 1 | 1 | 1 | 1 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 0 | 3 |
| api-design | READY_TO_MERGE | 0 | 0 | 0 | 2 | 3 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 0 | 1 |

0 BLOCKER. The wiring reviewer verified the make-or-break factory hop (`createAnswerPipeline` forwards `deps.rewriter` + `deps.grader` to the impls; one shared `llmProvider`). api-design confirmed NO data-isolation escape (the re-retrieve reuses the same `opts`, preserving `collection`/`filter`). Cross-validation confirmed all DoD claims TRUE + zero new runtime deps (no Tavily).

The convergent actionable finding (arch MEDIUM + tests HIGH): the re-retrieve `RetrieverError` was swallowed by the fail-soft catch, contradicting the plan's own Failure-scenario row 3.

## Resolution (absorbed 2026-06-23 — commit `fe110cf`)

| Finding | Sev | Action |
|---|---|---|
| arch + tests — re-retrieve `RetrieverError` fail-softed instead of propagating (plan row 3 says it must propagate; an infra outage is an error, not a best-effort miss; an ops-visible 503 became an invisible degraded answer) | HIGH | **FIXED** — `mustPropagate()` now re-throws abort **and** `RetrieverError`/`RerankerError`; fail-soft only on grader/rewriter failure. Added `test_corrective_reretrieve_retriever_error_propagates` |
| tests — stream half of the T2.2 swap (`answerStreamImpl` → `correctiveRetrieve`) had no behavioral test (only flag-threading to a stub pipeline) | MEDIUM | **FIXED** — `stream_corrective_rewrites_when_irrelevant` asserts the `citations` delta's `retrieved_chunks` reflect the re-retrieved set |
| api-design — re-retrieve `collection`/`filter` isolation correct-by-construction but untested (the recurring "correct-but-unguarded" risk) | LOW | **FIXED** — `test_corrective_reretrieve_preserves_collection_and_filter` asserts the 2nd retrieve runs with the SAME collection + filter (no cross-collection escape) |
| tests — abort test asserted only `.rejects.toBeDefined()` | LOW | **FIXED** — tightened to `.rejects.toBe(abortErr)` |
| arch — `answer-stream.ts` import order | LOW | **FIXED** — `_internal/` imports re-ordered |

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| arch LOW — extending `Grader` with `gradeRelevance` (vs a new port) | **ACCEPTED** — sound reuse (same actor, same LlmProvider, same parser; would always change together). Splitting = premature abstraction (YAGNI). Both reviewers agreed it's not a real SRP smell. |
| api-design LOW — `gradeRelevance` set-level vs blueprint D1's per-doc sketch | **ACCEPTED** — deliberate cost decision (1 LLM call vs N), documented in the port + plan ADR D1; semantically sound for a binary gate. |
| cross-val INFO — transform_query prompt reworded vs plan pseudo-text | **ACCEPTED** — plan flagged it "adapted from blueprint"; intent preserved, web-search framing correctly dropped (internal re-retrieve, not Tavily). |

## Post-absorption gate state (re-run 2026-06-23)

- `pnpm -r test` → **core 418 / api 598 (+3 todo) / sdk 52** all green
- `pnpm -r typecheck` → core + api + sdk **Done**
- `pnpm -r lint` → exit 0
- `pnpm --filter @usetheo/rag-sdk build` → dist emits
- `run_validation.py crag-corrective` → 0 fail (4 pass / 1 warn dogfood / 2 skip); `code_quality` PASS
- Zero new runtime deps (no Tavily — web fallback is the deferred M3); default off → existing callers byte-identical.

**Verdict:** READY_TO_MERGE — 0 BLOCKER; the 1 HIGH (re-retrieve error propagation) + 1 MEDIUM (stream integration test) + 3 LOWs all fixed; no data-isolation escape; reuses the M0 `Grader` keystone + new `QueryRewriter` port; bounded one rewrite+re-retrieve; fail-soft; composes with `self_check`. CRAG corrective is fully wired end-to-end.
