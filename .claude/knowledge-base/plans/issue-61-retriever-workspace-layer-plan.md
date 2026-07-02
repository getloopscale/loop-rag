---
slug: issue-61-retriever-workspace-layer
created_at: 2026-07-02
goal: Add a store-layer workspace_id predicate to the keyword + vector retrievers so a cross-tenant retrieve/ask returns nothing even if the collection gate is bypassed, proven by a real-pg regression test.
---

# Plan — issue #61: workspace_id 2nd layer on the retrieval path

## Goal

Thread the caller's `workspaceId` into the keyword + vector retrievers and add
`AND c.workspace_id = $ws` to the chunk SELECTs, so a cross-tenant retrieve/ask returns **empty**
at the SQL layer even if the handler's collection→workspace gate is bypassed — completing the
two-layer isolation model (stores closed in #60, retrieval path in #61) across ALL chunk read
paths. Proven by a real-Postgres regression test: seed a chunk under `ws-b` in a collection, retrieve
as `ws-a` → nothing.

## Context

Issue #60 added a `workspace_id` column + store-layer predicate to the chunks/elements/checkpoints
ENTITY stores (getById/list). The #60 security review found the HOT retrieval path
(`keyword-retriever`, `vector-retriever`) still reads chunks scoped by `collection_id` only — a
single layer (the handler's `collectionsRepo.get(ws, collection_id)` → 404 gate is the sole
isolation; no live leak, but not the two-layer model). Issue #61 closes that asymmetry. The
`workspace_id` column + index already exist (`schema.ts:301-304,316`, migration 0012); the
retrievers just don't use them.

## Baseline Context

### Files that will be touched

| File | Change |
|---|---|
| `packages/core/src/contract/retrieval/retrieve-params.ts` | add optional `workspaceId` to `RetrieveParamsSchema` |
| `packages/core/src/domain/retrievers/keyword-retriever.ts` | bind + add `c.workspace_id = ${wsPh}` to conditions (when present) |
| `packages/core/src/domain/retrievers/_internal/build-retrieve-sql.ts` | `composeWhere` gains a `wsPh` param → `c.workspace_id = ${wsPh}` |
| `packages/core/src/domain/retrievers/vector-retriever.ts` | bind workspaceId + pass `wsPh` to `buildRetrieveSql` |
| `packages/core/src/domain/pipeline/types.ts` | add optional `workspaceId` to `QueryOptions` (base of `AnswerOptions`) |
| `packages/core/src/domain/pipeline/query.ts` | thread `opts.workspaceId` → RetrieveParams (`query.ts:26`) |
| `packages/api/src/server/handlers/retrievals.ts` | pass `workspaceId: getPrincipal(c).workspaceId` to `retriever.retrieve` |
| `packages/api/src/server/handlers/answers.ts`, `answers-stream.ts` | pass `workspaceId` into the pipeline `answer`/`answerStream` opts |
| `packages/core/tests/integration/retrievers/workspace-isolation.integration.test.ts` (NEW) | cross-workspace retrieval returns empty |

### Reference (read-only) — verified

- keyword SQL conditions: `keyword-retriever.ts:61-63` (`c.collection_id = ${collPh}` pattern to mirror).
- vector SQL: `build-retrieve-sql.ts:59-64` `composeWhere` (adds `collPh` only).
- hybrid passes params straight through: `hybrid-retriever.ts:35-44` (covers all strategies).
- retriever-selection is a pure dispatcher: `retriever-selection.ts:52-54`.
- pipeline retrieve point: `query.ts:26` (single retrieve for answer/answerStream).
- handler workspace in scope: `retrievals.ts:165`, `answers.ts:165`, `answers-stream.ts:231` (`getPrincipal(c).workspaceId`).
- existing cross-collection integration test to mirror: `vector-retriever.integration.test.ts:208-229`.

### Current callers / dependents

- `retriever.retrieve(params)` — called by `retrievals.ts:215` (direct) + `query.ts:26` (pipeline, for answer/answerStream).
- `queryImpl` opts — sourced from `AnswerOptions` (answers.ts:289, answers-stream.ts:158).
- `buildRetrieveSql` — called by `vector-retriever.ts` + the retriever integration tests (must update the test callers).

### Domain glossary

- **Two-layer isolation**: handler gate (collection→workspace 404) + store/SQL predicate (`workspace_id`). #60 gave the entity stores both; #61 gives the retrieval path both.
- **ParamBuilder**: the ordered `$N` bind helper threaded through each retriever's SQL build.

### Architecture boundaries affected

- None moved. `workspaceId` is OPTIONAL in the core contract (raw `@usetheo/rag` runs single-tenant with no workspaces — mirrors `collection` optionality) and ALWAYS provided at the packages/api boundary (the multi-tenant layer). DIP preserved: the core retriever gains an optional predicate; the API layer supplies the value from the resolved Principal.

## Prior Art & Related Work

- **Issue #60** (the sibling) — store-layer backstop; this completes the same two-layer model on the retrieval path. See ADR 0005 invariant-2 row + #60.
- **theo-memory** — its pgvector store always filters `workspace_id` in the WHERE (`pgvector-store.ts` reference).

## ADRs

### ADR-1 — `workspaceId` optional in the core contract, mandatory at the API boundary
**Decision:** add `workspaceId?: string` (optional) to `RetrieveParams` + `QueryOptions`; the retrievers add `c.workspace_id = ${wsPh}` only when present (same conditional as `collection`); every packages/api handler path ALWAYS supplies it from `getPrincipal(c).workspaceId`.
**Rationale:** raw `@usetheo/rag` (packages/core) runs standalone single-tenant with no workspace concept (README self-host path) — forcing a required field breaks that contract, exactly why `collection` is optional. Multi-tenant isolation is a packages/api concern; the API always provides it and tests prove it. Correct layering (DIP).
**Alternatives:** required `workspaceId` in the core contract (rejected — breaks single-tenant lib use); leave it out and rely only on the handler gate (rejected — that IS the #61 gap).

### ADR-2 — mirror the existing `collection` predicate mechanics
**Decision:** bind `workspaceId` via the same `ParamBuilder` and add the predicate in the same conditions array / `composeWhere` as `collection`.
**Rationale:** KISS + consistency; the collection filter is the proven pattern in both retrievers.
**Alternatives:** a separate query path (rejected — needless complexity).

## Failure scenarios

theo-rag retrieval touches Postgres (external I/O):

| Dependency | Failure mode | Reproduce | Expected behavior |
|---|---|---|---|
| Postgres (retrieve) | a chunk with matching text/vector exists in another workspace's collection | integration test seeds a chunk under `ws-b`, retrieves as `ws-a` (even without a collection filter) | retriever returns [] — no cross-tenant chunk surfaces at the SQL layer |
| Postgres (retrieve) | workspaceId absent (raw-lib single-tenant) | call retrieve without workspaceId | behaves as today (collection-scoped only) — no regression for lib users |

## Tasks

### Phase 1 — Contract

#### T1.1 — Add optional `workspaceId` to RetrieveParams + QueryOptions
- **Files to edit:** `contract/retrieval/retrieve-params.ts`, `domain/pipeline/types.ts`
- **Why this step:** the value must be expressible on the params the retrievers + pipeline receive before any predicate can use it.
- **Change:** `workspaceId: z.string().min(1).optional()` in `RetrieveParamsSchema`; `workspaceId?: string` in `QueryOptions`.
- **TDD:** a contract test asserting the schema accepts + round-trips `workspaceId` (and remains optional).
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** both types carry optional `workspaceId`; existing callers unaffected (optional).

### Phase 2 — Retriever SQL predicate

#### T2.1 — keyword-retriever: add `c.workspace_id = ${wsPh}` when workspaceId present
- **Files to edit:** `domain/retrievers/keyword-retriever.ts`
- **Why this step:** the keyword FTS path must filter chunks by the caller's workspace.
- **Change:** bind `params.workspaceId` (when defined) + push `c.workspace_id = ${wsPh}` into `conditions` (mirror `collection` at line 63).
- **TDD:** unit test (capturing pool stub) asserts the emitted SQL contains `c.workspace_id =` + the bound param when workspaceId is set, and does NOT when absent.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** keyword SQL constrains workspace_id when provided.

#### T2.2 — vector-retriever + build-retrieve-sql: add the predicate
- **Files to edit:** `domain/retrievers/_internal/build-retrieve-sql.ts`, `domain/retrievers/vector-retriever.ts`
- **Why this step:** the vector path is the default strategy (used by `ask`); it must filter by workspace.
- **Change:** `composeWhere(wherePh, collPh, wsPh?)` adds `c.workspace_id = ${wsPh}`; vector-retriever binds `params.workspaceId` + passes `wsPh` to `buildRetrieveSql`.
- **TDD:** unit test asserts `buildRetrieveSql` emits the workspace predicate when `wsPh` given; update existing `build-retrieve-sql` test callers.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** vector SQL constrains workspace_id when provided; hybrid (which reuses both) inherits it.

### Phase 3 — Thread the caller's workspace

#### T3.1 — Pipeline `query.ts` threads `opts.workspaceId` → RetrieveParams
- **Files to edit:** `domain/pipeline/query.ts`
- **Why this step:** the `ask` path (answer/answerStream) retrieves via `query.ts:26`; it must forward the workspace.
- **Change:** add `...(opts.workspaceId && { workspaceId: opts.workspaceId })` to the retrieve params.
- **TDD:** covered by the T4.1 answer-path integration test.
- **Concurrency tests:** (none — single-threaded)
- **Acceptance:** `pipeline.answer`/`answerStream` propagate workspaceId to the retriever.

#### T3.2 — Handlers pass `getPrincipal(c).workspaceId`
- **Files to edit:** `handlers/retrievals.ts`, `handlers/answers.ts`, `handlers/answers-stream.ts`
- **Why this step:** the API boundary always supplies the workspace (ADR-1) — retrievals direct, answers via pipeline opts.
- **Change:** `retrievals.ts` adds `workspaceId: getPrincipal(c).workspaceId` to `retriever.retrieve(...)`; `answers.ts`/`answers-stream.ts` add `workspaceId: getPrincipal(c).workspaceId` to the pipeline opts.
- **TDD:** the existing handler contract tests stay green; the T4.1 test proves end-to-end.
- **Concurrency tests:** (none — single-threaded request handling)
- **Acceptance:** all 3 handler paths supply workspaceId; `pnpm typecheck` clean.

### Phase 4 — Regression proof

#### T4.1 — Real-pg cross-workspace retrieval returns empty (retriever + ask path)
- **Files to edit:** `packages/core/tests/integration/retrievers/workspace-isolation.integration.test.ts` (NEW)
- **Why this step:** the DoD proof — a chunk under `ws-b` must NOT surface for `ws-a`, at the retriever SQL layer (collection gate irrelevant).
- **Change:** seed two workspaces, a collection, a doc + chunk (+ embedding) under `ws-b`; call vector + keyword retrieve with `workspaceId='ws-a'` → assert []; with `ws-b` → assert the chunk. Include a case with the SAME collection but different workspace to prove workspace_id is the discriminator.
- **TDD:** this task IS the regression test (fails without Phases 1-3).
- **Concurrency tests:** (none — single-threaded test)
- **Acceptance:** cross-workspace retrieve returns nothing at the SQL layer; same-workspace returns the chunk.

## Coverage Matrix

| # | Requirement (issue #61) | Task(s) | Evidence source-of-truth |
|---|---|---|---|
| G1 | `workspaceId` expressible on retrieve params + pipeline opts | T1.1 | `retrieve-params.ts:27`; `pipeline/types.ts QueryOptions` |
| G2 | keyword retriever filters chunks by workspace_id | T2.1 | `keyword-retriever.ts:61-63` |
| G3 | vector retriever (+ hybrid) filters chunks by workspace_id | T2.2 | `build-retrieve-sql.ts:59-64`; `hybrid-retriever.ts:35-44` |
| G4 | all API paths (retrieve + ask) supply the Principal's workspace | T3.1, T3.2 | `query.ts:26`; `retrievals.ts:165`, `answers.ts:165`, `answers-stream.ts:231` |
| G5 | regression: cross-workspace retrieve returns empty at the SQL layer | T4.1 | `vector-retriever.integration.test.ts:208-229` pattern |

**Coverage: 5/5 requirements mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Optional workspaceId → a handler could forget to pass it (falls back to collection-only) | MEDIUM | all 3 API paths updated in T3.2; the T4.1 regression + existing handler tests prove the value flows; `pnpm typecheck` confirms call sites | paulohenriquevn |
| build-retrieve-sql is shared with integration tests → signature change ripples | LOW | `pnpm typecheck` enumerates the callers; update the test callers in T2.2 | paulohenriquevn |
| Perf: extra predicate on the hot retrieval path | LOW | `chunks_workspace_id` index exists (#60); the predicate is an indexed equality, negligible | paulohenriquevn |

## Unresolved Questions

- The `answers.ts`/`answers-stream.ts` paths thread workspaceId via `AnswerOptions` → `QueryOptions` → `query.ts`. Verified `query.ts:26` is the single retrieve point for the pipeline (no other retrieve call in the answer path). Confirmed in DISCOVER; not a blocker.

## Global DoD

- All tasks done; `pnpm typecheck` + `pnpm lint` clean; full suite (core + api, contract + integration) green.
- The T4.1 real-pg regression proves cross-workspace retrieval returns empty at the retriever SQL layer.
- CHANGELOG `[Unreleased] § Security` entry (Rule 6); issue #61 referenced.
- `/code-quality` verdict ∉ {FAIL_HARD, INVALID}.

## Final Phase: Integration Validation

- `pnpm --filter @usetheo/rag test` + `test:integration` (with `THEORAG_PG_URI`) green; same for `@usetheo/rag-api`.
- Manual grep: both retrievers' SQL carry a `workspace_id` predicate; all 3 handlers supply workspaceId.
