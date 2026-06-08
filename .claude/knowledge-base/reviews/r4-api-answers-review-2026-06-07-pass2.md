# Review: r4-api-answers-2026-06-07-pass2

**Date:** 2026-06-08
**Verdict:** READY_TO_MERGE
**Reviewers (spawned agents):** 7 (review-r4-api-answers-architecture, review-r4-api-answers-cross-validation, review-r4-api-answers-domain-api-design, review-r4-api-answers-domain-data-pipeline, review-r4-api-answers-domain-database, review-r4-api-answers-tests, review-r4-api-answers-wiring)
**Total findings:** 24

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 0 |
| MEDIUM | 0 |
| LOW | 8 |
| INFO | 16 |

## LOW findings (8)

### F-arch-4-UNCHANGED: UNCHANGED per pass-1 ISP-vs-test-ergonomics tradeoff acceptance. Handler
still declares `pipeline: Pipeline` (full surface: ingest + query +
answer) at line 52, while only invoking `.answer` at line 97. The
tradeoff documented in pass-1 (option (a) — composition root constructs
ONE pipeline shared across handlers; future-proofs a hypothetical
`POST /v1/queries` slice) holds. Severity stays LOW; not a regression.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/handlers/answers.ts` line 50
- **Plan reference:** pass-1 F-arch-4 (LOW) — handler depends on full Pipeline interface
- **Evidence:**

  packages/api/src/server/handlers/answers.ts:50-53
  export interface AnswersRoutesDeps {
    readonly collectionsRepo: CollectionsRepository;
    readonly pipeline: Pipeline;
  }
  packages/api/src/server/handlers/answers.ts:97 — only consumer
  const answer = await pipeline.answer(req.question, {...});

- **Recommended action:** None for this pass. Re-evaluate when a SECOND consumer slice (e.g.,
streaming `POST /v1/answers/stream` per R3.3, or query-only) lands; at
that point an `AnswerCapable` role interface becomes warranted.


### F-arch-5-UNCHANGED: UNCHANGED. `createApp` continues to import 4 lib factories
(createRecursiveCharacterChunker, createTiktokenTokenizer, createTxtLoader,
createAnswerPipeline) and wire 6 deps inline at lines 183-198. Pass-2
did not extract `buildAnswerPipeline` to `_internal/pipeline-factory.ts`
because the Rule-of-3 threshold is still not met (only ONE pipeline
instance constructed). Severity stays LOW per pass-1 YAGNI rationale.
Tracked for the slice that introduces a second pipeline (rerank-only or
streaming).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/app.ts` line 183
- **Plan reference:** pass-1 F-arch-5 (LOW) — createApp accumulating wiring
- **Evidence:**

  packages/api/src/server/app.ts:18-26 — same 4 lib factory imports
  packages/api/src/server/app.ts:183-198 — same 6-dep inline wiring
  Hoisted `embedder` const (F-arch-3 fix) is the only structural change
  in the createApp body since pass-1 — it REDUCES the wiring footprint,
  not increases it.

- **Recommended action:** None for this pass. Backlog: when the NEXT pipeline instance is
constructed in createApp, extract `buildAnswerPipeline(options,
retriever): Pipeline | undefined` to `_internal/pipeline-factory.ts`
(mirrors the `_internal/{embedder,llm-provider}-selection.ts`
placement) and refactor both call sites in the same commit.


### F-xval-1-UNCHANGED: UNCHANGED per pass-1 acknowledgment. T5.1 integration test still at
159 raw LoC (vs ≤100 plan cap), driven by (a) JSDoc preamble
documenting EC-1 absorption rationale (~28 lines) and (b) two tests
(Goal gate + EC-7 concurrency) explicitly requested by plan T5.1.
Non-comment LoC is 98 per CHANGELOG entry — within budget. Fix-
iteration did NOT modify this file (verified via `git show 1324fe7
--stat`). Pass-1 acknowledged as honest divergence; non-blocking.
Status carried forward unchanged into pass-2.


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts`
- **Plan reference:** T5.1 Acceptance Criteria — "Test file ≤ 100 LoC"
- **Evidence:**

  $ wc -l packages/api/tests/integration/answers-pg.integration.test.ts
  159 packages/api/tests/integration/answers-pg.integration.test.ts
  $ git show 1324fe7 --stat | grep answers-pg.integration.test.ts
  (no output — file untouched in fix-iteration)
  CHANGELOG already records "98 non-comment LoC within plan ≤100 cap".

- **Recommended action:** None for pass-2. Pass-1 recommendation stands: optionally bump plan
cap to ≤ 160 in a v1.3 plan revision, OR extract preamble to a
sidecar .md. Neither is required for merge.


### F-dom-dp-4-pass2: Pre-existing dogfood-run concurrency assertion gap remains; not in scope
of this fix-iteration's HIGH-cluster closure. Tracked separately for
future slice.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/dogfood/scenarios/`
- **Plan reference:** Pass-1 F-dom-dp-4 LOW — EC-7 concurrency assertion gap
- **Evidence:**

  No fix-iteration changes touched dogfood scenarios. Carry-over from
  pass-1 with original recommendation intact.

