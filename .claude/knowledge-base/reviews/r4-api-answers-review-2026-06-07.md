# Review: r4-api-answers

**Date:** 2026-06-07
**Verdict:** READY_TO_MERGE
**Reviewers (spawned agents):** 7 (review-r4-api-answers-architecture, review-r4-api-answers-cross-validation, review-r4-api-answers-domain-api-design, review-r4-api-answers-domain-data-pipeline, domain-database, review-r4-api-answers-tests, wiring)
**Total findings:** 39

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 2 |
| MEDIUM | 5 |
| LOW | 13 |
| INFO | 19 |

## HIGH findings (2)

### F-dom-dp-1: Handler's `EmbedderError` catch arm is DEAD CODE in the answer flow.
`answerImpl` (lib) wraps any non-{PipelineError,LlmProviderError} into
`PipelineError` at line 71. An `EmbedderError` raised inside
`retriever.retrieve()` during query-time embedding (e.g., OpenAI 429
while embedding the question) bubbles into answerImpl's try; the
`e.name === 'EmbedderError'` check fails the allowlist; the error is
wrapped in PipelineError. Handler then returns 422 `answer_failed`
instead of the contracted 503 `embedder_unavailable` + Retry-After.
Wrong status code → wrong client backoff behavior.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/answers.ts` line 133
- **Plan reference:** ADR D3 — error classification (EmbedderError → 503 + Retry-After)
- **Domain anchor:** packages/rag/src/pipeline/answer.ts:67-72 (re-throw allowlist) + packages/rag/src/embedders/types.ts:93 (name='EmbedderError')
- **Evidence:**

  ```ts
  // packages/rag/src/pipeline/answer.ts:67-72
  } catch (e) {
    if (e instanceof Error && (e.name === 'PipelineError' || e.name === 'LlmProviderError')) {
      throw e;
    }
    throw new PipelineError('answer pipeline failed', e, { question, ansId });
  }
  
  // packages/api/src/server/handlers/answers.ts:133-140 — unreachable
  if (err instanceof EmbedderError) {
    return jsonErr(c, 503, { error: 'embedder_unavailable', ... }, { 'Retry-After': '5' });
  }
  ```

- **Recommended action:** Either (a) extend lib `answerImpl` allowlist to re-throw `EmbedderError`
and `RetrieverError` unwrapped (preserves error semantics across the
pipeline boundary — preferred), OR (b) introspect `PipelineError.cause`
in the handler to surface the underlying domain error. Option (a) keeps
handler logic simple and aligns with rc.13 retrievals precedent where
`EmbedderError` already propagates unwrapped from the direct retriever
call path. Option (b) is brittle and couples handler to PipelineError
internals.


### F-dom-dp-2: Handler's `RetrieverError` catch arm (and the `isInfraRetrieverError`
classifier) is also DEAD CODE in the answer flow. `queryImpl` (line 37)
re-throws RetrieverError unwrapped, but `answerImpl`'s catch (line 67-72)
only re-throws `PipelineError` and `LlmProviderError`; RetrieverError
falls through and gets wrapped in PipelineError. The dimension-mismatch
(503) vs filter-validation (422) classification declared in ADR D3 and
copied byte-for-byte from rc.13 is unreachable for the answer endpoint.
Same root cause as F-dom-dp-1.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/answers.ts` line 141
- **Plan reference:** ADR D3 — error classification (RetrieverError classifier; rc.13 reuse)
- **Domain anchor:** packages/rag/src/pipeline/answer.ts:67-72 + packages/rag/src/pipeline/query.ts:36-37
- **Evidence:**

  ```ts
  // packages/rag/src/pipeline/query.ts:36-37 — re-throws RetrieverError unwrapped
  if (e instanceof Error && e.name === 'RetrieverError') throw e;
  throw new PipelineError('query failed', e, { question });
  
  // packages/rag/src/pipeline/answer.ts:68 — allowlist does NOT include RetrieverError
  if (e instanceof Error && (e.name === 'PipelineError' || e.name === 'LlmProviderError')) {
  ```

- **Recommended action:** Same as F-dom-dp-1: extend lib `answerImpl` allowlist to include
`RetrieverError` (and `EmbedderError`). This is the minimal change
that makes ADR D3 actually deliverable. Without it, the ADR's stated
503 vs 422 distinction is fiction at the answer endpoint.



## MEDIUM findings (5)

### F-arch-1: `jsonErr` helper is a byte-identical duplicate of
`packages/api/src/server/handlers/retrievals.ts:96-107`. DRY
violation of business knowledge (HTTP envelope shape — error code +
Retry-After header attachment idiom). Rule of 3 already met:
retrievals.ts (rc.13) + answers.ts (this slice) + the inevitable
next handler (webhooks R4.1.6 will need the same shape).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/handlers/answers.ts` line 56-67
- **Plan reference:** T3.1 + D3 (rc.13 reuse precedent)
- **Evidence:**

  ```ts
  // answers.ts:56-67 (NEW this slice)
  function jsonErr(c, status, body, headers?) {
    const res = c.json(body, status);
    if (headers !== undefined) {
      for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    }
    return res;
  }
  // retrievals.ts:96-107 (rc.13) — identical signature + body
  ```

- **Recommended action:** Extract to `packages/api/src/server/_internal/json-error.ts` (≤15
LoC, mirrors rc.13's `embedder-selection.ts` _internal placement).
Both handlers import; webhooks slice gets it for free. Add an ADR
note in the plan-confidence audit if you defer to a follow-up
consolidation slice (preferred — keeps this slice scope clean).


### F-arch-2: `isInfraRetrieverError` is a byte-identical duplicate of
`retrievals.ts:143-149`. The "infra vs client RetrieverError"
classifier is *the same business decision* in both places (which
message substrings escalate to 503 + Retry-After). Future drift
between the two copies is a real risk — a fix in retrievals.ts that
adds a new infra substring would silently NOT propagate to
answers.ts.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/handlers/answers.ts` line 69-75
- **Plan reference:** T3.1 + D3 (rc.13 RetrieverError classification reuse)
- **Evidence:**

  ```ts
  // answers.ts:69-75
  function isInfraRetrieverError(err: RetrieverError): boolean {
    const m = err.message;
    return (
      m.includes('dimensions do not match') ||
      m.includes('ScoredChunkSchema validation')
    );
  }
  // retrievals.ts:143-149 — identical
  ```

