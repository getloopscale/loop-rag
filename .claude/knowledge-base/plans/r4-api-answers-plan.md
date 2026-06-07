# Plan: r4-api-answers — `POST /v1/answers` (full-RAG MVP)

> **Version 1.2** — bumped 2026-06-07 to satisfy the new pre-loop hard gate `check_tdd_shape.py` (added to `cycle-implement.md § Hard gates (pre-loop, at Step 2)` THIS DAY): every task's `#### TDD` section now carries an executable assertion-shape snippet (`expect(...).toBe(...)` / `test_<behavior>`). Snippets are illustrative — they describe the shape the TDD phase MUST produce, not the final implementation. NO scope change, NO ADR change, NO Goal change. v1.1 absorbed MUST FIX EC-1 from `/edge-case-plan`; v1.0 implements `POST /v1/answers` in `@usetheo/rag-api` exposing R1.5's `pipeline.answer` over HTTP via Hono + Zod, mirroring rc.13 retrievals slice patterns end-to-end. MVP is non-streaming; streaming SSE deferred to R4.1.5.x. LLM provider injected via new `createApp({llmProvider?})` DI seam with selectLlmProvider helper extracted to `_internal/`. Zero net-new dependencies — reuses `@usetheo/rag/pipeline` + `@usetheo/rag/llm-providers` + `@usetheo/rag/contract/answer`.

## Goal

> "Enable `@usetheo/rag-api` callers to POST a question against a pre-seeded vector corpus and receive a structured RAG answer with citations so that `response.answer` is non-empty AND `response.citations.length >= 1` AND `response.citations[0].chunk_id === retrieved_chunks[0].id`, measured by the new integration test `packages/api/tests/integration/answers-pg.integration.test.ts` returning GREEN against real pgvector at `THEORAG_PG_URI` with a deterministic stub LlmProvider that injects the top-1 retrieved chunk's short-id into its echoed response."

## Context

This slice is the next R4.1 fatia after `r4-api-retrievals` released as `v0.0.0-rc.13` (2026-06-07). Per [`packages/api/ROADMAP.md § R4.1.5`](../../../packages/api/ROADMAP.md) and [`CLAUDE.md § Fase 4`](../../../CLAUDE.md), R4.1.5 is the first consumer of the lib's `pipeline.answer` end-to-end orchestrator that has been DONE since R1.5/rc.8 (`packages/rag/src/pipeline/answer.ts` — composes `queryImpl → buildMessages → llmProvider.generate → extractCitations` returning an `Answer` validated by `AnswerSchema` at `packages/rag/src/core/answer/answer.ts:25-35`).

### Inputs consumed

- **Blueprint v1.0**: `.claude/knowledge-base/discoveries/blueprints/r4-api-answers-blueprint.md` (`/discover-confidence` verdict **SHIPPABLE_WITH_CAVEATS 89**, commit `6265380`). 7 ADRs (D1-D7) and 7 recommendations consumed verbatim. Soft cap `soft_floor_citation_density_low` is acknowledged — does not block plan synthesis.
- **R4.1.4 retrievals precedent** (DONE rc.13): `packages/api/src/server/handlers/retrievals.ts` handler shape + `packages/api/tests/integration/retrievals-pg.integration.test.ts` integration test pattern (`setupCleanDb({beforeEach, afterAll})` + stub embedder + real pgvector via `THEORAG_PG_URI`). Mirror exactly.
- **R1.5 `pipeline.answer`** (DONE rc.8): `packages/rag/src/pipeline/answer.ts:answerImpl(deps, question, opts)` returns `Promise<Answer>`; signature already covers our needs — NO LIB CHANGES.
- **R1.5 LlmProvider DIP** (DONE rc.8): `LlmProvider` + `createStubLlmProvider` + `createOpenAILlmProvider` at `packages/rag/src/llm-providers/`. Stub is deterministic per R1.5 EC-4.
- **rc.13 selectEmbedder extraction precedent**: `packages/api/src/server/_internal/embedder-selection.ts` (12 LoC, F-xval-2 absorption). MIRROR this exactly for the new `selectLlmProvider`.

### Project rules consulted (Step 0)

- `.claude/rules/architecture.md § 2 (DIP)` — handler depends on `LlmProvider` interface, NOT on a concrete provider. Lib provides the interface; api consumes via DI through `createApp`.
- `.claude/rules/architecture.md § Module hygiene` — every NEW file ≤ 500 LoC (default; no project-specific override).
- `.claude/rules/testing.md § 2 Pyramid` — contract tests with stub LlmProvider (deterministic); integration test against real pgvector + stub LlmProvider (cheap, reproducible); real-OpenAI smoke is dogfood territory (s004 placeholder per ROADMAP gates table).
- `.claude/rules/code-quality-golden-rule.md` — every new public export (`registerAnswersRoutes`) needs wiring triad (caller + integration test + runtime metric DEFERRED — same ADR as rc.13 D6).
- `.claude/rules/plan-confidence-golden-rule.md` — Coverage Matrix 100%; ADR alternatives mandatory; no fabricated citations.
- **Unbreakable Rule 9 (Não Reinvente)** — reuse `pipeline.answer` from lib; NO RAG orchestration reimpl in api (blueprint D2).
- **Unbreakable Rule 11 (YAGNI)** — no streaming (R4.1.5.x); no Anthropic provider (lib R1.5.x); no multi-turn conversation state; no agent loop.
- **rc.13 fix-iteration lessons** — handler MUST reuse lib schemas (`AnswerSchema`, `CitationSchema`), MUST classify errors (LlmProviderError → 503 + Retry-After), MUST stay within LoC cap, MUST not invent parallel typing.

### Codebase signal verified

