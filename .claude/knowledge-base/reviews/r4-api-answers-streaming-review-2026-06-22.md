# Review: r4-api-answers-streaming

**Date:** 2026-06-22
**Verdict:** READY_TO_MERGE
**Post-absorption status:** READY_TO_USE — base review found 0 BLOCKER/HIGH; both MEDIUM findings (contract honesty) + the LOW Q1-rationale were FIXED in commit `4992cd8`. See § Resolution.
**Reviewers (spawned agents):** 5 (architecture, cross-validation, domain-api-design, tests, wiring)
**Total findings:** 5 (0 BLOCKER, 0 HIGH, 2 MEDIUM, 3 LOW)

## Resolution (absorbed in commit 4992cd8 — re-validated PASS)

Base verdict was READY_TO_MERGE (0 BLOCKER/HIGH). Per the FAANG / no-workaround mandate, the actionable findings were FIXED:

| Finding | Sev | Resolution |
|---|---|---|
| F-arch-4 / F-dom-1 | MEDIUM | Removed the unreachable `503` from the SSE route's OpenAPI def — for this route infra failures occur AFTER the 200 commit and surface as `event: error`, never an HTTP 5xx. The contract no longer over-promises a status that can't arrive. |
| F-dom-2 | MEDIUM | Enumerated the 6 `event: error` codes (`streaming_failed`, `llm_unavailable`, `embedder_unavailable`, `retrieval_infra_error`, `retrieval_failed`, `internal_error`) in the OpenAPI 200 description so codegen clients can branch on the reason. |
| F-dom-3 | LOW | Corrected the Q1 heartbeat rationale in the plan: the real risk is **time-to-first-delta** (queryImpl+buildMessages precede the first byte), not inter-delta cadence; logged as a production watch-item with a 1-line fix path. |
| F-arch-5 | LOW | Accepted as-is — the register-only OpenAPI request body is a hand-written `oz.object` across ALL routes in this codebase; fixing just this one would be inconsistent. Codebase-wide schema-reuse is a separate refactor. |
| F-arch-6 / F-tests-1 / F-tests-2 | LOW | Accepted — the pre-stream validation flow is intentionally identical to the proven `answers.ts` (plan invariant); extracting a shared validator now would touch the byte-identical non-streaming path for marginal gain (Rule-of-3 noted for a future 4th-occurrence trigger). The 422 branch is covered transitively via the shared `AnswerRequestSchema` (sync sibling tests it); the abort guard is timing-independent. |

**Re-validation after the fixes:** `run_validation.py` exit 0 (4 PASS / 1 WARN dogfood / 2 SKIP / 0 FAIL); unit/contract 570 passed; integration 83 passed (answers-stream 2/2); `pnpm -r typecheck` Done; lint 0 errors.

**Original findings below (pre-absorption snapshot).**

**Total findings:** 5

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 2 |
| LOW | 3 |
| INFO | 0 |

## MEDIUM findings (2)

### F-dom-1: The OpenAPI route def declares a 503 JSON response, but the streaming handler has NO code path that can ever return HTTP 503. All infra failures (LlmProviderError/EmbedderError/RetrieverError-infra) occur on the FIRST pull of the async generator, which happens INSIDE streamSSE — after status 200 + headers are committed (ADR D3 itself states the status is then frozen). Those failures are surfaced as `event: error` frames (codes llm_unavailable / embedder_unavailable / retrieval_infra_error), never as a 503. The declared 503 (and arguably 422/404 for cases that can only manifest post-open) over-promises an HTTP error channel that this route does not honor for infra faults. A client reading the spec will write a `catch (503)` branch that never fires; the real failure arrives in-band.


