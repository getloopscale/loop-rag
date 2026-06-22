# Review: r4-api-reranking

**Date:** 2026-06-22
**Verdict:** READY_TO_MERGE
**Post-absorption status:** READY_TO_USE — 0 BLOCKER; the 1 HIGH (contract honesty) + the 2 MEDIUM stream/doc findings were FIXED in commit `a09db87`. See § Resolution.
**Reviewers (spawned agents):** 5 (architecture, cross-validation, domain-api-design, tests, wiring)
**Total findings:** 8 (0 BLOCKER, 1 HIGH, 2 MEDIUM, 3 LOW, 2 INFO)

## Resolution (absorbed in commit a09db87 — re-validated PASS)

The base verdict was READY_TO_MERGE (0 BLOCKER, 1 HIGH). Per the FAANG / no-workaround / honesty mandate, the actionable findings were FIXED:

| Finding | Sev | Resolution |
|---|---|---|
| F-dom-1 | HIGH | **Contract honesty.** The OpenAPI 200 descriptions claimed results are "sorted by `rerank_score` from a cross-encoder" unconditionally — FALSE on the stub-default deployment (identity passthrough). FIXED on all 3 surfaces: the description now states the deployment-default reranker is a passthrough stub (identity order, `rerank_score = score`) and a real cross-encoder reorders only with `LOOPKNOWLEDGE_RERANKER=local`. The API no longer lies. The stub-as-default is a deliberate CI-cheap choice with opt-in real model (ADR D2) — now honestly described. A louder runtime signal (provider field/header/startup WARN) is a tracked enhancement, not required for contract correctness once the prose is honest. |
| F-dom-3 | MEDIUM | Stream 200 description gained the rerank ordering note + `rerank_infra_error` in the `event: error` code list; added `test_answers_stream_reranker_error_emits_rerank_infra_error_event` (the stream RerankerError→event:error branch is now covered). |
| F-dom-2 | MEDIUM | `rerank_score` under-described because all 200 responses use `object().passthrough()` schemas — a codebase-wide limitation (same as the hybrid score-semantics finding rc.32). Mitigated in prose (the 200 description documents `rerank_score` + ordering). A typed result schema is a separate cross-cutting refactor. |
| F-arch-2 / F-arch-6 / F-dom-4 / F-xval-1 / F-tests LOW/INFO | LOW/INFO | Accepted: optional reranker guard is an intentional test-construction seam (always injected in prod); dual zod+oz schema duplication + `rerank_top_n` doc-bound looseness are pre-existing house style (codebase-wide, not introduced here); plan doc-alignment-in-commit is process hygiene (no contract change); TDD squash is the halt-loop default. |

**Re-validation after the fixes:** `run_validation.py` exit 0 (4 PASS / 1 WARN dogfood / 2 SKIP / 0 FAIL); unit/contract 584 passed; integration 86 passed (reranking 3/3); `pnpm -r typecheck` Done; lint 0 errors.

**Original findings below (pre-absorption snapshot).**

**Total findings:** 8

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 1 |
| MEDIUM | 2 |
| LOW | 3 |
| INFO | 2 |

## HIGH findings (1)

### F-dom-1: Stub reranker is the PRODUCTION default and is a silent identity passthrough that LOOKS like reranking but does nothing. With the default deployment a client sending rerank=true gets a 200 with rerank_score populated (= score), results in unchanged order, and rerank_top_n honored — every observable signal says "reranking ran" while no cross-encoder ever scored anything. There is no runtime signal (header, response field, log warn, or capability flag) telling a caller that the active reranker is a no-op stub. A caller paying the rerank=true latency/contract cost cannot distinguish "reranked, order happened to be stable" from "stub did nothing". This is the highest-risk domain issue: it ships a quality lever that is inert by default and indistinguishable from the real thing.