| File | Today | This slice |
|---|---|---|
| `packages/api/src/server/app.ts` | `createApp({pool?, embedder?, retriever?, collectionsRepository?, queue?, ...})` per rc.13. Registers retrievals routes. | Adds `llmProvider?: LlmProvider` slot + `registerAnswersRoutes(app, deps)` invocation. |
| `packages/api/src/server/handlers/retrievals.ts` | rc.13 reference — `MetadataFilterSchema` reuse, `EmbedderError → 503`, `RetrieverError` classifier, `ContentfulStatusCode`, trace_id via cuid2 | Mirror EXACTLY for `handlers/answers.ts` (NEW) with `LlmProviderError` + `PipelineError` classifier. |
| `packages/api/src/server/_internal/embedder-selection.ts` | rc.13 NEW — `selectEmbedder({explicit?, env?}): Embedder` ≤30 LoC | Mirror for `_internal/llm-provider-selection.ts` (NEW) `selectLlmProvider({explicit?, env?}): LlmProvider`. |
| `packages/rag/src/pipeline/answer.ts` | `answerImpl(deps, question, opts): Promise<Answer>` — DONE rc.8 | Unchanged. Imported as-is via `@usetheo/rag/pipeline`. |
| `packages/rag/src/core/answer/answer.ts` | `AnswerSchema`, `CitationSchema`, `Answer`, `Citation`, `ConfidenceSchema` — DONE rc.8 | Unchanged. Imported via `@usetheo/rag/contract/answer` (verify subpath exists in package.json exports). |
| `packages/api/tests/integration/_helpers/db.ts` | `setupCleanDb` + `getPool` | Reused. |
| `packages/api/tests/integration/_helpers/seed-corpus.ts` | rc.13 NEW — `seedRetrievalCorpus(pool)` seeds 5 docs via `pipeline.ingest` | Reused as-is for the integration test corpus. |

### Out-of-scope (other backlog slices)

- Streaming SSE — R4.1.5.x (depends on R3.3 lib streaming).
- Multi-turn conversation state — separate `r4-api-conversations` slice (post-R4.1.7).
- Agent loops — TheoKit territory, not TheoRag (CLAUDE.md positioning).
- Anthropic provider — lib R1.5.x; we keep openai-only at this slice.
- Live-OpenAI smoke test — dogfood s004 placeholder reserves the slot.
- Filter param in answer request — defer to a follow-up; question-only MVP keeps the contract minimal.
- Persistent storage of answers (table `answers`) — out of scope; answer is request-scoped only at this slice.

## Objective

The Goal SMART decomposes into these sub-goals:

- [ ] POST `/v1/answers` accepts `{collection_id, question, top_k?}` with lib schema reuse (D4)
- [ ] Handler delegates to `pipeline.answer` via `createAnswerPipeline` factory — ZERO RAG orchestration in api (D2)
- [ ] `createApp({llmProvider?})` DI slot present + `selectLlmProvider` extracted to `_internal/` ≤30 LoC (D6)
- [ ] Error mapping: `LlmProviderError → 503 llm_unavailable` + `Retry-After`; `PipelineError → 422 answer_failed`; `RetrieverError` reuses rc.13 classification (D3)
- [ ] Response shape matches `AnswerSchema` — `{id, status: 'completed', answer, citations[], retrieved_chunks, trace_id, ...}` (D4)
- [ ] Integration test asserts `answer` non-empty + `citations.length >= 1` + `citations[0].chunk_id === retrieved_chunks[0].id` against real pgvector with deterministic stub LLM (D5)
- [ ] s004 dogfood scenario placeholder reserves the slot per evolutive scenario catalog convention

## ADRs

The 7 ADRs are inherited verbatim from the blueprint `.claude/knowledge-base/discoveries/blueprints/r4-api-answers-blueprint.md § ADRs` and re-stated here for plan-confidence visibility.

### D1 — Single Zod object body (NOT R2R's multi-Body)

**Decision:** Request body = single Zod object `AnswerRequestSchema.strict()` mirroring rc.13's `RetrievalRequestSchema`. NOT R2R's per-param `Body(...)` idiom.

**Rationale:** Hono+Zod's idiom is single-object validation. rc.13 consistency matters more than 1:1 R2R mimicry. Citations: `.claude/rules/architecture.md` (DIP — handler depends on schema, not on FastAPI's Body() decorator).

**Alternatives rejected:** (a) R2R-style multi-param Body — breaks rc.13 consistency; harder to evolve schema atomically. (b) Inventing a request schema in the api package — violates Rule 9 + rc.13 F-api-2 lesson (parallel schema regression).

**Consequences:** Tight coupling to lib's `pipeline.answer` signature (acceptable — they're the same project). Future filter support requires schema extension via `.extend()`.

### D2 — Reuse `pipeline.answer` — zero RAG orchestration in api

**Decision:** Handler calls `await pipeline.answer(question, opts)` via `createAnswerPipeline({pool, loader, chunker, embedder, retriever, llmProvider})`. No marker injection, no LLM call, no citation extraction in api.

**Rationale:** Unbreakable Rule 9 (Não Reinvente). The lib's `pipeline.answer` is DONE since rc.8 (`packages/rag/src/pipeline/answer.ts`) and already handles all RAG steps + citation extraction (per R1.5 ADR D3 marker format `[shortId]` cuid2 7-8 char suffix).

**Alternatives rejected:** (a) Custom answer flow in api — direct violation of Rule 9. (b) Use raw `query` + `llmProvider.generate` separately in handler — re-implements `answerImpl` logic; defeats lib's purpose.

**Consequences:** Handler stays thin (target ≤150 LoC per rc.13 cap precedent). All future RAG improvements (rerank, hybrid, streaming) propagate via lib upgrades — no api re-work.

### D3 — Error classification mirrors rc.13 retrievals taxonomy

**Decision:** Handler catches in order: `LlmProviderError → 503 llm_unavailable + Retry-After: 5`, `PipelineError → 422 answer_failed`, `RetrieverError` (infra: dim-mismatch / ScoredChunk parse) → `503 retrieval_infra_error + Retry-After: 5`, `RetrieverError` (client) → `422 retrieval_failed`, `EmbedderError → 503 embedder_unavailable + Retry-After: 5`. Everything else re-thrown.