- **Found by:** review-r4-api-answers-streaming-domain-api-design
- **File:** `packages/api/src/server/handlers/answers-stream.ts` line 96
- **Plan reference:** ADR D3 — pre-stream validation as JSON; mid-stream failures as event:error
- **Domain anchor:** answers.ts:119-129 (mapDomainErrorToResponse genuinely returns HTTP 503) vs answers-stream.ts OpenAPI 503 declaration
- **Evidence:**

  ```ts
  // answers-stream.ts — OpenAPI def
  503: { description: 'LLM / embedder / retrieval infra unavailable',
         content: { 'application/json': { schema: oaErr } } },
  // ...but the only thing that runs before streamSSE is body/collection validation
  // (400/404/422). queryImpl + generateStream (the 503 sources) run on first pull
  // INSIDE streamSSE -> classifyStreamError -> event: error, status already 200.
  ```

- **Recommended action:** Either (a) remove the 503 from the SSE route def and document in the 200 description that infra failures arrive as `event: error` with codes llm_unavailable/embedder_unavailable/retrieval_infra_error (preferred — honest contract); OR (b) if a pre-flight 503 is genuinely desired, add an explicit pre-stream readiness probe. Note 400/404/422 ARE correct (they fire pre-stream); only the 503 is unreachable. Honest, accurate contract over a copy-pasted 4xx/5xx block from the non-streaming sibling.


### F-dom-2: ADR D2 commits "the SSE event vocabulary is part of the public contract (documented in OpenAPI description + CHANGELOG)". The 200 description documents the success event names (delta/citations/done) and that an `event: error` may occur, but it does NOT enumerate the error-code vocabulary the handler actually emits: streaming_failed, retrieval_infra_error, retrieval_failed, llm_unavailable, embedder_unavailable, internal_error. A consumer cannot programmatically branch on the error reason because the set of codes is undocumented. This is the inherent limitation of describing SSE in OpenAPI (oz.string() body cannot express the event grammar) — but the gap here is fixable in prose and is explicitly promised by D2.


- **Found by:** review-r4-api-answers-streaming-domain-api-design
- **File:** `packages/api/src/server/handlers/answers-stream.ts` line 49
- **Plan reference:** ADR D2 — SSE event vocabulary is part of the public contract (documented in OpenAPI description + CHANGELOG)
- **Domain anchor:** classifyStreamError (answers-stream.ts) emits 6 distinct error codes; OpenAPI describes none
- **Evidence:**

  ```ts
  function classifyStreamError(err: unknown): string {
    if (err instanceof PipelineError) return 'streaming_failed';
    if (err instanceof RetrieverError) return isInfraRetrieverError(err)
      ? 'retrieval_infra_error' : 'retrieval_failed';
    if (err instanceof LlmProviderError) return 'llm_unavailable';
    if (err instanceof EmbedderError) return 'embedder_unavailable';
    return 'internal_error';
  }
  // OpenAPI 200 description: "...sent as `event: error`..." — no code list.
  ```

- **Recommended action:** Extend the 200 description (and/or the CHANGELOG entry) to enumerate the `event: error` data shape `{ error: <code> }` and the closed set of codes. This satisfies the D2 contract promise and is the practical mitigation for OpenAPI's inability to type an SSE event stream.



## LOW findings (3)

### F-dom-3: Q1 defers heartbeat on the premise that "the LLM emits deltas continuously once generation starts, and queryImpl precedes generation by <1s". That reasoning holds for the inter-delta gaps but understates the PRE-FIRST-DELTA window: in answerStreamImpl, queryImpl (embed the question + pgvector ANN search) AND buildMessages run to completion before a single byte is written. Under a cold embedder, a slow OpenAI embeddings call, or a large top_k against a big corpus, that silent window before the first frame can plausibly exceed a default 60s proxy/ LB idle timeout — and because zero bytes have been written, the proxy may drop the connection before any delta arrives. The deferral is reasonable for v1 (no measured idle gap yet, YAGNI), but the justification should be corrected: the risk is the time-to-first-delta, not the inter-delta cadence.