- **Found by:** review-r4-api-reranking-domain-api-design
- **File:** `packages/api/src/server/providers/reranker-selection.ts` line 31
- **Plan reference:** ADR D2 — selectReranker provider; stub default, local opt-in via env
- **Domain anchor:** RAG-quality / api-honesty — rerank=true must mean reranking actually happened; CLAUDE.md § 3 Honestidade Extrema + § 8 fail-clear
- **Evidence:**

  ```ts
  // reranker-selection.ts — stub is the default branch
  return env['LOOPKNOWLEDGE_RERANKER'] === 'local'
    ? createLocalReranker({})
    : createStubReranker();   // <-- production default
  ```
  ```ts
  // core stub-reranker.ts — identity + sets rerank_score = score
  rerank(_query, chunks, opts) {
    const result = chunks.map((c) => ({ ...c, rerank_score: c.score })); // identity
    const topN = opts?.top_n ?? result.length;
    return Promise.resolve(result.slice(0, topN));
  }
  ```
  The OpenAPI 200 prose on /v1/answers and /v1/retrievals promises the cross-encoder
  reorder ("array order is authoritative (sorted by rerank_score from a cross-encoder)")
  — but the default reranker is the stub, so that promise is false on a default deploy.

- **Recommended action:** Make the no-op honest and discoverable. Minimum: emit a startup/log WARN when the stub reranker is active AND any rerank=true request is served (e.g. "rerank=true requested but LOOPKNOWLEDGE_RERANKER is unset — using stub identity passthrough; results are NOT cross-encoder reranked"). Better: surface reranker.provider in the response envelope (or a response header like X-Reranker-Provider: stub) so a client can tell a real rerank from a stub no-op. Best (separate slice, flag here): consider whether rerank=true against a stub-only deployment should 501/400 ("reranking not configured") rather than silently returning identity — fail-clear over silent no-op (Rule 8). At minimum the OpenAPI prose should be qualified to "when a cross-encoder reranker is configured" rather than unconditionally promising reordering. Flag for human decision on the loudest acceptable signal before v1.0.


## MEDIUM findings (2)

### F-dom-2: rerank_score is the field that carries the entire value of the feature, yet it is invisible in the OpenAPI schema. All three 200 responses use passthrough schemas (results: oz.array(oz.object({}).passthrough()) and oz.object({}).passthrough() for answers), so neither score nor rerank_score is declared. A client reading the spec cannot discover that rerank_score exists, is a number, or is present-only-when-reranked. The prose NOTE in the 200 description partially compensates but is not machine-readable and a typed client / codegen sees nothing. This is the same under-description limitation already flagged for the hybrid score field — the new rerank_score inherits it and adds a conditional-presence wrinkle (optional, only when rerank=true) that prose cannot encode.

- **Found by:** review-r4-api-reranking-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 144
- **Plan reference:** ADR D1 — expose rerank on all three endpoints (honest contract); EC-3
- **Domain anchor:** api-design — response field discoverability; mirrors the prior hybrid score-semantics under-description finding
- **Evidence:**

  ```ts
  // retrievals route def — results items are an empty passthrough object
  responses: { 200: { ..., schema: oz.object({ trace_id: oz.string(),
    results: oz.array(oz.object({}).passthrough()) }) } }
  // answers route def — whole body is an empty passthrough object
  200: { ..., schema: oz.object({}).passthrough() }
  ```
  rerank_score is real (contract/chunk/scored-chunk.ts: rerank_score: z.number().optional())
  but never surfaces in the published spec.

- **Recommended action:** Declare the result-item shape (at least id, text, score, rerank_score?) in the OpenAPI schema rather than an empty passthrough, with a description on rerank_score noting it is present only when rerank=true and is the cross-encoder relevance score the array is sorted by. If a full schema is out of scope this slice, at minimum carry a follow-up backlog item and keep the prose note (which is present) — but a typed score-bearing endpoint should not leave its primary new field undiscoverable.