**Rationale:** rc.13 retrievals slice established this taxonomy + envelope `{error: snake_case, detail?}`. Reusing it = zero new error contract surface for consumers. Inquebrável Rule 8 (typed errors + fail-clear).

**Alternatives rejected:** (a) Single generic `{error: 'answer_failed'}` envelope — loses operator-actionable distinction between transient (503) vs permanent (422). (b) R2RException-style typed exceptions — Hono doesn't have FastAPI's exception-handler pattern; envelope-based is cleaner.

**Consequences:** New error codes added (`llm_unavailable`, `answer_failed`) — must be documented in CHANGELOG. `Retry-After: 5` value is hardcoded (acknowledged in rc.13 F-api-9 LOW); future rationalization is a cross-slice concern, not this slice's problem.

### D4 — Lib schema reuse for response (`AnswerSchema` + `CitationSchema`)

**Decision:** Handler returns Zod-parsed `AnswerSchema` instance — `{id: 'ans_*', status: 'completed', answer, citations[], retrieved_chunks, trace_id: 'trc_*', created_at, updated_at}`. NO parallel typing in api.

**Rationale:** rc.13 fix-iteration absorbed F-api-2 explicitly: handlers MUST reuse lib's schemas. The lib already validates the `Answer` at the `answerImpl` boundary via `AnswerSchema.parse(answer)` (`packages/rag/src/pipeline/answer.ts` final line). Handler can return the validated object directly.

**Alternatives rejected:** Inventing `AnswerResponseSchema` in api — F-api-2 regression.

**Consequences:** Subpath export `@usetheo/rag/contract/answer` MUST exist (verify in T0.1). If not, T1.1 adds it.

### D5 — Integration test: stub LlmProvider + real pgvector + deterministic citation assertion

**Decision:** New `packages/api/tests/integration/answers-pg.integration.test.ts` — reuses rc.13 `seedRetrievalCorpus(pool)` to seed 5 chunks, then injects a deterministic stub LlmProvider whose `generate(messages)` returns text containing the marker `[<top-1-shortId>]` where shortId = last 7 chars of the top-1 retrieved chunk's id. Assertion: `body.answer` non-empty, `body.citations.length >= 1`, `body.citations[0].chunk_id === body.retrieved_chunks[0].id`.