- **Recommended action:** Defer to dedicated EC-7 slice (carry-over).

### F-tests-2-UNCHANGED: UNCHANGED. MARKER_RE still permits underscore in the character class.
Per pass-1 verdict this is non-blocking — cuid2's alphabet is strictly
[a-z0-9], so the regex is over-permissive but never matches incorrectly
against current lib output. Fix-iteration scope was HIGH cluster + 5
MEDIUMs; this LOW was explicitly out-of-scope.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 59
- **Plan reference:** pass-1 F-tests-2 (LOW) — MARKER_RE allows underscore but cuid2 emits [a-z0-9]
- **Evidence:**

  grep -n "MARKER_RE" packages/api/tests/integration/answers-pg.integration.test.ts
  Line ~59: const MARKER_RE = /\[([a-z0-9_]{7,8})\]/  (pattern unchanged
  in the fix-iteration diff).

- **Recommended action:** None for pass-2. Tracked as cleanup for the NEXT slice that touches
this integration test file (e.g., R3.3 streaming-answers SSE).


### F-tests-3-UNCHANGED: UNCHANGED. The Promise.all(3) concurrency test still asserts only
per-response shape (status===200 + status==='completed' + citations
length>=1) without cross-response determinism check (top-1 chunk_id
consistency across the 3 results). Per pass-1 rationale, pgvector +
HNSW is non-deterministic across concurrent searches so a strict
consistency assertion would be flaky. The pass-1 recommendation was
either tighten the assertion OR add a comment acknowledging the limit;
neither was applied in the fix-iteration (scope was HIGH cluster).


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 126-158
- **Plan reference:** pass-1 F-tests-3 (LOW) — EC-7 concurrency test doesn't assert cross-response determinism
- **Evidence:**

  Fix-iteration diff did not modify packages/api/tests/integration/answers-pg.integration.test.ts.
  Test body at line 126-158 still loops asserting only shape parity.

- **Recommended action:** None for pass-2. Backlog: add a 1-line comment at line 151 explaining
the deliberate shape-only assertion (HNSW non-determinism rationale)
OR upgrade to deterministic top-1 assertion when HNSW search is
replaced by exact-vector search in dev-mode.