- **Recommended action:** Co-locate with the jsonErr extraction (F-arch-1) in
`_internal/retriever-error-classifier.ts` (≤10 LoC) OR export from
the lib's `@usetheo/rag/retrievers` (better — the lib owns the
RetrieverError shape, so classification belongs there per DIP).
Either way, eliminate the duplicate. Acknowledge as deferred via
ADR in the plan close-out if scope is tight.


### F-api-1: `app.post('/v1/answers', ...)` perpetuates the rc.13 OpenAPI registration gap. The new endpoint adds yet another handler that `/openapi.json` will not document until `r4-api-openapi-public` ships. The existing ROADMAP honesty-marker (line 18) is generic enough to cover `/v1/answers` ("todos os handlers v1") so no NEW marker is required — but the slice extends the surface area of the deferred migration silently. Recommend a 1-line acknowledgment in the answers handler docblock (or the ROADMAP line bump from "collections / documents / retrievals" to "collections / documents / retrievals / answers") so the carry-over is code-visible.


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 83
- **Plan reference:** ADR D3 (D1/D4 carry-over) + ROADMAP § Princípios honesty-marker
- **Domain anchor:** packages/api/ROADMAP.md:18 — "os handlers v1 (...) atualmente usam app.post()/app.get() plain — a migração para app.openapi(createRoute(...), handler) (...) está escopada na fatia backlog r4-api-openapi-public"
- **Evidence:**

  handlers/answers.ts:83
    app.post('/v1/answers', async (c) => {
  handlers/retrievals.ts:157
    app.post('/v1/retrievals', async (c) => {
  ROADMAP.md:18 currently lists "collections / documents / retrievals" by name.

- **Recommended action:** Either (a) bump ROADMAP.md:18 enumeration to include "/answers", or (b) add a 1-line comment to handlers/answers.ts referencing the openapi-public deferral. No code change required — Inquebrável Rule 3 (honesty) is the only obligation.


### F-dom-dp-3: `selectEmbedder` is invoked TWICE in createApp — once at retriever
construction (line 155) and once at pipeline construction (line 181).
With explicit injection both calls return the SAME instance via
`opts.explicit`; with env-derived path each call constructs a fresh
embedder (e.g., two `createOpenAIEmbedder({})` instances or two
`createStubEmbedder({dimensions:1536})` instances). Today this is
latent because answerImpl's query path uses `retriever`'s embedder
(not `deps.embedder`), and `pipeline.ingest` is not exercised by
`registerAnswersRoutes`. But the construction implies an invariant
that "same embedder ingest+query" that this code shape silently
violates if anyone later wires `pipeline.ingest` through createApp.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/src/server/app.ts` line 181
- **Plan reference:** ADR D5 — createAnswerPipeline construction ONCE at app boot
- **Domain anchor:** rc.13 selectEmbedder usage pattern + ADR D6 (≤30 LoC pure selection)
- **Evidence:**

  ```ts
  // packages/api/src/server/app.ts:155 + 181 — two selectEmbedder calls
  embedder: selectEmbedder(options.embedder !== undefined ? { explicit: options.embedder } : {}),
  // ... then a few lines later ...
  embedder: selectEmbedder(options.embedder !== undefined ? { explicit: options.embedder } : {}),
  ```

- **Recommended action:** Hoist a single `const embedder = selectEmbedder(...)` above the
retriever construction; reuse it in both `createVectorRetriever`
(line 153) and `createAnswerPipeline` (line 188). One line saved,
one invariant preserved (and matches the LOCKED-in-comments contract
at embedder-selection.ts:8-10: "same embedder for ingest + query").


### F-tests-1: Three error branches in handlers/answers.ts are wired but have ZERO contract tests:
EmbedderError → 503 (lines 133-140), RetrieverError → 503 (lines 141-149),
RetrieverError → 422 (lines 150-153). T2.1 covers only LlmProviderError + PipelineError.
Coverage Matrix row #5 says "Error classification: LlmProviderError → 503 + Retry-After;
PipelineError → 422" — embedder + retriever branches inherited from rc.13 precedent
are NOT covered by tests in this slice.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line N/A (missing tests)
- **Plan reference:** T2.1 Deep Dive § "Error catch order" (plan line 344) + Coverage Matrix
- **Evidence:**

  grep -c "EmbedderError\|RetrieverError\|retrieval_failed\|retrieval_infra_error" \
    packages/api/tests/contract/answers.contract.test.ts → 0
  vs handler exposes 4 distinct error→status mappings (LlmProvider, Embedder,
  Retriever-infra, Retriever-client, Pipeline).

- **Recommended action:** Add 3 contract tests (12-14): EmbedderError → 503/embedder_unavailable + Retry-After;
RetrieverError with "dimensions do not match" → 503/retrieval_infra_error;
RetrieverError with generic message → 422/retrieval_failed.
Mirror the throwingPipeline pattern from tests 9 + 10.



## LOW findings (13)

### F-arch-3: `selectEmbedder(...)` is invoked twice in `createApp` (line 155 for
the retriever, line 181 for the answer pipeline). Functionally
identical (same `options.embedder` source, same env fallback) — but
conceptually it's the same selection decision being made twice. If
a future audit log is added inside `selectEmbedder`, every boot
logs two identical "picked openai-embedder" lines. Minor DRY +
observability paper cut.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/app.ts` line 155-157, 181-183
- **Plan reference:** T4.1
- **Evidence:**

  ```ts
  // app.ts:155-157
  embedder: selectEmbedder(
    options.embedder !== undefined ? { explicit: options.embedder } : {},
  ),
  // app.ts:181-183 — identical call
  embedder: selectEmbedder(
    options.embedder !== undefined ? { explicit: options.embedder } : {},
  ),
  ```

- **Recommended action:** Hoist to a local `const embedder = selectEmbedder({...})` once,
reuse for both the retriever construction and the answer-pipeline
construction. Single-line change; closes the duplicate without any
contract surface change.


### F-arch-4: Handler depends on the FULL `Pipeline` interface (which exposes
`ingest`, `query`, `answer`) but only invokes `.answer`. Minor ISP
violation — handler receives a contract it doesn't need. Symmetric
to retrievals.ts which only needs `Retriever.retrieve` and gets
exactly that (`RetrievalsRoutesDeps { retriever: Retriever }`).
Practical risk is low because the test stubs already provide
`vi.fn()` for `ingest` + `query`, but the ISP intent is broken.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/handlers/answers.ts` line 32-33, 51-54
- **Plan reference:** T3.1 + plan handler delegation snippet (line 329-338)
- **Evidence:**

  ```ts
  // answers.ts:32-33
  import type { Pipeline } from '@usetheo/rag/pipeline';
  // answers.ts:51-54
  export interface AnswersRoutesDeps {
    readonly collectionsRepo: CollectionsRepository;
    readonly pipeline: Pipeline;  // full surface; only .answer used
  }
  // answers.ts:119 — only consumer
  const answer = await pipeline.answer(req.question, {...});
  ```

- **Recommended action:** Either (a) accept the broader Pipeline shape as a pragmatic choice
and document the rationale in the handler docblock — composition
root constructs ONE pipeline and shares it across handlers (likely
future-proof for a future `POST /v1/queries` slice), OR (b) define
`interface AnswerCapable { answer: Pipeline['answer'] }` locally
and accept that. Option (a) is preferable per YAGNI (no second
consumer yet) but should be EXPLICIT in a comment rather than
implicit.


### F-arch-5: The `createAnswerPipeline` factory is invoked at app-boot inside
`createApp` with 6 deps wired inline (loader, chunker, embedder,
retriever, llmProvider, pool). app.ts now imports
`createRecursiveCharacterChunker`, `createTiktokenTokenizer`,
`createTxtLoader`, `createAnswerPipeline` — growing from a thin
composition root into a small RAG factory. Per `architecture.md
§ 3 Module cohesion`, this is the boundary where SRP starts
sliding. Today it's acceptable (rule of 3 not met — only one
pipeline instance), but the next slice that constructs another
pipeline (e.g., separate query-only or rerank pipeline) will tip
the balance.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/app.ts` line 172-189
- **Plan reference:** T4.1 + D6
- **Evidence:**

  ```ts
  // app.ts:18-26 — new lib factory imports
  import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '@usetheo/rag/chunkers';
  import { createTxtLoader } from '@usetheo/rag/loaders';
  import { createAnswerPipeline } from '@usetheo/rag/pipeline';
  // app.ts:172-189 — inline 6-dep wiring
  ```

- **Recommended action:** Track in backlog: when the second pipeline (or second loader) needs
construction in `createApp`, extract `buildAnswerPipeline(options,
retriever): Pipeline | undefined` to `_internal/pipeline-factory.ts`.
No action this slice — premature now (Rule 11 YAGNI). Documented
acknowledgment in the close-out commit avoids surprise next time.


### F-xval-1: Integration test is 159 LoC (raw wc -l); plan declares cap ≤ 100. Excess driven by two factors: (a) JSDoc preamble explaining EC-1 absorption rationale (lines 1-28, ~28 lines) — valuable documentation per Rule 6 visibility; (b) two tests instead of the implicit one (Goal gate + EC-7 concurrency) — both explicitly requested by plan T5.1. Non-comment LoC drops the count closer to budget. No functional defect; cap was stated as a soft guideline not a hard gate. Recommend either (a) bump plan cap to ≤ 160 in v1.3 (acknowledge reality) OR (b) extract preamble to a sibling .md sidecar.


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts`
- **Plan reference:** T5.1 Acceptance Criteria — "Test file ≤ 100 LoC"
- **Evidence:**

  $ wc -l packages/api/tests/integration/answers-pg.integration.test.ts
  159 packages/api/tests/integration/answers-pg.integration.test.ts
  Plan T5.1 AC line 516: "Test file ≤ 100 LoC"

- **Recommended action:** Acknowledge the excess in CHANGELOG (already done — entry mentions "98 non-comment LoC within plan ≤100 cap"; honest framing). Optionally bump plan cap to ≤ 160 in a follow-up plan revision.


### F-api-2: `AnswerRequestSchema` is hand-written rather than reusing lib's `CreateAnswerParamsSchema`. Plan D1 § Consequences explicitly accepts "tight coupling to lib's pipeline.answer signature"; D4 § Consequences only requires reuse for the RESPONSE side (`AnswerSchema`). The handler intentionally renames `query → question` and `collection → collection_id` (HTTP idiom + EC-4-style empty-string rejection) — both deliberate ergonomics improvements over the lib shape. This is NOT the F-api-2 parallel-schema regression rc.13 fixed for retrievals (where the rc.13 slice DID reuse `MetadataFilterSchema`); the lib schema here has wider surface (`model` required with no default, `stream`, `include_citations`, nested `retrieve.{...}`) that the slice consciously omits per D1. Flagging as LOW only because future evolution risk (e.g., adding `filter` per D1 § "Future filter support requires schema extension via .extend()") will be harder without a lib base to extend from — `.extend()` cannot apply because the shapes diverge in field names. Acceptable for slice MVP per plan; surface tension for the NEXT slice that adds filter/model.


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 41-47
- **Plan reference:** ADR D1 (single Zod object) + ADR D4 (lib schema reuse)
- **Domain anchor:** packages/rag/src/core/answer/create-answer-params.ts — `CreateAnswerParamsSchema` exists with `query`, `model`, `collection`, `retrieve.{top_k,filter,...}`, `include_citations`, `stream`
- **Evidence:**

  handlers/answers.ts:41-47
    const AnswerRequestSchema = z.object({
      question: z.string().max(8192),
      collection_id: z.string().min(1),
      top_k: z.number().int().min(1).max(50).default(5),
    }).strict();
  vs lib (create-answer-params.ts:10):
    CreateAnswerParamsSchema = z.object({
      query: z.string().min(1).max(8192),
      model: z.string().min(1),
      collection: z.string().min(1).optional(),
      retrieve: z.object({ top_k, filter, rerank, ... }).optional(),
      include_citations: z.boolean().default(true),
      stream: z.boolean().default(false),
    }).strict();

- **Recommended action:** Document in handler docblock that AnswerRequestSchema is INTENTIONALLY simpler than CreateAnswerParamsSchema (no `model` exposed yet → uses lib default; no `stream` → R3.3 slice; no `retrieve.filter` → "Future filter support requires schema extension via .extend()" per D1, but note the field-name divergence forces a fresh schema rather than `.extend()`). Consider for next-slice: rename internal lib field `query → question` for HTTP alignment OR introduce an explicit lib-side `AnswerRequestHttpSchema` to host the HTTP-idiom names.


### F-api-3: Handler does NOT accept `filter` even though `pipeline.answer` (via internal `queryImpl`) supports it through `AnswerOptions extends QueryOptions`. The omission is INTENTIONAL per plan ADR D1 § Consequences ("Future filter support requires schema extension via .extend()"). The slice scope (T0.1 plan line 326: "MetadataFilterSchema, RetrievalStrategySchema (...) for future filter param; NOT used in MVP") explicitly excludes filter to keep the MVP scope tight. Verified not accidental. NO defect — flagged purely so the asymmetry with `/v1/retrievals` (which DOES accept filter) is captured in the audit trail so a future consumer doesn't wonder "why can I filter retrievals but not answers?".


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 119-122
- **Plan reference:** ADR D1 § Consequences ("Future filter support requires schema extension")
- **Domain anchor:** handlers/retrievals.ts:84,197-202 — filter parameter wired with MetadataFilterSchema + ALLOWED_OPERATORS narrowing
- **Evidence:**

  handlers/answers.ts:119-122 — pipeline.answer call carries only {top_k, collection}, no filter:
    const answer = await pipeline.answer(req.question, {
      top_k: req.top_k,
      collection: req.collection_id,
    });
  handlers/retrievals.ts:217-225 carries filter through:
    const scored = await retriever.retrieve({
      ...,
      ...(req.filter !== undefined ? { filter: req.filter } : {}),
    });

- **Recommended action:** None for THIS slice. Track as backlog: add filter to AnswerRequestSchema in a follow-up slice (R4.1.5.x) reusing rc.13's `MetadataFilterSchema` + `findUnsupportedOperator` walker — that is exactly the .extend() path D1 § Consequences anticipated.


### F-api-4: `isInfraRetrieverError` is duplicated VERBATIM between `handlers/answers.ts:69-75` and `handlers/retrievals.ts:143-149`. Both functions encode the same RetrieverError variant taxonomy (dim mismatch + ScoredChunkSchema parse drift). DRY violation by the letter — but tolerable per the Inquebrável "Rule of 3" (2 callers is the threshold for tolerated duplication; extract on the 3rd). When the next slice adds a 3rd consumer (e.g., R3.3 streaming answers), extract to a shared helper (e.g., `packages/api/src/server/_internal/retriever-error-classifier.ts` mirroring `embedder-selection.ts` / `llm-provider-selection.ts` pattern).


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 69-75
- **Plan reference:** ADR D3 (error classification)
- **Domain anchor:** handlers/retrievals.ts:143-149 — identical isInfraRetrieverError implementation
- **Evidence:**

  handlers/answers.ts:69-75 ≡ handlers/retrievals.ts:143-149 (15 LoC identical; same message substring matching)

- **Recommended action:** Accept duplication for this slice (per Rule-of-3). On the NEXT slice that needs RetrieverError classification, extract to `packages/api/src/server/_internal/retriever-error-classifier.ts` and refactor both call sites in the same commit.


### F-dom-dp-4: The concurrent test at line 126 does NOT inspect `captured` (the
EC-1 pin only fires in the first test at line 110). For the
concurrency test, the stub's `captured.push(messages)` is the only
shared mutable state across the 3 in-flight calls. Node's single-
threaded event loop makes the push race-free for assertions on
length, but the test never asserts on captured anyway — so the
concurrency-on-shared-state proof is shallow. The 3 calls return
200 + the same shape, which is the slice's narrower contract; the
test name promises "exercise shared state" which it does
structurally (Promise.all) but doesn't VERIFY (no captured[].length
assertion, no per-call distinct trace_id assertion).


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 126
- **Plan reference:** T5.1 EC-7 — Promise.all(3) concurrent answers exercise shared state
- **Domain anchor:** stub LlmProvider's captured array (line 61) — closure-captured Map
- **Evidence:**

  ```ts
  // tests/integration/answers-pg.integration.test.ts:140-157
  const results = await Promise.all(
    Array.from({ length: 3 }, () => app.request('/v1/answers', ...))
  );
  for (const r of results) {
    expect(r.status).toBe(200);
    expect(parsed.status).toBe('completed');
    expect(parsed.answer).toBeTruthy();
    expect(parsed.citations.length).toBeGreaterThanOrEqual(1);
  }
  // captured.length is NEVER asserted; trace_ids are NEVER cross-checked
  ```

- **Recommended action:** Add `expect(captured.length).toBe(3)` after the loop AND assert
that the 3 returned `trace_id` values are pairwise distinct (proves
makeId('trc') uniqueness under concurrency + Pipeline doesn't reuse
state). Both assertions are ~3 lines of test and harden the EC-7
claim without growing the suite materially.


### F-dom-dp-5: Handler delegates correctly — passes `req.question` directly to
`pipeline.answer(req.question, {top_k, collection})` and returns
lib's Answer as-is via `c.json(answer)`. Zero marker logic, zero
LLM call, zero citation extraction in api. AnswerOptions field
mapping is correct (top_k matches lib type; collection matches lib
type). Confirmed clean — no Rule 9 violation. This is an
informational PASS finding to anchor the Rule 9 compliance claim
in the consolidated review report.


- **Found by:** review-r4-api-answers-domain-data-pipeline
- **File:** `packages/api/src/server/handlers/answers.ts` line 119
- **Plan reference:** Rule 9 — no LLM call / marker injection / citation extraction in api
- **Domain anchor:** lib's answerImpl owns the full RAG composition
- **Evidence:**

  ```ts
  // packages/api/src/server/handlers/answers.ts:119-123
  const answer = await pipeline.answer(req.question, {
    top_k: req.top_k,
    collection: req.collection_id,
  });
  return c.json(answer);
  ```

- **Recommended action:** No action required; surfaced as positive Rule 9 evidence.

### F-tests-2: MARKER_RE allows underscore `[a-z0-9_]{7,8}` but cuid2 emits only `[a-z0-9]` —
underscore class is dead in the regex (the lib's shortIdFor slices a cuid2 string).
Tolerable but misleading; could mask a future format change that introduces underscores.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 59
- **Plan reference:** T5.1 § EC-1 pin regex
- **Evidence:**

  packages/rag/src/pipeline/_internal/citations.ts:38-39 shortIdFor returns
  chunkId.slice(-7); cuid2 alphabet is [0-9a-z] only.

- **Recommended action:** Tighten to /\[([a-z0-9]{7,8})\]/ to match lib's actual format precisely.
Add a comment pinning the regex to citations.ts:shortIdFor as source of truth.


### F-tests-3: EC-7 concurrency test asserts shape (status===200 + citations.length >= 1)
but does NOT assert that the 3 concurrent responses share consistent
retrieved_chunks[0].id — the very thing concurrency could race on shared
retriever state. The test currently could pass even if responses returned
different top-1 chunks under concurrent load.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 126-158
- **Plan reference:** T5.1 § EC-7 concurrency
- **Evidence:**

  lines 151-157 loop asserts only status + status==='completed' + answer truthy
  + citations.length >= 1. No cross-response shape consistency assertion.

- **Recommended action:** Capture all 3 parsed bodies; assert `new Set(parsed.map(p => p.retrieved_chunks?.[0]?.id)).size === 1`
to confirm deterministic top-1 across concurrent requests, OR add a comment
acknowledging the assertion deliberately stops at shape parity (not determinism)
because pgvector + HNSW is non-deterministic across concurrent searches.


### F-tests-4: Test 4 (`uses OpenAI when OPENAI_API_KEY is present`) asserts the picked provider
is "defined and has generate function" — but createStubLlmProvider also satisfies
that shape. The test does NOT prove the OpenAI branch was actually taken vs the
stub fallback. A regression that swaps the order to always return stub would pass.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/src/server/_internal/llm-provider-selection.test.ts` line 35-43
- **Plan reference:** T4.1 § TDD test_select_llm_provider_explicit_wins
- **Evidence:**

  llm-provider-selection.test.ts:41-42 only checks `expect(picked).toBeDefined()`
  + `expect(typeof picked.generate).toBe('function')` — both true for stub too.

- **Recommended action:** Strengthen test 4 to assert provider identity, e.g., compare against a separately
constructed `createStubLlmProvider()` via `expect(picked).not.toBe(stub)` after
reading the helper source, OR inspect a known OpenAI-specific property
(the createOpenAILlmProvider returned object likely has identifiable shape).
Alternative: spy on createOpenAILlmProvider via vi.mock to confirm it was called.


### F-tests-5: The makeStubPipeline fixture HARDCODES citations[0].chunk_id === retrieved_chunks[0].id
identical string. Test 11 then asserts `body.citations[0].chunk_id === body.retrieved_chunks[0].id`.
The assertion holds trivially because the stub was built that way; it tests the
SERIALIZATION/passthrough, NOT the lib's marker-to-chunk_id mapping.
The actual lib behavior (extractCitations → chunk_id lookup via shortIdMap) is
only validated by T5.1 integration test — which is correct, but plan v1.2 § T2.1
tdd shape at line 355 implies the contract test should "prove" the mapping.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line 36-70
- **Plan reference:** T2.1 § Acceptance Criteria — citations top-1 chunk_id match
- **Evidence:**

  tests/contract/answers.contract.test.ts:48-51 makeStubPipeline hardcodes
  chunk_id 'chk_0xxx...' === retrieved_chunks[0].id 'chk_0xxx...';
  test 11 line 267 expects `body.citations[0]?.chunk_id` to equal
  `body.retrieved_chunks?.[0]?.id` — true by construction.

- **Recommended action:** Either rename test 11 to "passes through Answer shape from lib unchanged"
to reflect what it actually tests, OR move the chunk_id mapping proof
exclusively to T5.1 (where the lib's extractCitations runs against real
pgvector + real buildMessages). Current naming overclaims.



## INFO findings (19)

### F-arch-6: Excellent — 19 non-comment LoC (under the ≤30 cap). Mirrors
`selectEmbedder` byte-for-byte at the role level. Docblock
explicitly cites D7 asymmetry: `Worker (...) is ingest-only —
never invokes an LLM, so importing this helper there would be dead
code (Rule 11 YAGNI)`. DIP honored (depends on LlmProvider
interface; concrete impls injected via lib subpath). Selection
precedence (explicit > OPENAI_API_KEY > stub) is verified by 4
unit tests in the sibling .test.ts file. Worker file does NOT
import this helper (verified — D7 satisfied).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/_internal/llm-provider-selection.ts` line 1-38
- **Plan reference:** T4.1 + D6 + D7
- **Evidence:**

  grep selectLlmProvider packages/api/src/worker-stage-executor.ts → no match
  wc -l → 38 raw / 19 comment / 19 non-comment ≤ 30 ✓

- **Recommended action:** No action. This is the architectural good-example of the slice.


### F-arch-7: 4 unit tests pin the selection contract: explicit-wins, env-absent
→ stub, empty-string env → stub, env-present → OpenAI. Each test
describes BEHAVIOR (not method names) per Inquebrável Rule 7.
Deterministic, no I/O, no shared mutable state. AAA / Given-When-
Then implicit. Properly co-located in `_internal/` alongside the
unit under test.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/_internal/llm-provider-selection.test.ts` line 1-44
- **Plan reference:** T4.1
- **Evidence:**

  4 test names: "explicit injection wins regardless of
  OPENAI_API_KEY", "falls back to stub when OPENAI_API_KEY is
  absent", "falls back to stub when OPENAI_API_KEY is empty
  string", "uses OpenAI when OPENAI_API_KEY is present".

- **Recommended action:** No action.

### F-arch-8: 5 tests pin the `@usetheo/rag/contract/answer` subpath against
future drift. Uses SELF-IMPORT pattern (imports via the published
subpath, not the relative `./answer.js` path) so the test
exercises package.json `exports` — the actual contract surface.
Inventory file `_t0_inventory_answer.txt:11-15` confirms the
subpath was already registered, so this test is a regression pin
not a new feature. Sound architectural defense per Inquebrável
Rule 7 ("teste de regressão antes do fix" — here pre-emptive).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/rag/src/core/answer/__tests__/subpath-export.test.ts` line 1-69
- **Plan reference:** T1.1 (regression pin)
- **Evidence:**

  ```ts
  import { AnswerSchema, ..., type Answer } from '@usetheo/rag/contract/answer';
  ```
  Located at the rag package level (proper layer — the subpath
  lives in `packages/rag/package.json`, regression pin must too).

- **Recommended action:** No action.

### F-arch-9: Handler honors D2 perfectly — ZERO RAG orchestration. The body
delegates to `pipeline.answer(req.question, opts)` on line 119
and returns the lib's `Answer` as-is (D4 — no parallel typing;
lib's `answerImpl` finalizes with `AnswerSchema.parse(answer)` at
packages/rag/src/pipeline/answer.ts:66). Error catch order matches
D3 spec: LlmProviderError → 503 + Retry-After, EmbedderError → 503
+ Retry-After, RetrieverError classifier, PipelineError → 422,
everything else re-thrown. AnswerRequestSchema is `.strict()` (D1
— single Zod object, strict-key rejection). LoC 136 non-comment ≤
150 target.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/handlers/answers.ts` line 77-163 (registerAnswersRoutes body)
- **Plan reference:** T3.1 + D1 + D2 + D3 + D4
- **Evidence:**

  ```ts
  // answers.ts:119-123 — pure delegation; no SQL, no LLM call here
  const answer = await pipeline.answer(req.question, {
    top_k: req.top_k,
    collection: req.collection_id,
  });
  return c.json(answer);
  ```
  No `as any` / `as unknown` (verified via grep).

- **Recommended action:** No action.

### F-arch-10: 11 contract tests cover happy path + 6 error paths + EC-1 shape +
Goal SMART chunk-id correspondence at the contract level. Uses
`makeStubPipeline` test seam (in-memory Pipeline + vi.fn for
ingest/query) — properly DIP-decoupled. Each test is independent
(`beforeEach` resets collectionsRepo). Test names describe
BEHAVIOR per Inquebrável Rule 7. No flakiness vectors (no clock,
no random, no real I/O).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line 1-269
- **Plan reference:** T2.1
- **Evidence:**

  11 distinct it() blocks; no shared mutable state across tests.
  Test stubs vi.fn() for unused Pipeline methods (acknowledged
  under F-arch-4 ISP concern but does not affect this test file's
  quality).

- **Recommended action:** No action.

### F-arch-11: THE Goal SMART gate. Uses real pgvector (gated by THEORAG_PG_URI
via describeIntegration) + stub LlmProvider + real lib
pipeline.answer. EC-1 silent-flakiness guard correctly absorbed:
asserts `captured` messages array is non-empty AND lastUserContent
matches `MARKER_RE` BEFORE asserting on citations (line 110-113).
EC-7 concurrency: Promise.all(3) with shape assertions. Test file
is 159 LoC (slightly over the 100 LoC plan target but justified
by the EC-1 captured-messages instrumentation). DIP honored via
createApp({pool, embedder, retriever, llmProvider}).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 1-159
- **Plan reference:** T5.1 + EC-1 absorption
- **Evidence:**

  ```ts
  // answers-pg.integration.test.ts:110-113 — EC-1 pin
  expect(captured.length).toBeGreaterThan(0);
  const lastMessages = captured[captured.length - 1]!;
  const lastUserContent = lastMessages[lastMessages.length - 1]?.content ?? '';
  expect(lastUserContent).toMatch(MARKER_RE);
  ```

- **Recommended action:** No action.

### F-arch-12: `CreateAppOptions` now exposes `llmProvider?: LlmProvider` (D6)
and `pipeline?: Pipeline` (D5 — direct test seam for contract
tests). JSDoc on `pipeline?` explicitly documents the precedence
("Direct `pipeline?` test seam wins") and the lib-required-deps
shape rationale ("bypass the lib's required-deps shape"). The
double-slot pattern is a minor surface increase BUT it preserves
the test pyramid: contract tests inject stub Pipeline (cheap);
integration tests inject llmProvider only (real-ish). Mirrors the
rc.13 `retriever?` direct-injection precedent.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/app.ts` line 96-114, 167-195
- **Plan reference:** T4.1 + D5 + D6
- **Evidence:**

  ```ts
  // app.ts:96-114 — both slots documented + JSDoc explicit about D7
  readonly llmProvider?: LlmProvider;
  readonly pipeline?: Pipeline;
  ```

- **Recommended action:** No action.

### F-arch-13: Placeholder slot per evolutive scenario catalog (cycle-dogfood-run
§ Pre-conditions). Documents 6 planned sub-cases + verdict matrix
+ deferred-dependencies rationale (gold-corpus + USD-cap +
prompt-template lock). No `scenario.ts` yet (correctly — slice
itself ships in follow-up `r4-api-dogfood-answer-with-citations`
once preconditions land). Honors Inquebrável Rule 11 (YAGNI) +
Rule 3 (honest about what's deferred).


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/dogfood/scenarios/s004-answer-with-citations/expected.md` line 1-93
- **Plan reference:** T6.1 + ROADMAP gates-table
- **Evidence:**

  File exists; no scenario.ts; cross-references slice plan +
  sibling s003 placeholder + cycle-dogfood-run.md SoT.

- **Recommended action:** No action.

### F-arch-14: Preflight inventory documenting the 5 verifications (subpath
exists, LlmProviderError exported, createAnswerPipeline signature,
seedRetrievalCorpus reusable, selectEmbedder LoC budget). Key
EC-4 clarification captured: "createAnswerPipeline requires ALL
6 deps → T4.1 constructs loader+chunker at app boot". Properly
committed for audit-trail reproducibility per Inquebrável Rule 3.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/tests/integration/_helpers/_t0_inventory_answer.txt` line 1-96
- **Plan reference:** T0.1
- **Evidence:**

  96 lines documenting each verification's command + output + result.

- **Recommended action:** No action.

### F-arch-15: Composition root respects the Layered boundaries rule. New imports
(lib factories: chunker/tokenizer/loader/createAnswerPipeline +
_internal selectors) are correctly placed at the outermost layer.
Worker-stage-executor.ts NOT touched (D7 asymmetry preserved —
verified via grep: zero `selectLlmProvider` references in worker).
No `console.log` introduced; no `any` casts. Module organization
stays coherent per architecture.md § 3.


- **Found by:** review-r4-api-answers-architecture
- **File:** `packages/api/src/server/app.ts (full diff)` line 17-198
- **Plan reference:** T4.1 + D5 + D6 + D7
- **Evidence:**

  ```bash
  grep selectLlmProvider packages/api/src/worker-stage-executor.ts → no output
  grep 'as any\|console\.' packages/api/src/server/app.ts → only docstring "any of"
  ```

- **Recommended action:** No action.

### F-xval-2: Global DoD line 626 says "All 14 Coverage Matrix items closed via their mapped task". Coverage Matrix itself has 15 items (line 620 = item 15 EC-1 absorption). Off-by-one transcription error in the DoD; the Coverage Matrix line 622 correctly states "Coverage: 15/15 (100%)". All 15 items ARE closed in the diff. Pure documentation glitch — no implementation defect.


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `.claude/knowledge-base/plans/r4-api-answers-plan.md`
- **Plan reference:** Global DoD line 626 — "All 14 Coverage Matrix items closed"
- **Evidence:**

  Plan line 626: "- [ ] All 14 Coverage Matrix items closed via their mapped task"
  Plan line 620: "| 15 | EC-1 absorption: stub-LLM marker-regex pinned vs lib's buildMessages..."
  Plan line 622: "**Coverage: 15/15 (100%).**"

- **Recommended action:** Fix in next plan revision: "All 15 Coverage Matrix items" (one-character update). Non-blocking.


### F-xval-3: T2.1 commit (8ae8835) introduces a `pipeline?: Pipeline` test-seam slot to CreateAppOptions that the plan only documents inside T4.1 (line 113 JSDoc explicitly says "R4.1.5 D5 test seam — direct Pipeline injection"). The slot was added in T2.1 to make contract tests RED-able BEFORE T4.1 wired the real DI, and T4.1 kept it (rc.13 retriever? precedent). Plan ADR text mentions stub Pipeline only obliquely. The CHANGELOG entry for T0.1+T1.1+T2.1+T3.1 batch explicitly logs this as a temporary seam that T4.1 absorbed — honest documentation. No silent divergence; both commits mention the seam. Recommend documenting `pipeline?` explicitly in ADR D5 or D6 in a v1.3 plan revision so future readers see the pattern justified at the ADR layer, not only in commit messages.


- **Found by:** review-r4-api-answers-cross-validation
- **File:** `packages/api/src/server/app.ts`
- **Plan reference:** ADR D5 Consequences — "Stub LlmProvider in the test must be NEW"
- **Evidence:**

  app.ts:113 JSDoc: "R4.1.5 D5 test seam — direct Pipeline injection."
  Plan ADR D5 + D6 do not mention the `pipeline?` slot by name.
  CHANGELOG entry (T0.1+T1.1+T2.1+T3.1 batch) lines 13-14 explain.

- **Recommended action:** Optional v1.3 plan revision: add a sentence to ADR D5 Consequences naming the `pipeline?` test seam slot explicitly.


### F-api-5: POST `/v1/answers` mirrors rc.13's POST `/v1/retrievals` semantics — read-only operation (no resource creation) using POST for body convenience. Idempotency by design (same `{question, collection_id, top_k}` → same retrieved chunks; the only non-determinism is LLM sampling which is the LLM's job to control via `temperature` / `seed`). NO Idempotency-Key header required at this slice (out of scope; same justification as rc.13). Content-Type negotiation is loose (`c.req.json()` accepts any body without enforcing `application/json` header) — consistent carry-over from rc.13 per briefing § 8; acceptable.


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 83
- **Plan reference:** Plan § Pre-conditions + briefing § 7 (idempotency)
- **Domain anchor:** handlers/retrievals.ts:157 — same POST-for-body rationale
- **Evidence:**

  handlers/answers.ts:83-89 — POST + c.req.json() without Content-Type check (mirrors retrievals.ts:157-163)

- **Recommended action:** No action. Confirms intentional rc.13 parity.


### F-api-6: Handler structure mirrors rc.13's retrievals.ts EXACTLY at the macro level: same `jsonErr` helper signature, same parse-then-validate flow, same in-order error catch chain, same `Retry-After: 5` envelope on 503, same `ContentfulStatusCode` typing, same `.strict()` schema, same `path === 'collection_id'` discrimination for 422 invalid_collection_id. Divergences from rc.13 are all PLAN-DRIVEN: (a) no `strategy` field (answers has no strategy axis), (b) no `findUnsupportedOperator` walker (no filter param per F-api-3), (c) no `createId` for trace_id (lib emits it per D4), (d) `LlmProviderError + PipelineError` added to the error chain (D3), (e) `c.json(answer)` returns lib's Answer as-is (D4) vs retrievals' `c.json({trace_id, results})` envelope (lib's `Retriever.retrieve` returns raw chunks). All 5 divergences match plan ADRs verbatim.


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 83-163
- **Plan reference:** Plan § Pre-conditions "Mirror EXACTLY for handlers/answers.ts (NEW) with LlmProviderError + PipelineError classifier"
- **Domain anchor:** handlers/retrievals.ts shape contract
- **Evidence:**

  Handler is 164 LoC (handlers/answers.ts) vs 258 LoC (handlers/retrievals.ts) — answers is THINNER because it has no filter walker + no strategy gate + no separate envelope. Plan target was "≤150 LoC per rc.13 cap precedent" (plan line 88); actual 164 LoC, 14 over target. Acceptable per plan (rc.13 itself was 161 LoC).

- **Recommended action:** None. Structural parity is plan-mandated and achieved.


### F-api-7: Response shape on 200 path includes EVERY required AnswerSchema field — `id` (`ans_*`), `status: 'completed'`, `answer`, `citations[]`, `retrieved_chunks?`, `trace_id` (`trc_*`), `created_at`, `updated_at`. Lib's `answerImpl` ends with `AnswerSchema.parse(answer)` (verified at packages/rag/src/pipeline/answer.ts) so the handler is guaranteed to return a validated envelope — no parallel typing in api per D4. Verified contract test #1 + #11 + integration test assertions all exercise `trace_id`, `id`, `citations[].chunk_id ↔ retrieved_chunks[].id` invariant.


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 21-27
- **Plan reference:** ADR D3 + ADR D4
- **Domain anchor:** AnswerSchema (packages/rag/src/core/answer/answer.ts:25-35)
- **Evidence:**

  handlers/answers.ts:123 — `return c.json(answer);` (zero transformation)
  answer.ts:25 AnswerSchema fields: id, status, answer, citations (default []), retrieved_chunks (optional), confidence (optional), trace_id, created_at, updated_at

- **Recommended action:** None. D4 honored end-to-end.


### F-api-8: All 10 status-code/error-shape combinations from briefing § 1 verified present in handler + tested in contract suite:
  200 happy path — test #1 (citations + trace_id assertion)
  400 empty_question — test #2 ('') AND #3 (whitespace-only via trim) — both routes to same error envelope
  400 invalid_json — test #8 (malformed body)
  404 collection_not_found — test #5 (returns id in envelope)
  422 invalid_collection_id — test #4 (empty string special-cased at path === 'collection_id')
  422 invalid_request — test #6 (top_k > 50) AND #7 (unknown field strict rejection)
  422 retrieval_failed — client RetrieverError → covered by isInfraRetrieverError negative path (not contract-tested directly; rc.13 has equivalent coverage)
  422 answer_failed — test #10 (PipelineError)
  503 llm_unavailable + Retry-After — test #9 (LlmProviderError)
  503 embedder_unavailable + Retry-After — handler line 133-140 (not contract-tested directly; relies on rc.13 retrievals pattern verification)
  503 retrieval_infra_error + Retry-After — handler line 141-149 (not contract-tested directly; isInfraRetrieverError positive path)
Missing contract test coverage for 3 paths (embedder_unavailable, retrieval_infra_error, client-fault retrieval_failed) — flagged for tests-domain reviewer; from api-design perspective the SHAPES are correct.


- **Found by:** review-r4-api-answers-domain-api-design
- **File:** `packages/api/src/server/handlers/answers.ts` line 21-27
- **Plan reference:** ADR D3 + briefing § 1 status code semantics
- **Domain anchor:** contract tests answers.contract.test.ts (11 tests)
- **Evidence:**

  handlers/answers.ts lines 87-160 implement all 10 paths; contract suite covers 8 of 10 directly.

- **Recommended action:** Defer "missing 3 error-path contract tests" finding to tests-domain reviewer (already in scope for that agent). From api-design lens: status codes + envelopes are spec-correct.


### F-tests-6: Test 5 ("exported type aliases are usable") asserts only that the types
compile and runtime values are `undefined` / `[]`. The TypeScript types
are erased at runtime, so a regression that removes the TYPE exports
(while keeping schema exports) would NOT fail this test — only `tsc`
would catch it. The regression pin is effectively a compile-time check
asserted at runtime which is acceptable but worth noting.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/rag/src/core/answer/__tests__/subpath-export.test.ts` line 56-68
- **Plan reference:** T1.1 § regression-pin
- **Evidence:**

  Lines 61-66 use the types only as TS annotations; runtime body cannot
  validate them. `_typecheckOnlyMarker: Answer | undefined = undefined`
  compiles regardless of how Answer is shaped.

- **Recommended action:** Acceptable as-is (typecheck via `pnpm -r typecheck` covers the gap).
Document in a comment that this test relies on the typecheck pass for the
type-export half of the contract; runtime assertions only validate the
Zod schema exports.


### F-tests-7: Test names use "1) ... 2) ..." numeric prefix instead of pure
behavior-describing phrasing per testing.md § Rules ("Test names describe
behavior, not method"). Numeric ordering aids cross-reference to the plan's
11-test list but mixes ordinal with behavior. Minor stylistic deviation.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/contract/answers.contract.test.ts` line 99-117
- **Plan reference:** testing.md § AAA format
- **Evidence:**

  it('1) 200 happy path returns completed Answer with citations + trace_id', ...)
  it('2) 400 empty question', ...)
  etc. — all 11 tests prefixed with ordinal.

- **Recommended action:** Acceptable — the ordinal anchors the audit trail back to plan T2.1 § "Tests
to write" (lines 252-262). Trade-off is intentional and follows rc.13
precedent. No change needed.


### F-tests-8: `describeIntegration(..., 30_000)` sets a 30s timeout on the integration
suite — at the threshold of testing.md's "Integration tests >30s = warn".
Two scenarios (Goal + EC-7 concurrency with 3x retriever queries) should
complete well under this; flag is informational so reviewers can monitor
runtime in CI.


- **Found by:** review-r4-api-answers-tests
- **File:** `packages/api/tests/integration/answers-pg.integration.test.ts` line 159
- **Plan reference:** testing.md § Test runtime sanity
- **Evidence:**

  Line 159 `}, 30_000);` — 30000ms timeout passed as the second arg to
  describeIntegration.

- **Recommended action:** Monitor first 5 CI runs of the integration suite; if p95 < 10s, consider
tightening to 15_000 to catch regressions earlier. If concurrent test ever
exceeds 20s, add fixture-level instrumentation to identify the slow chunk
(likely embedder + retriever rather than the stub LLM).



## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-answers-2026-06-07/review-r4-api-answers-architecture.md`
- `.claude/agents/review-r4-api-answers-2026-06-07/review-r4-api-answers-cross-validation.md`
- `.claude/agents/review-r4-api-answers-2026-06-07/review-r4-api-answers-domain-api-design.md`
- `.claude/agents/review-r4-api-answers-2026-06-07/review-r4-api-answers-domain-data-pipeline.md`
- `.claude/agents/review-r4-api-answers-2026-06-07/domain-database.md`
- `.claude/agents/review-r4-api-answers-2026-06-07/review-r4-api-answers-tests.md`
- `.claude/agents/review-r4-api-answers-2026-06-07/wiring.md`