**Rationale:** Blueprint D5 — stub LLM + real pgvector is the cost-effective midpoint. LlamaIndex MockLLM-only is unit-shaped (doesn't exercise HTTP boundary); R2R live-LLM is too expensive for CI. EC-3 (LLM rate-limit) absorbed via separate contract test using throw-stub.

**Alternatives rejected:** (a) Real OpenAI in CI — cost + flakiness (R2R does this; we deliberately don't). (b) Pure unit tests only — insufficient (F-tests-1 lesson from rc.13).

**Consequences:** Stub LlmProvider in the test must be NEW (rc.13 created stub embedder only). Lib's `createStubLlmProvider` exists but returns generic text — we need a test-local variant that injects a SPECIFIC marker based on input messages, NOT a lib change. Lib's stub stays as-is.

### D6 — `selectLlmProvider` extracted to `_internal/llm-provider-selection.ts`

**Decision:** Create `packages/api/src/server/_internal/llm-provider-selection.ts` (≤30 LoC) implementing `selectLlmProvider({explicit?, env?}): LlmProvider`. Selection rule: explicit > OpenAI when `OPENAI_API_KEY` set > stub. `createApp({llmProvider?})` adds 1 new option slot. Worker does NOT consume this helper (D7).

**Rationale:** Direct mirror of rc.13's `selectEmbedder` extraction (F-xval-2 absorption). One consistent pattern across all DI seams in the api layer. ≤30 LoC honors rc.13 precedent budget.

**Alternatives rejected:** (a) Inline selection in `createApp` — repeats F-xval-2 mistake rc.13 fixed. (b) Add to existing `embedder-selection.ts` — violates SRP (different concerns).

**Consequences:** New file `_internal/llm-provider-selection.ts`. Tests inject explicit stub via `createApp({llmProvider: stub})`.

### D7 — Worker does NOT need LlmProvider

**Decision:** `buildDefaultStageExecutor` (`packages/api/src/worker-stage-executor.ts`) does NOT import `selectLlmProvider`. Worker is ingest-only (parse → chunk → embed → store).

**Rationale:** YAGNI — adding LLM to worker would only matter for pre-generating answers (out of scope; not on roadmap). Worker's surface stays minimal.

**Alternatives rejected:** Symmetric embedder+llm wiring in worker — premature; violates Rule 11.

**Consequences:** Asymmetry between handler (uses both selectEmbedder + selectLlmProvider) and worker (uses only selectEmbedder). Documented in `_internal/llm-provider-selection.ts` docblock.

## Dependency Graph

```
T0.1 (preflight inventory) — blocks ALL subsequent
  ↓
T1.1 (lib subpath verify — may be no-op) ──┐
                                            │
T2.1 (api Zod schema + contract tests RED) ─┤
  ↓                                          │
T3.1 (api handler GREEN) ───────────────────┤
  ↓                                          │
T4.1 (createApp DI slot + selectLlmProvider) │
  ↓                                          │
T5.1 (integration test — THE Goal gate) ────┘
  ↓
T6.1 (close-out: ROADMAP + CHANGELOG + s004 placeholder)
  ↓
Final Phase: Integration Validation
```

T2.1 can parallelize with T1.1 once T0.1 inventory confirms lib subpath. T3.1 + T4.1 typically land together (rc.13 precedent — T2.1+T3.1+T4.1 fused in commit 4f0e53a).

## Phases

### T0.1 — Preflight inventory: lib subpath + reusable helpers

**Goal:** Confirm zero lib changes needed (pipeline.answer + Answer schema already DONE) + identify which rc.13 helpers can be reused as-is.

#### Files to edit

- `packages/api/tests/integration/_helpers/_t0_inventory_answer.txt` (NEW) — text inventory documenting the verifications below.

#### Deep file dependency analysis

Verify:
1. `packages/rag/package.json` exports `./contract/answer` subpath. If not, lib needs a 1-line addition (NOT counted as net-new dep, just a subpath registration).
2. `packages/rag/src/llm-providers/types.ts` exports `LlmProviderError` (it does per inventory — confirm).
3. `packages/rag/src/pipeline/index.ts` exports `createAnswerPipeline` (factory used by lib's pipeline.answer). Confirm signature accepts `{pool, loader, chunker, embedder, retriever, llmProvider}` — same shape rc.13's seed-corpus.ts uses.
4. `packages/api/tests/integration/_helpers/seed-corpus.ts` reusable as-is — confirm it doesn't bake in the test seed text; just returns `{collection_id, doc_ids, texts}` which the answer test can re-use.
5. `packages/api/src/server/_internal/embedder-selection.ts` LoC count (must remain ≤30 after we add the sibling file).

#### TDD

This task is verification-only — no new production code, no new test files. The existing test surface is the regression baseline. **Verification assertion shape (executable check rather than test)**:

```bash
# RED: test_t01_subpath_export_resolvable — pre-edit, MUST exit 0
node -e "import('@usetheo/rag/contract/answer').then(m => { if (!m.AnswerSchema) process.exit(1); console.log('OK'); })"
# expect(exitCode).toBe(0)  — if non-zero, T1.1 must add the subpath
```

The inventory file records the actual output of this command (and the 4 sibling verifications) so the audit trail is reproducible. Existing tests must still pass after the inventory commit:

```bash
expect(pnpm -r typecheck exit).toBe(0)
expect(pnpm --filter @usetheo/rag-api test exit).toBe(0)
```

#### Acceptance Criteria

- [ ] Inventory file documents YES/NO for each of the 5 verifications above
- [ ] If lib subpath missing, T1.1 has explicit task to add it; otherwise T1.1 is NO-OP

#### DoD

- [ ] Inventory file committed
- [ ] No code changes in this task (pure verification)

### T1.1 — Lib subpath verification (NO-OP if already exists)

**Goal:** Ensure `@usetheo/rag/contract/answer` resolves; add subpath if missing.

#### Files to edit

- `packages/rag/package.json` (UPDATE only if subpath missing) — add `./contract/answer` to `exports`.

#### Deep file dependency analysis

Lib subpath conventions (per CLAUDE.md "each domain dir → UM subpath público"): every `packages/rag/src/core/{X}/index.ts` has a corresponding `./contract/{X}` subpath in package.json. The answer domain at `packages/rag/src/core/answer/index.ts` exports `AnswerSchema`, `CitationSchema`, `Answer`, `Citation`, `ConfidenceSchema`. If `./contract/answer` subpath is missing, this prevents the api from importing the schemas.

#### TDD

- **RED**: NEW unit test at `packages/rag/tests/contract/answer-subpath.test.ts` — `import { AnswerSchema } from '@usetheo/rag/contract/answer'` then `expect(AnswerSchema).toBeDefined()`. Run + confirm import error if subpath missing.
- **GREEN**: add subpath in `package.json`; test passes.
- **REFACTOR**: none.

If subpath ALREADY exists, T1.1 reduces to writing the test (regression pin) + GREEN immediately.

#### Acceptance Criteria

- [ ] `import { AnswerSchema, CitationSchema, Answer, Citation } from '@usetheo/rag/contract/answer'` works from api package
- [ ] Subpath test GREEN

#### DoD

- [ ] `pnpm --filter @usetheo/rag test` GREEN
- [ ] `pnpm -r typecheck` clean

### T2.1 — API Zod schema + 11 contract tests RED

**Goal:** Write `AnswerRequestSchema` (single object per D1) + 11 contract tests covering happy path + error paths + edge cases.

#### Files to edit

- `packages/api/tests/contract/answers.contract.test.ts` (NEW, ~250 LoC) — 11 contract tests
- `packages/api/src/server/handlers/answers.ts` (NEW stub) — exports `registerAnswersRoutes` returning `app.post('/v1/answers', () => 501)` placeholder so tests RED then GREEN with T3.1

#### Deep file dependency analysis

Test seam: in-memory CollectionsRepository + stub Retriever (returns deterministic ScoredChunks) + stub LlmProvider (returns deterministic text WITH or WITHOUT marker based on test case). Mirror rc.13's `retrievals.contract.test.ts:makeStubRetriever`. The stub LlmProvider needs a test-local helper `makeStubLlm({textTemplate, throwOn})` that returns `LlmResponse` synchronously.

Tests to write (mirroring rc.13's 15-test pattern):
1. **200 happy path** — `{collection_id, question, top_k: 5}` → 200 + `{id, status: 'completed', answer, citations, retrieved_chunks, trace_id}` with `trace_id` matching `/^trc_[a-z0-9]+$/`
2. **400 empty question** — `question: ''` → 400 `empty_question`
3. **400 whitespace question** — `question: '   \n\t  '` → 400 `empty_question`
4. **422 invalid_collection_id** — `collection_id: ''` → 422 `invalid_collection_id`
5. **404 collection_not_found** — non-existent collection → 404
6. **422 invalid_request (top_k > 50)** — `top_k: 51` → 422 with `path: 'top_k'`
7. **422 invalid_request (strict-key rejection)** — extra top-level key → 422
8. **400 invalid_json** — malformed body → 400 `invalid_json`
9. **503 llm_unavailable** — stub LlmProvider throws `LlmProviderError` → 503 + `Retry-After: 5` + `error: 'llm_unavailable'`
10. **422 answer_failed** — stub throws generic `PipelineError` → 422 `answer_failed`
11. **citations top-1 chunk_id match** — stub LLM injects marker for top-1 chunk; assert `body.citations[0].chunk_id === body.retrieved_chunks[0].id`

#### TDD

- **RED**: 11 tests written; all FAIL because handler stub returns 501. Test shape mandatory (Arrange-Act-Assert):

  ```typescript
  // RED: test_post_answers_happy_path_returns_completed_status
  // Given a seeded collection + stub LLM that echoes [shortId]
  // When POST /v1/answers with {question, collection_id}
  // Then response has status 200 + body.status === 'completed' + body.answer non-empty
  it('1) 200 happy path returns completed Answer with citations', async () => {
    const res = await app.request('/v1/answers', { method: 'POST', body: JSON.stringify({...}) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('completed');
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
  });

  // RED: test_post_answers_empty_question_returns_400
  it('4) 400 empty question', async () => {
    const res = await app.request('/v1/answers', { method: 'POST', body: JSON.stringify({question: '', collection_id}) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('empty_question');
  });
  ```

  Pattern repeats for the other 9 tests (cf. rc.13 retrievals contract suite).

- Run `pnpm --filter @usetheo/rag-api test` and confirm 11 NEW failures.
- **GREEN**: T3.1 implements the handler — tests turn green there.

#### Acceptance Criteria

- [ ] 11 NEW contract tests RED (fail with the handler stub)
- [ ] Test file ≤ 300 LoC (handler is separate)
- [ ] All tests use AAA / Given-When-Then format (Inquebrável Rule 7)
- [ ] Each test name describes BEHAVIOR (not method)

#### DoD

- [ ] Tests run + 11 NEW failures observed
- [ ] No production code beyond the handler stub
- [ ] Lint + typecheck clean

### T3.1 — API handler GREEN

**Goal:** Implement `handlers/answers.ts` so T2.1's 11 tests turn GREEN.

#### Files to edit

- `packages/api/src/server/handlers/answers.ts` (REWRITE, ~140 LoC target — under rc.13's 161 LoC budget mistake; if over, justify per Inquebrável Rule 3)

#### Deep file dependency analysis

Handler imports:
- `AnswerSchema`, `CitationSchema` from `@usetheo/rag/contract/answer` (via T1.1)
- `LlmProviderError` from `@usetheo/rag/llm-providers`
- `RetrieverError` from `@usetheo/rag/retrievers`
- `EmbedderError` from `@usetheo/rag/embedders`
- `PipelineError` from `@usetheo/rag/pipeline`
- `createAnswerPipeline` from `@usetheo/rag/pipeline`
- `createId` from `@paralleldrive/cuid2` (handler does NOT generate trace_id — lib's `answerImpl` does; handler returns lib's Answer as-is per D4)
- `ContentfulStatusCode` from `hono/utils/http-status`
- `MetadataFilterSchema`, `RetrievalStrategySchema` from `@usetheo/rag/contract/retrieval` (for future filter param; NOT used in MVP)

Handler delegation:
```typescript
const pipeline = createAnswerPipeline({
  pool, loader, chunker, embedder, retriever, llmProvider,
});
const answer = await pipeline.answer(req.question, {
  top_k: req.top_k,
  collection: req.collection_id,
});
return c.json(answer);  // already AnswerSchema-validated by lib
```

Wait — `pipeline.answer(question, opts)` signature takes `AnswerOptions` which includes `top_k`/`collection`/`model`/`temperature`/`maxTokens`/`signal`. Handler maps `req.collection_id` → `opts.collection` (lib field name). 

For dependencies needed by `createAnswerPipeline`: in the handler we DON'T construct a pipeline per-request. Instead, `createApp` constructs the pipeline ONCE at boot (mirroring how rc.13 constructs the retriever once). T4.1 covers this wiring.

Error catch order (top-to-bottom): `LlmProviderError → 503` → `EmbedderError → 503` → `RetrieverError` classifier (rc.13 reuse) → `PipelineError → 422` → re-throw.

#### TDD

- **GREEN**: handler implementation makes all 11 T2.1 tests pass. Test-driven invariants:
  ```typescript
  // RED was test_post_answers_happy_path_returns_completed_status (T2.1)
  // GREEN: handler delegates to pipeline.answer; assertion shape:
  expect(res.status).toBe(200);
  expect(body.id).toMatch(/^ans_/);
  expect(body.trace_id).toMatch(/^trc_/);
  expect(body.citations[0].chunk_id).toBe(body.retrieved_chunks[0].id);
  ```
- **REFACTOR**: extract error classifier helper if branch count > 5; otherwise inline. Refactor invariant:
  ```typescript
  expect(pnpm --filter @usetheo/rag-api test exit).toBe(0);  // all 11 tests still green
  expect(handler-loc-non-comment).toBeLessThanOrEqual(150);
  ```

#### Acceptance Criteria

- [ ] All 11 T2.1 tests GREEN
- [ ] Handler ≤ 150 LoC non-comment (honor rc.13 cap target; if over, explicit Inquebrável Rule 3 acknowledgment in commit)
- [ ] No SQL, no embedder call, no LLM call in handler (D2 — Rule 9)
- [ ] All error branches typed (no `as any` / `as unknown` outside of one documented spot)

#### DoD

- [ ] `pnpm --filter @usetheo/rag-api test` GREEN
- [ ] `pnpm -r typecheck` clean
- [ ] `pnpm -r lint` clean

### T4.1 — `createApp({llmProvider?})` slot + `_internal/llm-provider-selection.ts` extraction

**Goal:** Wire the new DI seam; pipeline construction happens in `createApp` (not per-request); selectLlmProvider helper mirrors selectEmbedder pattern.

#### Files to edit

- `packages/api/src/server/_internal/llm-provider-selection.ts` (NEW, ≤30 LoC) — `selectLlmProvider({explicit?, env?}): LlmProvider`
- `packages/api/src/server/app.ts` (UPDATE) — add `llmProvider?: LlmProvider` to `CreateAppOptions`; wire `createAnswerPipeline(...)` once when both `pool` + `llmProvider` resolvable; register answers route only when pipeline resolvable

#### Deep file dependency analysis

`app.ts` already constructs the retriever once when `pool` is present (rc.13 pattern, line ~128). Mirror this for the answer pipeline:

```typescript
const llmProvider = selectLlmProvider(
  options.llmProvider !== undefined ? { explicit: options.llmProvider } : {},
);
const answerPipeline = (options.pool !== undefined && retriever !== undefined)
  ? createAnswerPipeline({ pool: options.pool, loader, chunker, embedder, retriever, llmProvider })
  : undefined;
if (answerPipeline !== undefined) {
  registerAnswersRoutes(app, { collectionsRepo, pipeline: answerPipeline });
}
```

Where `loader` + `chunker` + `embedder` come from the same singletons we already construct (or pass them through from a shared helper). NOTE: `createAnswerPipeline` requires ALL stages — even though `pipeline.answer` only uses `query` + LLM internally, the factory shape requires the full set. This means we need to construct loader + chunker at app boot — a NEW dependency for app.ts that wasn't there before. Options:
- (a) Construct lightweight defaults inline in app.ts
- (b) Reuse the existing test-helper `seed-corpus.ts` factory pattern
- (c) Accept extras via CreateAppOptions
- (d) Pass `undefined`/`null` for stages we don't use (verify lib accepts this)

T0.1 should verify whether `createAnswerPipeline` requires all stages OR allows partial construction for answer-only use. If it requires all, option (a) is the path — construct `createTxtLoader()` + `createRecursiveCharacterChunker({tokenizer: createTiktokenTokenizer()})` inline. These are already used by `worker-stage-executor.ts`, so the pattern is established.

#### TDD

- **RED**: T2.1's tests USE `createApp({...})` and expect the answers endpoint to be registered. Two new dedicated unit tests pin the DI wiring:

  ```typescript
  // RED: test_select_llm_provider_explicit_wins
  it('selectLlmProvider({explicit: stub}) returns stub regardless of OPENAI_API_KEY', () => {
    const stub = createStubLlmProvider();
    const picked = selectLlmProvider({ explicit: stub, env: { OPENAI_API_KEY: 'sk-anything' } });
    expect(picked).toBe(stub);
  });

  // RED: test_create_app_registers_answers_route_when_llm_provider_resolvable
  it('createApp({llmProvider}) registers POST /v1/answers', async () => {
    const app = createApp({ pool, llmProvider: createStubLlmProvider() });
    const res = await app.request('/v1/answers', { method: 'POST', body: '{}' });
    expect(res.status).not.toBe(404);
  });
  ```

- **GREEN**: app.ts wiring registers the route when DI is satisfied.
- **REFACTOR**: extract loader + chunker construction to a helper if used twice (rule of 3 not met yet — defer).

#### Acceptance Criteria

- [ ] `_internal/llm-provider-selection.ts` ≤ 30 LoC non-comment
- [ ] `CreateAppOptions.llmProvider?: LlmProvider` slot present + documented in JSDoc
- [ ] Tests can inject stub LlmProvider via `createApp({llmProvider: stub})`
- [ ] When `llmProvider` absent AND no `OPENAI_API_KEY`, app falls back to `createStubLlmProvider` (default behavior)

#### DoD

- [ ] All T2.1 tests pass post-wiring
- [ ] `pnpm -r typecheck` clean
- [ ] `pnpm -r lint` clean

### T5.1 — Integration test (THE Goal SMART gate)

**Goal:** Real-pgvector + stub-LLM integration test that GREEN-validates the Goal SMART contract.

#### Files to edit

- `packages/api/tests/integration/answers-pg.integration.test.ts` (NEW, ~80 LoC) — 2 tests:
  - **THE Goal gate**: 5 chunks seeded via `seedRetrievalCorpus`; stub LlmProvider injects `[<top-1-shortId>]` marker; POST → 200 + `body.answer` non-empty + `body.citations.length >= 1` + `body.citations[0].chunk_id === body.retrieved_chunks[0].id`
  - **EC-7-style concurrency**: `Promise.all(3)` answers on same collection — all return 200 with same shape

#### Deep file dependency analysis

**EC-1 absorption (MUST FIX from /edge-case-plan)**: BEFORE the stub LlmProvider is constructed, the test MUST verify the lib's `buildMessages(question, chunks)` from `packages/rag/src/pipeline/answer.ts` actually embeds `[shortId]` markers (7-8 char cuid2 suffix) in the LAST user message. If the prompt format ever changes (e.g., to system message or different marker), the stub's regex silently mismatches and the Goal SMART assertion fails non-deterministically. The test pins this via an explicit `expect(messages[messages.length - 1].content).toMatch(/\[[a-z0-9_]{7,8}\]/i)` assertion in a capturing wrapper around the stub's `generate(messages)` BEFORE the citation assertion fires. This protects the slice from silent lib-drift regression.

Stub LlmProvider construction in the test: needs access to the retrieved chunks BEFORE calling LLM. Options:
- (a) Two-phase: pre-call retriever once to get top-1 chunk id, then construct a stub that always echoes that marker. NOT realistic — locks the test to a specific answer.
- (b) Stub LlmProvider's `generate(messages)` parses the LAST user message looking for "Source N: ..." prefixes (LlamaIndex-style) OR our `[shortId]` markers in the context (our format). Stub injects the FIRST short-id it finds in the prompt → echoes it back in the response.

Option (b) is more realistic + tests the prompt construction. The lib's `buildMessages(question, chunks)` (from `packages/rag/src/pipeline/answer.ts`) injects markers into the prompt; stub parses them out + echoes.

Stub pseudocode:
```typescript
function makeMarkerEchoStubLlm(): LlmProvider {
  return {
    generate: async (messages) => {
      const lastMsg = messages[messages.length - 1].content;
      const markerMatch = lastMsg.match(/\[([a-z0-9_]{7,8})\]/i);
      const marker = markerMatch ? markerMatch[0] : '[unknown]';
      return { text: `Based on the context, the answer is here ${marker}.`, usage: undefined };
    },
  };
}
```

#### TDD

- **RED**: write the 2 tests; first run FAILS because handler/wiring not in place. Goal SMART assertion shape (THIS is the contract the slice exists to fulfill):

  ```typescript
  // RED: test_answers_pg_goal_smart_citations_top1_matches_retrieved_top1
  // Given 5 chunks seeded via seedRetrievalCorpus + stub LLM that captures messages
  //   AND verifies lib's buildMessages embeds [shortId] in LAST user message (EC-1 pin)
  // When POST /v1/answers with {question, collection_id, top_k: 5}
  // Then body.answer is non-empty AND body.citations.length >= 1
  //   AND body.citations[0].chunk_id === body.retrieved_chunks[0].id
  it('THE Goal SMART gate', async () => {
    // EC-1 pin (silent-flakiness guard):
    expect(lastUserMessage).toMatch(/\[[a-z0-9_]{7,8}\]/i);
    // Goal assertion:
    expect(body.answer.length).toBeGreaterThan(0);
    expect(body.citations.length).toBeGreaterThanOrEqual(1);
    expect(body.citations[0].chunk_id).toBe(body.retrieved_chunks[0].id);
  });

  // RED: test_answers_pg_concurrent_promise_all_returns_consistent_shape
  it('EC-7 — Promise.all(3) returns 200 with same shape', async () => {
    const results = await Promise.all([...]);
    for (const r of results) expect(r.status).toBe(200);
  });
  ```

  After T2.1-T4.1 land, test still needs the stub helper to work correctly.
- **GREEN**: stub helper + handler wiring; both tests GREEN.
- **REFACTOR**: none.

#### Acceptance Criteria

- [ ] THE Goal gate test GREEN against real pgvector at `THEORAG_PG_URI`
- [ ] EC-7-style concurrency test GREEN
- [ ] **EC-1 absorbed**: stub LlmProvider wrapper asserts lib's prompt format embeds `[shortId]` markers in the LAST user message BEFORE asserting on citations (silent-flakiness guard)
- [ ] Test file ≤ 100 LoC

#### DoD

- [ ] `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration` GREEN
- [ ] No flakiness on 3 consecutive runs
- [ ] Goal SMART metric observed: `body.citations[0].chunk_id === body.retrieved_chunks[0].id`

### T6.1 — Close-out: ROADMAP + CHANGELOG + s004 placeholder

**Goal:** Documentation in sync; quality gates ready for `/code-quality` + `/review`.

#### Files to edit

- `packages/api/ROADMAP.md` (UPDATE) — mark R4.1.5 status DONE; update gates table row
- `CLAUDE.md` (UPDATE) — bump status header to reflect R4.1.5 done; next slice R4.1.6 webhooks
- `CHANGELOG.md` (UPDATE) — `[Unreleased] § Added` entry consolidating T1.1+T2.1+T3.1+T4.1+T5.1
- `packages/api/dogfood/scenarios/s004-answer-with-citations/expected.md` (NEW placeholder) — declares the dogfood gate (slice itself ships in follow-up `r4-api-dogfood-answer-with-citations`)

#### Deep file dependency analysis

ROADMAP gates row for `r4-api-answers` populated. CHANGELOG entry follows the rc.13 format precedent. s004 scenario placeholder is a stub directory + README only — NO scenario.ts (deferred to follow-up); aligns with "evolutive scenario catalog" per `cycle-dogfood-run.md`. CLAUDE.md status header bumps R4.1.5 to DONE in the slice-list bullet.

#### TDD

This task is doc + close-out — no new test files. The existing test surface is the regression baseline. **Verification assertion shape (executable check rather than test)**:

```bash
# RED: test_t61_full_chain_green_after_closeout — exit 0 mandatory
expect(pnpm -r typecheck exit).toBe(0)
expect(pnpm -r lint exit).toBe(0)
expect(pnpm --filter @usetheo/rag-api test exit).toBe(0)
expect(THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration exit).toBe(0)
```

Plus doc-content invariants verified by grep:

```bash
expect(grep -c "R4.1.5.*DONE" packages/api/ROADMAP.md).toBeGreaterThanOrEqual(1)
expect(test -f packages/api/dogfood/scenarios/s004-answer-with-citations/expected.md).toBe(0)  # exit 0
```

#### Acceptance Criteria

- [ ] ROADMAP.md R4.1.5 marked DONE; gates table row populated
- [ ] CLAUDE.md status header updated
- [ ] CHANGELOG.md `[Unreleased]` entry added
- [ ] s004 placeholder directory exists at `packages/api/dogfood/scenarios/s004-answer-with-citations/` with an `expected` document

#### DoD

- [ ] `pnpm -r typecheck + lint` clean
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN
- [ ] `pnpm --filter @usetheo/rag-api test:integration` GREEN (when env set)
- [ ] `/code-quality r4-api-answers` PASS / PASS_WITH_CAVEATS

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `@usetheo/rag` | `workspace:*` | npm (monorepo) | Lib providing `pipeline.answer` + `LlmProvider` + `AnswerSchema` (R1.5 DONE rc.8) |
| `hono` | already in `packages/api/package.json` | npm | HTTP framework |
| `@hono/zod-openapi` | already in `packages/api/package.json` | npm | Zod schema + OpenAPI integration |
| `zod` | already pinned via lib + api workspace | npm | Schema validation |
| `@paralleldrive/cuid2` | `^2.3.1` (already in both `packages/api/package.json` and `packages/rag/package.json`) | npm | ID generation (trace_id already generated by lib; handler doesn't add) |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| (none) | — | — | — | **ZERO net-new deps per Blueprint D5 + Rule 11 (YAGNI)** — lib's `pipeline.answer` already does all RAG orchestration; api only wraps HTTP boundary + DI seam. |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | — | — |

### Notes

- `createAnthropicLlmProvider` DEFERRED to lib R1.5.x (not this slice) — keeps `anthropic` SDK out of `optionalDependencies` until 2nd LLM provider consumer triggers Rule of 3.
- `litellm` evaluated (R2R uses it per blueprint Q5) — REJECTED because TheoRag positioning is infrastructure, not unified-provider gateway; cross-provider abstraction is the consumer's concern, not the lib's. Per Unbreakable Rule 11 (YAGNI).

## Coverage Matrix

Every blueprint recommendation + every ROADMAP requirement MUST map to at least one task.

| # | Requirement / Recommendation | Source | Mapped to |
|---|---|---|---|
| 1 | POST `/v1/answers` Zod schema + handler | ROADMAP R4.1.5 + Blueprint Rec Q1 | T2.1 + T3.1 |
| 2 | Lib schema reuse `AnswerSchema` + `CitationSchema` (no parallel typing) | Blueprint D4 + Rec Q2 | T1.1 (subpath verify) + T3.1 (handler import) |
| 3 | Delegate to `pipeline.answer` (ZERO RAG orchestration in api) | Blueprint D2 + Rule 9 | T3.1 + T4.1 |
| 4 | Citation marker format honors lib's `[shortId]` (per R1.5 ADR D3) | Blueprint D2 | T5.1 (stub LLM uses the format) |
| 5 | Error classification: LlmProviderError → 503 + Retry-After; PipelineError → 422 | Blueprint D3 + rc.13 precedent | T3.1 (catch block) + T2.1 (tests 9 + 10) |
| 6 | Error envelope `{error: snake_case, detail?}` (rc.13 contract) | Blueprint D3 + Rec Q3 | T3.1 |
| 7 | Response shape includes `trace_id` (per AnswerSchema) | Blueprint D4 | T3.1 (lib emits trace_id; handler passes through) + T5.1 (assert regex) |
| 8 | `createApp({llmProvider?})` DI slot | Blueprint D6 + Rule architecture.md DIP | T4.1 |
| 9 | `selectLlmProvider` extracted to `_internal/` ≤30 LoC | Blueprint D6 + rc.13 selectEmbedder precedent | T4.1 |
| 10 | Worker does NOT consume LlmProvider (asymmetry preserved) | Blueprint D7 + Rule 11 | T4.1 (negative assertion: no worker changes) |
| 11 | Integration test: stub LLM + real pgvector + deterministic citation assertion | Blueprint D5 + Rec Q7 | T5.1 |
| 12 | ZERO net-new lib deps (Anthropic stays deferred to R1.5.x) | Blueprint Rec Q5 + Rule 11 | T0.1 (verify) + T1.1 (subpath only, not dep) |
| 13 | ROADMAP + CHANGELOG sync | ROADMAP convention | T6.1 |
| 14 | s004 dogfood scenario placeholder | ROADMAP gates table | T6.1 |
| 15 | EC-1 absorption: stub-LLM marker-regex pinned vs lib's buildMessages emitted format | /edge-case-plan MUST FIX | T5.1 (deep dep + AC + DoD) |

**Coverage: 15/15 (100%).** Zero ADR-deferred requirements.

## Global Definition of Done

- [ ] All 14 Coverage Matrix items closed via their mapped task
- [ ] All Acceptance Criteria boxes checked in T0-T6
- [ ] `pnpm -r typecheck` exits 0
- [ ] `pnpm -r lint` exits 0 with 0 warnings
- [ ] `pnpm --filter @usetheo/rag-api test` ≥ 192 tests GREEN (was 181 at rc.13; +11 from T2.1)
- [ ] `pnpm --filter @usetheo/rag test` ≥ 303 tests GREEN (no regression; T1.1 may add 1 subpath test → 304)
- [ ] `pnpm --filter @usetheo/rag-api test:integration` ≥ 33 tests GREEN against real pgvector (was 31 at rc.13; +2 from T5.1)
- [ ] `pnpm --filter @usetheo/rag test:integration` ≥ 237 + 4 skipped GREEN (no regression)
- [ ] No new file exceeds 500 LoC (per `architecture.md § Module hygiene`)
- [ ] Handler `handlers/answers.ts` ≤ 150 LoC non-comment (rc.13 honest cap target)
- [ ] Helper `_internal/llm-provider-selection.ts` ≤ 30 LoC non-comment
- [ ] Wiring triad satisfied for every new public export: caller present + integration test exists + runtime metric DEFERRED (no new metrics introduced; same ADR shape as rc.13 D6 — latency p95 belongs to dogfood s004)
- [ ] `/code-quality r4-api-answers` verdict PASS or PASS_WITH_CAVEATS
- [ ] `/review r4-api-answers` verdict READY_TO_MERGE (within 2 passes — rc.13 needed pass-1 NEEDS_FIXES → fix-iteration → pass-2 READY_TO_MERGE)

## Final Phase: Integration Validation

After T0-T6 complete, run the full chain:

```bash
pnpm -r typecheck && pnpm -r lint && \
  pnpm --filter @usetheo/rag-api test && \
  pnpm --filter @usetheo/rag test && \
  THEORAG_PG_URI="postgres://therag:therag@localhost:5433/therag" \
    pnpm --filter @usetheo/rag-api test:integration && \
  THEORAG_PG_URI="postgres://therag:therag@localhost:5433/therag" \
    pnpm --filter @usetheo/rag test:integration
```

All exit codes MUST be 0. If any fails, the plan failed — return to the responsible task.

This is the "eat your own cooking" gate. Per the cycle-implement.md contract, `run_validation.py` consolidates these into a single PASS/PARTIAL/FAIL verdict. PARTIAL is acceptable only when documented SKIP entries reference an explicit ADR (none expected for this slice).

## Accepted Risks

- **`--force-override` used at /auto-plan Step 1** (confidence 20/100 LOW): the deterministic heuristic scanned for `references/answers` clones + `*-patterns/answers` skills and found none. Override justified by user — R4.1.5 is fully scoped in ROADMAP.md + lib `pipeline.answer` is DONE since rc.8 + blueprint Phase D found rich peer evidence (R2R + LlamaIndex + AnythingLLM). This Accepted Risk is logged here per the second soft-gate in `cycle-auto-plan.md` (override of recommended depth via `--force-override`).
- **Blueprint `soft_floor_citation_density_low`**: blueprint v1.0 has fewer citations per 200 words than the threshold; this is a known soft cap that does not block plan synthesis. Documented to keep auditing transparent.