### F-dom-3: Two gaps in the /v1/answers/stream OpenAPI contract relative to its sibling endpoints. (1) The stream 200 description enumerates a CLOSED set of event:error <code> values ("one of: streaming_failed, llm_unavailable, embedder_unavailable, retrieval_infra_error, retrieval_failed, internal_error") but classifyStreamError now also emits 'rerank_infra_error' — which is missing from that list. A client that switches on the documented codes will fall through to a default on a rerank failure. (2) Unlike /v1/answers and /v1/retrievals, the stream 200 description was NOT updated with the rerank ordering/score-field semantics (EC-3) — the same NOTE about "array order is authoritative; score stays the retrieval score" is absent here, so the surface is inconsistent.

- **Found by:** review-r4-api-reranking-domain-api-design
- **File:** `packages/api/src/server/handlers/answers-stream.ts` line 84
- **Plan reference:** ADR D4 — RerankerError -> typed response; EC-3 ordering note
- **Domain anchor:** api-design — error-code contract completeness + cross-surface consistency
- **Evidence:**

  ```ts
  // classifyStreamError — emits rerank_infra_error
  if (err instanceof RerankerError) return 'rerank_infra_error';
  ```
  ```ts
  // stream 200 description — closed code list omits rerank_infra_error,
  // and has no rerank ordering/score note (answers + retrievals both got one)
  "... is one of: streaming_failed (...), llm_unavailable, embedder_unavailable,
   retrieval_infra_error, retrieval_failed, internal_error."
  ```

- **Recommended action:** Add 'rerank_infra_error' to the enumerated event:error code list in the stream 200 description, and add the same EC-3 rerank-semantics sentence used on /v1/answers and /v1/retrievals so the three surfaces document the feature identically.


## LOW findings (3)

### F-xval-1: Plan not frozen since /implement start — T1.2 test names + Coverage Matrix rows were edited in the implementing commit itself; plan-confidence (SHIPPABLE 90.4) scored the pre-edit plan and was not re-run.


- **Found by:** review-r4-api-reranking-cross-validation
- **File:** `.claude/knowledge-base/plans/r4-api-reranking-plan.md`
- **Plan reference:** T1.2 TDD section + Coverage Matrix rows 3-4 (edited in implementing commit a194744)
- **Evidence:**

  `git show a194744 -- ...plan.md` shows T1.2 RED names rewritten from
  test_answers_rerank_reorders_results -> test_answers_rerank_threads_to_pipeline (and 3 more)
  plus Coverage Matrix gaps #3/#4 wording changed to "threads ... not_threaded".
  plan-confidence artifact (audits/r4-api-reranking-plan-confidence-2026-06-22.json, plan_version 1.0)
  was committed at c2faad5 BEFORE a194744 and references the pre-edit contract.
  cycle-review.md / agent contract Step G require the plan to be frozen since /implement start.

- **Recommended action:** Process hygiene only — for future slices, finalize plan text before /implement and re-run /plan-confidence after any in-flight plan edit so the scored artifact reflects the merged plan. No code change required; the contract is honestly satisfied.


### F-dom-4: The runtime zod validation enforces rerank_top_n = int min 1 max 50 (and rerank is a boolean default false), but the OpenAPI request schemas across all three route defs declare only rerank: oz.boolean().optional() and rerank_top_n: oz.number().optional() — no integer constraint, no min/max, no default annotation. The published contract therefore advertises rerank_top_n as "any number" while the server rejects 0, 51, or 3.5 with a 422. This is a doc/validation drift (a known pre-existing pattern in this codebase — top_k has the same shape — so it is consistent with the house style, hence LOW, but the new field repeats the gap).

- **Found by:** review-r4-api-reranking-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 142
- **Plan reference:** T1.2/T1.3 — rerank_top_n bounds (int min 1 max 50)
- **Domain anchor:** api-design — published request schema should match runtime validation
- **Evidence:**

  ```ts
  // route def (request schema) — unconstrained
  rerank_top_n: oz.number().optional()
  // actual validation schema — constrained
  rerank_top_n: z.number().int().min(1).max(50).optional()
  ```

- **Recommended action:** Optionally align the OpenAPI request field with the validation (oz.number().int().min(1).max(50)). If left as-is for consistency with the existing top_k pattern, that is an acceptable house-style choice — note it explicitly so reviewers know the drift is intentional.

