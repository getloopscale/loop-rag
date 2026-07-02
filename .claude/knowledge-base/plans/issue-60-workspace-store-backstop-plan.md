---
slug: issue-60-workspace-store-backstop
created_at: 2026-07-02
goal: Add a store-layer workspace_id backstop to chunks/elements/document_checkpoints so a cross-tenant store read returns empty even with the handler gate bypassed, proven by a real-pg regression test.
---

# Plan — issue #60: workspace_id store-layer backstop (invariant-2 defense-in-depth)

## Goal

Add a `workspace_id` column + a store-layer predicate to the `chunks`, `elements`, and
`document_checkpoints` stores so a cross-tenant store read (`getById` / `readCheckpoints` /
`listByDocumentId`) returns **empty** even if the handler ownership-gate is bypassed — closing
invariant #2 to two layers of defense (matching theo-memory), proven by a real-Postgres
integration test that reads another tenant's row directly from the store and gets nothing.

## Context

The M20 security-parity audit (theo-rag vs theo-memory) found invariant #2 (`workspace_id ==
tenant_id`) is one layer thinner in theo-rag: `chunks`/`elements`/`document_checkpoints` have no
`workspace_id` column, so isolation for those entities lives **only** in the handler gate
(`documentsRepo.get(principal.workspaceId, doc_id)` → 404). No live leak today, but any future
route touching those stores without the gate is an instant cross-tenant leak with no backstop
(issue #60). theo-memory binds the workspace at the store layer (`withWorkspace` →
`filtersFromScope` merges `workspace_id` into every query — `theo-memory/.../scoped-memory.ts:91-112`),
making a cross-tenant store read structurally impossible. This plan mirrors that: the parent
`documents` table already has `workspace_id` (migration `0003_workspace_isolation.sql`), the
authoritative backfill source via `document_id`/`doc_id`.

## Baseline Context

### Files that will be touched

| File | LoC today | Change |
|---|---|---|
| `packages/core/src/infrastructure/db/migrations/0012_*.sql` (NEW) | 0 | add `workspace_id` to 3 tables + backfill from `documents` + index |
| `packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts` | ~60 | set `workspace_id` on the chunks INSERT (derive from parent doc) |
| `packages/api/src/server/store/chunks-store.ts` (interface) | ~45 | add `workspaceId` param to read/delete methods |
| `packages/api/src/server/store/chunks-store-pg.ts` | ~85 | `and(eq(id), eq(workspace_id))` on reads |
| `packages/api/src/server/store/elements-store.ts` + `elements-store-pg.ts` | ~100 | same + set `workspace_id` on `insertMany` |
| `packages/api/src/server/store/checkpoints-store.ts` + `checkpoints-store-pg.ts` | ~105 | same + set `workspace_id` on `writeCheckpoint` |
| in-memory impls (`*-store-memory.ts` if present) | — | mirror the workspaceId filter |
| `packages/api/src/server/handlers/chunks.ts`, `elements.ts`, `documents.ts` | — | thread `getPrincipal(c).workspaceId` into store reads/deletes |
| `packages/api/src/server/ingest/element-ingest.ts`, `packages/api/src/worker.ts` | — | thread workspaceId (or derive) into element/checkpoint writes |
| `packages/api/tests/integration/workspace-store-backstop.integration.test.ts` (NEW) | 0 | real-pg cross-tenant store-read regression test |

### Reference (read-only) — verified

- Store pattern to mirror: `documents-store-pg.ts:125-198` (every method takes `workspaceId` first; `and(eq(id), eq(workspace_id))`).
- Migration pattern: `0003_workspace_isolation.sql:22` (`ALTER TABLE documents ADD COLUMN workspace_id text DEFAULT 'default' NOT NULL`).
- Chunk write: `insert-chunks-embeddings.ts:47` (raw `INSERT INTO chunks (...)`); called from `store-stage.ts:45`.
- theo-memory backstop: `theo-memory/.../scoped-memory.ts:91-112` + `pgvector-store.ts:702-718` (`workspace_id` always in the WHERE).
- Test harness: `packages/api/tests/integration/_helpers/db.ts` (`getPool`, `truncateAll`, `seedDefaultWorkspace`, `setupCleanDb`); pattern `documents-pg.integration.test.ts:71-101`.

### Current callers / dependents

- Read callers: `handlers/chunks.ts:109,115` (`listByDocumentId`, `getById`), `handlers/elements.ts:37,43`.
- Write callers: `insert-chunks-embeddings.ts:47` (chunks), `element-ingest.ts:64` (`insertMany`), `worker.ts:246` (`writeCheckpoint`).
- Delete callers: `handlers/documents.ts` (`chunksRepository.deleteByDocumentId`).

### Domain glossary

- **Backstop**: a store-layer `workspace_id` predicate that enforces isolation independently of the handler gate — the second line of defense.
- **Backfill**: populating the new `workspace_id` column on existing rows from the authoritative parent (`documents.workspace_id` via `document_id`/`doc_id`).
- **IDOR**: Insecure Direct Object Reference — reading another tenant's row by its id. The class this closes at the store layer.

### Architecture boundaries affected

- No new boundary. The `workspace_id` column denormalizes the authoritative value from `documents` into child tables (defense-in-depth). Reads gain a predicate; writes derive the value from the parent. DIP preserved: the change is symmetric across each `*Repository` interface + its pg/in-memory impls.

## Prior Art & Related Work

- **theo-memory** store-layer `withWorkspace` binding (the audited reference).
- **theo-rag `documents-store-pg.ts`** — the in-repo `workspaceId`-first method pattern to copy.
- **ADR 0005** (invariant-2 caveat linking #60).

## ADRs

### ADR-1 — reads take `workspaceId` (Principal); writes derive `workspace_id` from the parent document
**Decision:** the 3 read interfaces gain a `workspaceId` first param (from the Principal, mirroring `DocumentsRepository`); the write paths populate `workspace_id` by deriving it from the parent `documents` row (subquery/lookup by `document_id`/`doc_id`), NOT by threading it through the whole core pipeline.
**Rationale:** the security gap is READ-side isolation — that is where the Principal's workspace must gate. Writes only need the column populated correctly, and the parent document is the authoritative source (the same source the migration backfills from), so deriving it is minimal (parsimony rung 5/6) and cannot disagree with the parent. Threading workspaceId through `packages/core`'s pipeline is a deeper refactor with no added safety over deriving from the FK parent.
**Alternatives:** thread workspaceId through the entire core pipeline to the chunk INSERT (rejected — larger blast radius, no safety gain over FK-derivation); keep only the handler gate (rejected — that IS the gap #60 reports).

### ADR-2 — keep the handler ownership-gate (two layers, not a swap)
**Decision:** the existing handler gates (`handlers/chunks.ts:121`, `elements.ts:49`) stay; the store predicate is ADDED beneath them.
**Rationale:** defense-in-depth is the whole point — theo-memory has both. Removing the working handler gate to "avoid duplication" would re-introduce a single point of failure.
**Alternatives:** replace the handler gate with the store predicate (rejected — a single layer again, just at a different level).

## Failure scenarios

theo-rag touches Postgres (external I/O). Scenarios the tests/code must handle:

| Dependency | Failure mode | Reproduce | Expected behavior |
|---|---|---|---|
| Postgres (chunks/elements/checkpoints read) | row exists in another workspace | integration test seeds a row under `ws-b`, reads via the store with `workspaceId='ws-a'` | store returns `null`/empty (no cross-tenant read), independent of the handler gate |
| Postgres (migration backfill) | a child row whose parent document was already deleted | migration `UPDATE ... FROM documents` leaves unmatched rows at the `DEFAULT 'default'` | acceptable: orphan child rows (FK-cascade normally prevents them) default to `'default'`; a follow-up `DELETE` of orphans is out of scope |
| Postgres (write derive) | parent document missing at insert time | FK on `document_id` already forbids this | insert fails at the FK (fail-fast), never writes an unscoped chunk |

## Tasks

### Phase 1 — Schema migration + backfill

#### T1.1 — Migration 0012: add `workspace_id` to the 3 tables + backfill + index
- **Files to edit:** `packages/core/src/infrastructure/db/migrations/0012_workspace_backstop.sql` (NEW)
- **Why this step:** the column must exist before any predicate can filter on it; backfill from the authoritative parent so existing rows are correctly scoped, not defaulted.
- **Change:** `ALTER TABLE chunks/elements/document_checkpoints ADD COLUMN workspace_id text DEFAULT 'default' NOT NULL;` then `UPDATE <child> SET workspace_id = d.workspace_id FROM documents d WHERE <child>.document_id = d.id` (checkpoints: `doc_id = d.id`); add `CREATE INDEX ... ON <child>(workspace_id)`. Idempotent (`IF NOT EXISTS`).
- **TDD:** RED — an integration test asserting the column exists + backfilled value matches the parent doc's workspace (fails before the migration). Apply via the test harness against real pg.
- **Concurrency tests:** (none — single-threaded DDL)
- **Acceptance:** the 3 tables have `workspace_id NOT NULL`; a seeded child row's `workspace_id` equals its parent document's; index present.

### Phase 2 — Read scoping (the backstop)

#### T2.1 — Thread `workspaceId` into chunks/elements/checkpoints read interfaces + pg + in-memory impls
- **Files to edit:** `chunks-store.ts`, `chunks-store-pg.ts`, `elements-store.ts`, `elements-store-pg.ts`, `checkpoints-store.ts`, `checkpoints-store-pg.ts` (+ any `*-store-memory.ts`)
- **Why this step:** the store must filter by the caller's workspace — the missing backstop. Mirrors `DocumentsRepository` (workspaceId-first).
- **Change:** add `workspaceId: string` as the first param to `getById`, `listByDocumentId`, `deleteByDocumentId`, `readCheckpoints`, `listCompletedStages`; add `and(eq(<t>.id, id), eq(<t>.workspace_id, workspaceId))` to each read/delete. Update in-memory impls to filter the same field.
- **TDD:** RED — a store unit/integration test: seed a chunk under `ws-b`, call `getById('ws-a', chunkId)` → expect `null` (currently returns the row). Same for element `getById` + checkpoint `readCheckpoints`.
- **Concurrency tests:** (none — single-threaded; stateless pg queries, no shared mutable state)
- **Acceptance:** every read/delete in the 3 stores filters by `workspace_id`; cross-tenant `getById`/`readCheckpoints` returns empty at the store layer.

### Phase 3 — Write population

#### T3.1 — Populate `workspace_id` on chunk/element/checkpoint writes (derive from parent doc)
- **Files to edit:** `insert-chunks-embeddings.ts` (chunks INSERT), `elements-store-pg.ts` (`insertMany`), `checkpoints-store-pg.ts` (`writeCheckpoint`)
- **Why this step:** new rows must carry the correct `workspace_id` (from the parent document) or the backstop would reject legitimate reads.
- **Change:** set `workspace_id` on insert by deriving from the parent document (`SELECT workspace_id FROM documents WHERE id = $docId`, or thread the already-known workspaceId when the caller has it). Per ADR-1.
- **TDD:** RED — an integration test: ingest a doc under `ws-b`, then `getById('ws-b', chunkId)` returns the chunk AND `getById('ws-a', chunkId)` returns null (proves write set the right ws + read scopes).
- **Concurrency tests:** (none — the worker processes one ingest job per doc sequentially; no shared mutable state across jobs)
- **Acceptance:** ingested chunks/elements/checkpoints carry their parent document's `workspace_id`; same-workspace reads succeed, cross-workspace reads return empty.

### Phase 4 — Thread callers

#### T4.1 — Pass `getPrincipal(c).workspaceId` into store reads/deletes at the call sites
- **Files to edit:** `handlers/chunks.ts`, `handlers/elements.ts`, `handlers/documents.ts` (delete), `element-ingest.ts`, `worker.ts`
- **Why this step:** the store methods now require workspaceId; the handlers already resolve the Principal — thread it. The handler ownership-gate stays (ADR-2, two layers).
- **Change:** update every call to the 6 read/delete methods to pass the workspaceId; wire the write derivation for ingest/worker.
- **TDD:** RED — the existing handler contract tests must still pass (green suite); add an assertion that a cross-tenant `GET /v1/chunks/:id` still 404s (now enforced at two layers).
- **Concurrency tests:** (none — single-threaded request handling)
- **Acceptance:** `pnpm typecheck` clean (all call sites updated); the handler cross-tenant 404 tests pass.

### Phase 5 — Integration regression proof

#### T5.1 — Real-pg regression test: cross-tenant store read returns empty with the handler gate bypassed
- **Files to edit:** `packages/api/tests/integration/workspace-store-backstop.integration.test.ts` (NEW)
- **Why this step:** the DoD proof — prove the backstop holds at the STORE layer, not just the handler. This is the test that would have caught the gap.
- **Change:** using `setupCleanDb` + real pg: seed a document + chunk + element + checkpoint under `ws-b`; call the store methods directly with `workspaceId='ws-a'` → assert all return empty; call with `ws-b` → assert they return the rows.
- **TDD:** this task IS the regression test (RED against pre-fix behavior conceptually; GREEN after Phases 1-4).
- **Concurrency tests:** (none — single-threaded test)
- **Acceptance:** the test passes against real Postgres; bypassing the handler and hitting the store with the wrong workspace yields nothing.

## Coverage Matrix

| # | Requirement (issue #60) | Task(s) | Evidence source-of-truth |
|---|---|---|---|
| G1 | `workspace_id` column added to chunks/elements/document_checkpoints, backfilled from parent | T1.1 | `0003_workspace_isolation.sql:22` pattern; `documents.workspace_id` |
| G2 | Store reads scoped by `workspace_id` at the SQL layer (the backstop) | T2.1 | `documents-store-pg.ts:129` pattern; interfaces |
| G3 | Writes populate `workspace_id` from the parent document | T3.1 | `insert-chunks-embeddings.ts:47`; `element-ingest.ts:64`; `worker.ts:246` |
| G4 | Callers thread the Principal's workspaceId; handler gate kept (two layers) | T4.1 | `handlers/chunks.ts:105-121` |
| G5 | Regression test: store-level cross-tenant read returns empty even with handler bypassed | T5.1 | `tests/integration/_helpers/db.ts`; `documents-pg.integration.test.ts` |

**Coverage: 5/5 requirements mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Interface signature change ripples to all callers + both impls | MEDIUM | `pnpm typecheck` is the compiler-enforced checklist; T4.1 updates every call site; in-memory impls updated in T2.1 | paulohenriquevn |
| Migration backfill wrong for orphan child rows (parent deleted) | LOW | FK-cascade normally prevents orphans; unmatched rows default to `'default'` (documented in Failure scenarios); orphan cleanup out of scope | paulohenriquevn |
| Denormalized `workspace_id` drifts from the parent document if a doc's workspace could change | LOW | documents' `workspace_id` is immutable post-create (no update path changes it); the value is set once from the parent and never diverges | paulohenriquevn |

## Unresolved Questions

- Whether an in-memory impl exists for all 3 repos (verified at implement-time in T2.1; if present, updated symmetrically). Not a blocker — the pg impl is the security-relevant path.

## Global DoD

- All 5 tasks done; `pnpm typecheck` + `pnpm lint` clean; the full test suite green.
- The T5.1 real-pg regression test proves store-layer isolation (cross-tenant read empty with handler bypassed).
- CHANGELOG `[Unreleased] § Security` entry (Rule 6); issue #60 referenced.
- `/code-quality` verdict ∉ {FAIL_HARD, INVALID}.

## Final Phase: Integration Validation

- `pnpm --filter @usetheo/rag-api test` (+ integration with `THEORAG_PG_URI`) green.
- `pnpm typecheck` + `pnpm lint` clean.
- The backstop regression test (T5.1) passes; manual grep confirms every read in the 3 stores carries a `workspace_id` predicate.