### F-tests-4-UNCHANGED: UNCHANGED. Test 4 still asserts only `expect(picked).toBeDefined()` +
`expect(typeof picked.generate).toBe('function')` — both satisfied by
createStubLlmProvider too. A regression that always returns stub would
pass. Per pass-1 verdict this is LOW because the env-precedence is
also pinned by tests 1-3 (explicit-wins, env-absent->stub, empty
env->stub), and the integration test exercises the real chain when
OPENAI_API_KEY is exported in CI.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/src/server/_internal/llm-provider-selection.test.ts` line 35-43
- **Plan reference:** pass-1 F-tests-4 (LOW) — selectLlmProvider test 4 doesn't prove OpenAI branch
- **Evidence:**

  Fix-iteration diff did not modify packages/api/src/server/_internal/llm-provider-selection.test.ts.
  Test 4 body unchanged.

- **Recommended action:** None for pass-2. Backlog: strengthen via `expect(picked).not.toBe(stub)`
after constructing a reference stub OR vi.mock the createOpenAILlmProvider
factory to assert it was invoked.


### F-tests-5-UNCHANGED: UNCHANGED. makeStubPipeline still hardcodes
`citations[0].chunk_id === retrieved_chunks[0].id` identical string;
test 11 still asserts the equality. The assertion holds by stub
construction, not by lib behavior. Per pass-1 verdict this is LOW
because T5.1 integration test owns the real-chain proof (lib's
extractCitations against real pgvector + real buildMessages with the
MARKER_RE pin). Fix-iteration did not modify makeStubPipeline or test 11.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line 36-70
- **Plan reference:** pass-1 F-tests-5 (LOW) — test 11 trivially-true due to stub fixture
- **Evidence:**

  packages/api/tests/contract/answers.contract.test.ts:36-70 (makeStubPipeline)
  unchanged in diff. Test 11 at line ~253 still asserts the trivial equality.
  T5.1 integration test (answers-pg.integration.test.ts:110-113) provides
  the non-trivial real-lib proof via EC-1 captured-messages assertion.

- **Recommended action:** None for pass-2. Backlog: either rename test 11 to "passes through
Answer shape from lib unchanged" (reflects reality) OR move the
chunk_id mapping proof exclusively to T5.1 (where the lib's
extractCitations runs against real pgvector + buildMessages).



## INFO findings (16)

### F-arch-1-RESOLVED: RESOLVED. New shared helper `packages/api/src/server/_internal/handler-errors.ts`
exists (48 LoC) and exports `jsonErr` as the SINGLE source of truth. Both
`handlers/answers.ts:37` and `handlers/retrievals.ts:47` import from it.
No local `jsonErr` definition remains in either handler (grep verified —
only definition is at `_internal/handler-errors.ts:19`).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/_internal/handler-errors.ts` line 19
- **Plan reference:** pass-1 F-arch-1 (MEDIUM) — jsonErr DRY violation
- **Evidence:**

  $ grep -nE "^(function|const|export function) (jsonErr|isInfraRetrieverError)\\b" \
      packages/api/src/server/handlers/*.ts packages/api/src/server/_internal/handler-errors.ts
  packages/api/src/server/_internal/handler-errors.ts:19:export function jsonErr(
  packages/api/src/server/_internal/handler-errors.ts:42:export function isInfraRetrieverError(...)
  $ grep -nE "import.*handler-errors" packages/api/src/server/handlers/*.ts
  packages/api/src/server/handlers/retrievals.ts:47:import { isInfraRetrieverError, jsonErr } ...
  packages/api/src/server/handlers/answers.ts:37:import { isInfraRetrieverError, jsonErr } ...

- **Recommended action:** None. Resolution mirrors the `_internal/embedder-selection.ts` +
`_internal/llm-provider-selection.ts` placement pattern (DIP-friendly
private to the `server/` layer). Helper file has docblock citing pass-1
F-arch-1 + F-arch-2 absorption rationale — code-visible audit trail per
Inquebrável Rule 3.


### F-arch-2-RESOLVED: RESOLVED. `isInfraRetrieverError` co-located with `jsonErr` in the shared
`_internal/handler-errors.ts` (line 42, 7 LoC body). Body preserves the
message-substring classifier (`dimensions do not match` +
`ScoredChunkSchema validation`) byte-for-byte from rc.13. Docblock
explicitly names the two infra message variants from
`@usetheo/rag/retrievers` for future-reader navigability. Both handlers
now consume the SAME classifier — no drift risk between answers.ts and
retrievals.ts as new infra variants are added.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/_internal/handler-errors.ts` line 42
- **Plan reference:** pass-1 F-arch-2 (MEDIUM) — isInfraRetrieverError DRY violation
- **Evidence:**

  packages/api/src/server/_internal/handler-errors.ts:42-48
  export function isInfraRetrieverError(err: RetrieverError): boolean {
    const m = err.message;
    return (
      m.includes('dimensions do not match') ||
      m.includes('ScoredChunkSchema validation')
    );
  }
  Single definition; both handlers import (verified above).

- **Recommended action:** None. Pass-1 F-api-4 recommendation (extract to `@usetheo/rag/retrievers`
so the lib owns RetrieverError classification per DIP) remains valid as
a FUTURE consideration but is out-of-scope for pass-1 fix-iteration —
api-side _internal placement is acceptable per the rc.13 selectEmbedder
precedent.


### F-arch-3-RESOLVED: RESOLVED. `selectEmbedder` now invoked EXACTLY ONCE at line 159, hoisted
as `const embedder = selectEmbedder(...)` above the composition block.
Reused at line 168 (retriever construction) and line 192 (answer
pipeline construction). Single env-derived instance per `createApp` call
preserves the LOCKED ingest+query embedder-identity invariant documented
at `_internal/embedder-selection.ts:8-10`.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/app.ts` line 159
- **Plan reference:** pass-1 F-arch-3 (LOW) — selectEmbedder invoked twice
- **Evidence:**

  $ grep -c "selectEmbedder(" packages/api/src/server/app.ts
  1
  $ grep -n "const embedder = selectEmbedder" packages/api/src/server/app.ts
  159:  const embedder = selectEmbedder(
  $ grep -nE "embedder," packages/api/src/server/app.ts | head -5
  168:          embedder,
  192:          embedder,
  Inline docblock at app.ts:150-158 cites pass-1 F-arch-3 + F-dom-dp-3 by
  ID and explains the unique-idx (chunk_id, provider, model) risk had the
  duplicate persisted.

- **Recommended action:** None.


### F-arch-16-NEW: NEW REVIEW (lib-side fix). Allowlist extension at `answer.ts:76-82`
adds `EmbedderError` + `RetrieverError` to the unwrapped-re-throw set
alongside the pre-existing `PipelineError` + `LlmProviderError`. The
4-name allowlist is symmetric with the lib's domain error taxonomy
(LoaderError, ChunkerError, EmbedderError, RetrieverError,
LlmProviderError, PipelineError per CLAUDE.md § 4 attention list).
DIP preserved — lib does NOT import any api-side type to make this
decision; the classification stays at lib boundary. Docblock at
lines 68-75 cites pass-1 F-dom-dp-1/2 by ID and explains the wrong
status-code consequence had the allowlist not been extended.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/rag/src/pipeline/answer.ts` line 76
- **Plan reference:** pass-1 F-dom-dp-1 + F-dom-dp-2 HIGH cluster absorption (out-of-scope-for-arch but reviewed for new arch issues)
- **Evidence:**

  packages/rag/src/pipeline/answer.ts:76-82
  if (
    e instanceof Error &&
    (e.name === 'PipelineError' ||
      e.name === 'LlmProviderError' ||
      e.name === 'EmbedderError' ||
      e.name === 'RetrieverError')
  ) {
    throw e;
  }
  Uses `e.name` string check (not `instanceof`) — consistent with the
  pre-existing two-name allowlist; avoids cross-package instanceof
  pitfalls when `@usetheo/rag/embedders` + `@usetheo/rag/retrievers`
  are imported via different module resolution paths.

- **Recommended action:** None. Architecturally clean. Note for future readers: the absent
`LoaderError` + `ChunkerError` are correct omissions — `answerImpl`
delegates only to `queryImpl` (query path) + `llmProvider.generate`,
neither of which exercises loader/chunker; those errors only surface
from `ingestImpl` which has its own separate catch.


### F-arch-17-NEW: NEW REVIEW. `handler-errors.ts` (48 LoC, 30 non-comment) is the
cleanest shared-helper extraction in the slice. SRP respected (single
reason to change: HTTP error envelope shape + RetrieverError
classification). DIP respected (depends only on Hono `Context` +
`ContentfulStatusCode` + lib `RetrieverError` type — no upward imports
to handlers). Public surface minimal (2 exports). Docblock cites the
Rule of 3 trigger + future RAG handlers (streaming, agent routes) by
name — anticipates the next consumer without speculatively adding API.
File size aligns with sibling `_internal/embedder-selection.ts` (35 LoC)
and `_internal/llm-provider-selection.ts` (38 LoC) — consistent
`_internal/` convention.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/_internal/handler-errors.ts` line 1
- **Plan reference:** NEW fix-iteration file audit
- **Evidence:**

  $ wc -l packages/api/src/server/_internal/*.ts
    48 packages/api/src/server/_internal/handler-errors.ts
    35 packages/api/src/server/_internal/embedder-selection.ts
    38 packages/api/src/server/_internal/llm-provider-selection.ts
  Imports (no upward couplings):
    import type { RetrieverError } from '@usetheo/rag/retrievers';
    import type { Context } from 'hono';
    import type { ContentfulStatusCode } from 'hono/utils/http-status';

- **Recommended action:** None. This is the architectural good-example of the fix-iteration.


### F-arch-18-NEW: NEW REVIEW. rc.13 retrievals.ts retrofitted in the same fix-iteration
commit to import `jsonErr` + `isInfraRetrieverError` from the new
shared helper. Local definitions REMOVED (verified — only one defn
each, both in `_internal/handler-errors.ts`). Handler still owns its
domain-specific helpers (`findUnsupportedOperator`, `ALLOWED_OPERATORS`
Set) which are correctly NOT moved to the shared helper (they belong
to the retrievals-specific 7-op MVP allow-list per ADR D3 of the
rc.13 plan). SRP boundary preserved.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/handlers/retrievals.ts` line 47
- **Plan reference:** NEW retrofit audit — retrievals.ts modified to consume shared helpers
- **Evidence:**

  packages/api/src/server/handlers/retrievals.ts:47
  import { isInfraRetrieverError, jsonErr } from '../_internal/handler-errors.js';
  Retrievals-specific helpers retained locally (correct — domain-bound):
    - findUnsupportedOperator (line 101)
    - ALLOWED_OPERATORS (line 58)
  Per the fix-iteration diff stat: handlers/retrievals.ts -32 LoC
  (removed the two duplicated definitions + the now-unused
  ContentfulStatusCode import).

- **Recommended action:** None.


### F-xval-2-UNCHANGED: UNCHANGED — and intentionally so per cycle-review.md § Anti-patterns
"Editing the plan during implementation". The plan is the FROZEN
contract; the off-by-one transcription error in line 626 ("14" vs
line 622's authoritative "15/15") is documentation drift, NOT
implementation defect. Coverage Matrix itself (15 items, line 622)
is the authoritative count; the line-626 typo stays for a future
plan v1.3 revision. Fix-iteration commit `1324fe7` correctly did
NOT touch the plan file.


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `.claude/knowledge-base/plans/r4-api-answers-plan.md`
- **Plan reference:** Global DoD line 626 — "All 14 Coverage Matrix items closed"
- **Evidence:**

  $ grep -n "Coverage" .claude/knowledge-base/plans/r4-api-answers-plan.md
  600:## Coverage Matrix
  622:**Coverage: 15/15 (100%).** Zero ADR-deferred requirements.
  626:- [ ] All 14 Coverage Matrix items closed via their mapped task
  $ git show 1324fe7 --stat | grep -c r4-api-answers-plan.md
  0

- **Recommended action:** None for this slice. Apply one-character fix in next plan-touching
slice or in r4-api-webhooks plan when v1.3 revision lands. Non-
blocking; documentation glitch only.


### F-xval-3-UNCHANGED: UNCHANGED per pass-1 acknowledgment. The `pipeline?: Pipeline` test-
seam slot on `CreateAppOptions` (app.ts JSDoc line ~115) is NOT named
explicitly in plan ADR D5 or D6; pass-1 CHANGELOG entry for the
T0.1+T1.1+T2.1+T3.1 batch already documents the slot as a temporary
seam that T4.1 absorbed. Honest documentation; non-blocking.
Pass-1 recommendation (optional v1.3 plan revision adding a sentence
to ADR D5 Consequences naming the `pipeline?` slot) remains valid
future work — but per cycle-review.md § Anti-patterns, the fix-
iteration correctly did NOT edit the plan to address this INFO
finding.


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `packages/api/src/server/app.ts`
- **Plan reference:** ADR D5 Consequences — "Stub LlmProvider in the test must be NEW"
- **Evidence:**

  Plan ADR D5 + D6 still do not mention the `pipeline?` slot by name.
  CHANGELOG entry for T4.1 batch (line ~16) documents absorption.
  Fix-iteration commit `1324fe7` did NOT modify plan or CHANGELOG
  entries for D5/D6 (CHANGELOG only gains the pass-1-absorption bullet).

- **Recommended action:** Optional: add a one-sentence note to ADR D5 Consequences in a future
v1.3 plan revision. Out of scope for the fix-iteration commit per
the cycle-review anti-pattern guard.


### F-xval-4-NEW: NEW POSITIVE FINDING. The fix-iteration commit `1324fe7` is exemplary
in traceability and scope discipline:
  - All 9 changed files map to a numbered pass-1 finding ID OR an
    audit-trail attestation (cross-validation table above).
  - Zero scope-creep changes (no feature work, no opportunistic
    refactor, no unrelated bumps).
  - Plan FROZEN: SHA `5eb54183...` unchanged from pre-implement
    attestation; commit `6198f7d` (last plan edit) precedes the
    `/implement` start, satisfying cycle-review.md § Anti-patterns
    "Plan must be the ground truth un-revised".
  - Commit message enumerates EVERY absorbed finding by stable ID
    (F-dom-dp-1, F-dom-dp-2, F-arch-1, F-arch-2, F-arch-3, F-dom-dp-3,
    F-api-1, F-api-4, F-tests-1) — auditable from `git log` alone.
  - HIGH cluster (F-dom-dp-1 + F-dom-dp-2) collapsed into a 1-line
    lib fix per pass-1 RECOMMENDED option (a), preserving DIP across
    the api/lib boundary (no api-side cause introspection).
  - CHANGELOG entry comprehensive: every absorbed finding cited by
    stable ID + before/after surface metrics (test counts pre and
    post) + verdict of follow-up `/code-quality` PASS.
  - Audit-trail attestation (`r4-api-answers-code-quality-2026-06-08.md`)
    accompanies the fix-iteration as required by cycle-code-quality.md
    (the gate that protects pre-`/review` handoff).


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `1324fe7 (commit-level)`
- **Plan reference:** cycle-review.md § Anti-patterns + cycle-plan.md § Halt-loop contract
- **Evidence:**

  $ git log -1 --format="%s" 1324fe7
  fix(rag,api,docs): r4-api-answers — absorb /review pass-1 NEEDS_FIXES (2 HIGH + 5 MEDIUM)
  $ git show 1324fe7 --stat | head -12
  9 files changed, 177 insertions(+), 62 deletions(-)
  Plan SHA pre-fix and post-fix unchanged (verified — fix-iteration did
  not touch .claude/knowledge-base/plans/r4-api-answers-plan.md).
  All 7 pass-1 findings (2 HIGH + 5 MEDIUM) addressed; pass-1 LOW/INFO
  kept as-is per pass-1 acknowledgment.

- **Recommended action:** None. Surface as positive cross-validation evidence anchoring the
pass-2 READY_TO_MERGE handoff.


### F-dom-dp-1-pass2: EmbedderError now re-thrown UNWRAPPED by answerImpl catch. Handler arm
`EmbedderError → 503 embedder_unavailable + Retry-After: 5` at
handlers/answers.ts:111-118 is REACHABLE end-to-end.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/rag/src/pipeline/answer.ts` line 76-84
- **Plan reference:** Pass-1 F-dom-dp-1 HIGH — EmbedderError catch arm DEAD CODE
- **Evidence:**

  packages/rag/src/pipeline/answer.ts:76-84 — allowlist on `e.name`:
    'PipelineError' || 'LlmProviderError' || 'EmbedderError' || 'RetrieverError'
  → all 4 re-thrown unwrapped.
  
  Contract test #12 (answers.contract.test.ts:277-293):
    throws EmbedderError → asserts res.status === 503,
    Retry-After === '5', body.error === 'embedder_unavailable'.
  End-to-end pinning confirmed.

- **Recommended action:** None (resolved).

### F-dom-dp-2-pass2: RetrieverError now re-thrown UNWRAPPED. Both handler branches at
handlers/answers.ts:119-132 (infra → 503 retrieval_infra_error + Retry-After;
client → 422 retrieval_failed) are REACHABLE via `isInfraRetrieverError`
classifier (handler-errors.ts:42).


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/rag/src/pipeline/answer.ts` line 76-84
- **Plan reference:** Pass-1 F-dom-dp-2 HIGH — RetrieverError catch arm DEAD CODE
- **Evidence:**

  Same allowlist on `e.name === 'RetrieverError'`.
  
  Contract test #13 (answers.contract.test.ts:295-313): dim-mismatch
  RetrieverError → 503 retrieval_infra_error + Retry-After: 5.
  
  Contract test #14 (answers.contract.test.ts:315-330): client-shaped
  RetrieverError ('filter node must be an object') → 422 retrieval_failed,
  Retry-After: null.
  
  Two-branch infra/client classifier exercised end-to-end.

- **Recommended action:** None (resolved).

### F-dom-dp-3-pass2: selectEmbedder hoisted to single `const embedder` at app.ts:159. Reused at
app.ts:168 (retriever construction) AND app.ts:192 (createAnswerPipeline).
LOCKED ingest+query invariant (schema R0.2 unique idx
`(chunk_id, provider, model)`) restored.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/src/server/app.ts` line 159
- **Plan reference:** Pass-1 F-dom-dp-3 MEDIUM — selectEmbedder called twice (LOCKED invariant violation)
- **Evidence:**

  `grep -n "selectEmbedder" packages/api/src/server/app.ts` returns:
    line 32 (import), line 159 (single call site).
  Lines 168 + 192 reference the hoisted `embedder` const, not re-invocations.
  Docblock at embedder-selection.ts:8-15 explicitly LOCKS the rule with
  schema rationale; satisfied at composition root.

- **Recommended action:** None (resolved).

### F-dom-dp-5-pass2: answerImpl remains pure pass-through. Fix-iteration added ONLY the
allowlist names ('EmbedderError', 'RetrieverError') to the existing
`e.name` check. No new orchestration, no logging, no side effects.
Path: queryImpl → buildMessages → llmProvider.generate → extractCitations
→ AnswerSchema.parse(). Identical control flow to rc.12.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/rag/src/pipeline/answer.ts` line 30-86
- **Plan reference:** Pass-1 F-dom-dp-5 LOW (positive) — pure pass-through
- **Evidence:**

  answer.ts:30-66 body unchanged vs pass-1 (try block 39-66). Only the
  catch block at 67-86 was modified to extend the allowlist. Comment block
  at 68-75 documents the rationale and cites the pass-1 finding IDs.
  No imports added (LoaderError + ChunkerError correctly NOT imported,
  correctly NOT in allowlist — they are not in the answerImpl call graph,
  so wrapping them in PipelineError remains semantically correct).

- **Recommended action:** None (no regression).

### F-tests-1-RESOLVED: RESOLVED. Three NEW contract tests added at lines 277-330 cover the
error branches that were dead code before the lib fix:
- Test #12 (line 277): EmbedderError -> 503 embedder_unavailable + Retry-After: 5
- Test #13 (line 295): RetrieverError "dimensions do not match" -> 503
  retrieval_infra_error + Retry-After: 5
- Test #14 (line 315): RetrieverError "filter node must be an object"
  -> 422 retrieval_failed (no Retry-After)
All three reuse the existing `makeThrowingPipeline` fixture from tests
#9/#10 (DRY) and inject a Pipeline stub whose `answer` method throws a
specific lib-domain error. Each test asserts (a) status code, (b) error
envelope `error` discriminator string, and (c) Retry-After header
presence/absence — the exact contract surface the handler exposes.
Tests #12/#13 also assert envelope `detail` content to prove the error
message propagates unwrapped (proves the lib allowlist extension is
effective end-to-end, not just type-checked).
AAA format respected (Arrange: build throwing pipeline + app; Act:
app.request; Assert: status + headers + body). Test names describe
BEHAVIOR (status code + error code + propagated condition) per
testing.md § Rules. Zero flakiness vectors: no clock, no random, no
network, no shared mutable state across tests (beforeEach resets
collectionsRepo at line 86-90). Commit message attests all 3 are GREEN
against the post-fix lib (199 + 3 todos at packages/api; was 196+3).


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line 270-330
- **Plan reference:** pass-1 F-tests-1 (MEDIUM) — 3 dead-code error branches untested
- **Evidence:**

  $ grep -nE "^  it\('1[234]\)" packages/api/tests/contract/answers.contract.test.ts
  277:  it('12) F-tests-1 — 503 embedder_unavailable + Retry-After on EmbedderError', async () => {
  295:  it('13) F-tests-1 — 503 retrieval_infra_error + Retry-After on dim-mismatch RetrieverError', async () => {
  315:  it('14) F-tests-1 — 422 retrieval_failed on client-shaped RetrieverError', async () => {
  Pattern reuse (DRY): all 3 import EmbedderError/RetrieverError via the
  published subpaths (`@usetheo/rag/embedders`, `@usetheo/rag/retrievers`)
  — exercises the actual package.json `exports` surface, not relative
  paths. Same pattern as tests #9 (LlmProviderError) + #10 (PipelineError)
  established in T2.1.
  Header assertion symmetry:
    #12/#13: expect(res.headers.get('Retry-After')).toBe('5')
    #14:     expect(res.headers.get('Retry-After')).toBeNull()
  Proves the handler's per-class Retry-After attachment logic is exercised.

- **Recommended action:** None. Pass-1 finding fully resolved. The 3 tests close the dead-code
gap exposed by the F-dom-dp-1/2 root cause and provide regression
coverage for the lib's re-throw allowlist invariant — if a future
refactor removes EmbedderError or RetrieverError from the allowlist,
tests #12/#13 will fail with the wrong status code (422 instead of
503), surfacing the regression at contract level.


### F-tests-9-NEW: NEW REVIEW. The lib fix at `packages/rag/src/pipeline/answer.ts:76-82`
extends the re-throw allowlist from 2 error names (PipelineError,
LlmProviderError) to 4 (adds EmbedderError + RetrieverError). NO new
lib-side unit tests were added; commit message states "lib fix is
allowlist extension, no new lib tests" and "42 files / 308 GREEN
(unchanged)".

VERDICT: ACCEPTABLE. Rationale:
1. The behavior IS covered end-to-end at the api level via the 3 new
   contract tests #12/#13/#14, which exercise the full chain:
   throw EmbedderError/RetrieverError inside Pipeline.answer -> the
   lib's re-throw allowlist passes it through unwrapped -> handler's
   catch branches map to the contracted status code + Retry-After.
   If the allowlist regresses (e.g., someone reverts to 2-name list),
   tests #12/#13/#14 will fail with status 422 instead of 503/422 —
   the regression surfaces at contract level.
2. Adding a lib-only unit test for `if (e.name === 'EmbedderError')
   throw e` would be testing implementation rather than behavior
   (per testing.md § "What to test vs what NOT to test" — internal
   structure, not behavior). The behavior is the wrap-vs-passthrough
   invariant, which is asserted via the consumer (api).
3. The wrap-vs-passthrough invariant is symmetric with the
   pre-existing LlmProviderError + PipelineError allowlist, which
   also has NO dedicated lib-side test — covered by E2E and
   integration tests of consumers. Adding tests only for the new
   entries would create asymmetric coverage.

CAVEAT: A future contributor reading only `packages/rag/` (without
the api package) cannot easily discover that the allowlist matters
for downstream consumers. The 8-line docblock at lines 68-75 cites
pass-1 F-dom-dp-1/2 and explains "wrong status code, lost retry
hint" as the consequence — this is the audit trail that makes the
omission of lib-side tests defensible per Inquebrável Rule 3
(honesty about deferred coverage).


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/rag/src/pipeline/answer.ts` line 76-82
- **Plan reference:** NEW audit — lib-side fix has no new lib-side tests
- **Evidence:**

  packages/rag/src/pipeline/answer.ts:67-86 — catch block with 4-name
  allowlist + docblock citing F-dom-dp-1/2.
  packages/api/tests/contract/answers.contract.test.ts:277-330 — 3
  contract tests assert the END-TO-END behavior.
  Commit 1324fe7 message: "@usetheo/rag test: 42 files / 308 GREEN
  (unchanged - lib fix is allowlist extension, no new lib tests)".

- **Recommended action:** None for pass-2. Optional follow-up for the next lib-touching slice:
add a single contract test at packages/rag/src/pipeline/__tests__/
answer-error-passthrough.test.ts that asserts the wrap-vs-passthrough
invariant for ALL 4 names (LlmProviderError, PipelineError,
EmbedderError, RetrieverError) via a stub LlmProvider/Retriever, so
the invariant has both lib-side AND api-side guards. Not blocking.


### F-tests-10-NEW: NEW REVIEW. The 6-line docblock preceding tests #12-#14 (lines
270-275) explicitly cites:
(a) pass-1 finding ID being absorbed (F-tests-1)
(b) WHY these tests are now meaningful (lib's answerImpl re-throw
    allowlist was extended in this same commit so the error branches
    are no longer dead code)
(c) the CHANGELOG reference for traceability
(d) the ADR being pinned end-to-end (D3 error classification)
This is the cleanest audit-trail comment in the fix-iteration test
diff — gives a future reader the full context without forcing them
to spelunk through commits. Mirrors the docblock convention used
in packages/api/src/server/_internal/handler-errors.ts:1-18 (the
sibling fix-iteration helper extraction).


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line 270-275
- **Plan reference:** NEW audit — docblock for new tests
- **Evidence:**

  packages/api/tests/contract/answers.contract.test.ts:270-275
    // /review pass-1 F-tests-1 absorption — 3 contract tests for the error
    // branches that were DEAD CODE before the pass-1 fix-iteration extended
    // lib's answerImpl re-throw allowlist (commit a1b2c3d4... see CHANGELOG)
    // so EmbedderError + RetrieverError now propagate unwrapped to the
    // handler. Tests pin ADR D3 error classification end-to-end at the
    // contract level.

- **Recommended action:** None. Set as a small precedent for future fix-iteration test additions:
always cite (a) pass-N finding ID, (b) why the dead-code became live,
(c) ADR being pinned.



## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-architecture.md`
- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-cross-validation.md`
- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-domain-api-design.md`
- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-domain-data-pipeline.md`
- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-domain-database.md`
- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-tests.md`
- `.claude/agents/review-r4-api-answers-2026-06-07-pass2-2026-06-08/review-r4-api-answers-wiring.md`