- **Found by:** review-r4-api-answers-streaming-domain-api-design
- **File:** `packages/api/src/server/handlers/answers-stream.ts` line 144
- **Plan reference:** Q1 — heartbeat/keepalive deferred
- **Domain anchor:** answer-stream.ts:31 — queryImpl (pgvector retrieval + embedding) runs BEFORE the first delta is yielded
- **Evidence:**

  ```ts
  // answer-stream.ts
  const chunks = await queryImpl(deps, question, opts);     // embed + pgvector ANN
  const { messages, shortIdMap } = buildMessages(question, chunks);
  // ...only AFTER both complete does the first `yield {type:'delta'}` occur.
  ```

- **Recommended action:** Accept the deferral for v1 (no evidence of a real idle gap; KISS/YAGNI). But update Q1's rationale to reflect that the genuine risk is the time-to-first-delta window (retrieval + embedding) rather than inter-delta gaps, and add a one-line production watch-item: "revisit heartbeat if time-to-first-delta p95 approaches the deployment's proxy idle timeout". No code change required now.


### F-tests-1: The 422 validation branch (invalid_collection_id / invalid_request) of the stream handler has no direct test. The handler copies the answers.ts validation chain verbatim, but this is an independent code path with zero direct assertion.


- **Found by:** review-r4-api-answers-streaming-tests
- **File:** `packages/api/tests/contract/answers-stream.contract.test.ts` line 121
- **Plan reference:** Goal Sub-goal 3 + handler answers-stream.ts:151-162
- **Evidence:**

  grep '422|invalid_collection_id|invalid_request' answers-stream.contract.test.ts -> 0 matches
  Handler answers-stream.ts:151-162 has the 422 branch (empty collection_id -> Zod
  collection_id path -> invalid_collection_id; top_k out-of-range / strict-key -> invalid_request).
  Plan Coverage Matrix gap #4 only prescribed 400/404; the Goal sentence (line 69) also
  promises "422 invalid_request/collection_id" but the TDD block never turned it into a test.
  Parity mitigant: answers.contract.test.ts cases 4/6/7 cover the IDENTICAL schema (same
  AnswerRequestSchema instance), so the logic itself is proven — just not on the stream path.

- **Recommended action:** Add two cheap stream-handler tests: test_stream_empty_collection_id_returns_422_json and test_stream_top_k_out_of_range_returns_422_json. Non-blocking — verbatim-copied, schema-guarded logic; absorb post-merge.


### F-tests-2: test_stream_no_write_after_abort sets aborted=true BEFORE the pump starts, so it proves the guard short-circuits an already-aborted stream, but does NOT exercise the mid-stream-abort timing the EC-1 scenario describes (abort fires AFTER delta 1 is yielded, delta 2 must not write).


- **Found by:** review-r4-api-answers-streaming-tests
- **File:** `packages/api/tests/contract/answers-stream.contract.test.ts` line 184
- **Plan reference:** EC-1 (edge-case report) / Coverage Matrix gap
- **Evidence:**

  Test calls fake.setAborted(true) then pumpAnswerStream; the loop checks
  `if (stream.aborted) break` on the FIRST iteration. The guard logic (handler:125) is
  identical regardless of WHEN aborted flips, so behavior is equivalent — but the test's
  arrange is aborted-before-start, not aborted-mid-stream.

- **Recommended action:** Optionally strengthen: a fakeWriter whose writeSSE flips aborted=true after the first frame, then assert exactly 1 frame written (delta 1) and the loop stops before delta 2. Non-blocking — the guard is a simple boolean check covered by the existing test.



## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-answers-streaming-2026-06-22/architecture.md`
- `.claude/agents/review-r4-api-answers-streaming-2026-06-22/review-r4-api-answers-streaming-cross-validation.md`
- `.claude/agents/review-r4-api-answers-streaming-2026-06-22/review-r4-api-answers-streaming-domain-api-design.md`
- `.claude/agents/review-r4-api-answers-streaming-2026-06-22/review-r4-api-answers-streaming-tests.md`
- `.claude/agents/review-r4-api-answers-streaming-2026-06-22/wiring.md`