### F-tests-1: TDD RED-before-GREEN commit order is unverifiable — all test + implementation files landed in a single squashed commit a194744 (no prior commit touching the new test files). The halt-loop commonly squashes; this is not evidence of TDD violation, but the audit trail cannot positively confirm tests were written first.


- **Found by:** review-r4-api-reranking-tests
- **File:** `packages/api/tests/contract/answers-rerank.contract.test.ts`
- **Plan reference:** cycle-implement.md TDD discipline (RED before GREEN)
- **Evidence:**

  git log --format='%h %ad' -- packages/api/tests/contract/answers-rerank.contract.test.ts
    -> a194744 2026-06-22 (single commit; same SHA as reranker-selection.ts impl)
  All 4 new test files + their impl files first appear in a194744 together.

- **Recommended action:** Advisory only — no action required for merge. For future slices, consider committing the RED test as a separate commit before the GREEN implementation to make TDD order auditable.



## INFO findings (2)

### F-dom-5: The retrievals handler guards `if (req.rerank && deps.reranker !== undefined)`, and RetrievalsRoutesDeps.reranker is typed optional (reranker?: Reranker). The plan's ADR D2 states the reranker is ALWAYS injected (stub default) so it is never undefined in production. The guard is therefore defense-in-depth that, by design, silently no-ops rerank=true if a future refactor ever forgets to inject the reranker — returning un-reranked results with a 200. This is the documented "never-configured edge" and is acceptable, but it is the second silent-no-op path (alongside F-dom-1's stub default). No action required; raised so the reviewer is aware that rerank=true has TWO ways to silently do nothing (stub default, and absent dep) and neither is observable to a client.

- **Found by:** review-r4-api-reranking-domain-api-design
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 219
- **Plan reference:** ADR D2 consequences — "deps.reranker never undefined in production"; Drawbacks row 4
- **Domain anchor:** api-design — guarded optional dep vs invariant
- **Evidence:**

  ```ts
  if (req.rerank && deps.reranker !== undefined) {
    scored = await deps.reranker.rerank(req.query, scored, { ... });
  }
  // else: rerank=true silently returns un-reranked results, status 200
  ```

- **Recommended action:** No change required for this slice. Tie-in with F-dom-1: whatever observability signal is chosen for the stub-no-op case should also cover the absent-dep case so rerank=true is never a fully silent no-op.

### F-tests-2: The answers-stream RerankerError → event:error path (ADR D4: stream surfaces rerank_infra_error via classifyStreamError) is NOT exercised by a dedicated contract test. Only the sync /v1/answers RerankerError→503 path is tested (test_answers_reranker_error_maps_503). The integration stream test (test_answers_stream_rerank_reorders_citations_chunks) proves the happy stream rerank path but not the stream error envelope.


- **Found by:** review-r4-api-reranking-tests
- **File:** `packages/api/tests/contract/answers-rerank.contract.test.ts` line 95
- **Plan reference:** T1.2 TDD — RerankerError stream path
- **Evidence:**

  grep 'event.*error\|rerank_infra_error' packages/api/tests/contract/answers-rerank.contract.test.ts
    -> only sync 503 asserted; no stream error frame assertion
  Plan Failure scenarios table row: "stream → event: error rerank_infra_error" — asserted nowhere.

- **Recommended action:** Optional hardening — add a contract test that injects a stream pipeline whose answerStream throws RerankerError and asserts an `event: error` frame with `rerank_infra_error`. Low priority: the stream error classification is shared infra (classifyStreamError) already covered by the answers-streaming slice; this is the rerank-specific branch only.



## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-reranking-2026-06-22/architecture.md`
- `.claude/agents/review-r4-api-reranking-2026-06-22/review-r4-api-reranking-cross-validation.md`
- `.claude/agents/review-r4-api-reranking-2026-06-22/review-r4-api-reranking-domain-api-design.md`
- `.claude/agents/review-r4-api-reranking-2026-06-22/review-r4-api-reranking-tests.md`
- `.claude/agents/review-r4-api-reranking-2026-06-22/review-r4-api-reranking-wiring.md`
