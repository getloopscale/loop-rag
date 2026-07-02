# Review — issue #60: workspace_id store-layer backstop (invariant-2 defense-in-depth)

**Date:** 2026-07-02
**Slug:** issue-60-workspace-store-backstop · **Repo:** theo-rag
**Commits:** `23f67d8` (impl) + `8cad35e` (review-fix: delete assertion)
**Verdict:** **READY_TO_MERGE**

## What #60 is

The M20 security-parity audit vs theo-memory found invariant #2 (`workspace_id == tenant_id`) was
one layer thinner in theo-rag: `chunks`/`elements`/`document_checkpoints` filtered by `id`/`doc_id`
only — cross-tenant isolation lived **solely** in the handler ownership-gate (no live leak, single
line of defense). This fix adds a store-layer `workspace_id` backstop (two layers, matching
theo-memory).

## Implementation (TDD, real-pg proven)

- **Migration 0012** — `workspace_id` column on the 3 tables, backfilled from the authoritative
  parent `documents.workspace_id` (chunks/elements via `document_id`, checkpoints via `doc_id`),
  + FK + index. Non-destructive (`DEFAULT 'default'` then backfill). Applied + verified on real pg
  (the M19 dogfood chunk correctly backfilled to `tn-dogfood`).
- **Read scoping** — every read/delete in the 3 stores (pg + in-memory impls) now filters by the
  caller's `workspace_id`: `getById`, `listByDocumentId`, `deleteByDocumentId`, `readCheckpoints`,
  `listCompletedStages`.
- **Write stamping** — chunks: `insert-chunks-embeddings.ts` derives `workspace_id` from the parent
  doc via subquery (not client-supplied — unspoofable, FK-guaranteed); elements `insertMany` +
  checkpoints `writeCheckpoint` stamp the caller's workspace.
- **Callers** — handlers/worker/ingest thread `getPrincipal(c).workspaceId` (the resolved Principal,
  never body/params). Handler ownership-gate KEPT (two layers).
- **Regression proof** — `workspace-store-backstop.integration.test.ts` (real pg): seed under `ws-b`,
  read/delete via the store with `ws-a` → empty/no-op; with `ws-b` → present. 5 tests.

**Gates:** typecheck 0 errors (core+api); lint 0 errors; **core 531 + api 743 contract + 96
integration** green; `/code-quality` PASS.

## Specialist agents (2, parallel)

| Agent | Verdict | Findings |
|---|---|---|
| security completeness (adversarial, leak-path hunt) | **READY_TO_MERGE** | 7/7 VERIFIED; 2 non-blocking follow-ups |
| test-quality + correctness | **READY_TO_MERGE** | genuine bidirectional proof; strictly-additive fixtures; 2 minor gaps |

## Security — backstop COMPLETE for its declared surface (agent 1)

- **Every read filters workspace_id** — verified per file:line across all 3 pg stores + in-memory impls.
- **Every write stamps from the parent** — chunks subquery is unspoofable (FK guarantees resolution, `NOT NULL` fails-closed); elements/checkpoints stamp the caller's workspace.
- **Every caller threads the Principal's workspace** — no body/param-derived workspace anywhere; worker uses the validated job workspace.
- **Migration 0012** — order correct, non-destructive, no orphan/mis-scoped row (child FK-to-documents precludes orphans).
- **Regression test** — genuine store-layer proof (handler bypassed), would have failed pre-fix.
- **Handler gate kept** — two layers, matching theo-memory.

## Test quality — genuine, non-regressive (agent 2)

- The regression test is bidirectional (wrong-tenant empty AND owner-present on the same row) — not a tautology.
- All 8 fixture updates strictly additive; the pre-existing `workspace-isolation.contract.test.ts` IDOR assertions intact.
- Schema-shape test remains an exhaustive exact-match (workspace_id added, not broadened).

## Findings handled in-cycle / filed

| Sev | Finding | Action |
|---|---|---|
| minor | cross-tenant `deleteByDocumentId` predicate not asserted | **FIXED in-cycle** (`8cad35e`) — added the assertion (5th test) |
| LOW | keyword/vector **retrievers** read chunks single-layer (collection-scoped, no `workspace_id`) — no live leak (handler gates), but not the two-layer model | **FILED [#61](https://github.com/usetheodev/theo-rag/issues/61)** — sibling hardening (new surface, outside #60's declared 3-store scope) |

The retriever finding is honestly out of #60's declared scope (the 3 entity stores) — filing it as
a sibling issue rather than scope-creeping this fix is the correct discipline.

## Verdict

**READY_TO_MERGE** — invariant #2 is now two-layered for chunks/elements/document_checkpoints:
every read scoped, every write stamped from the authoritative parent, every caller passing the
resolved Principal's workspace, proven by a real-Postgres regression test that fails without the
fix. Both agents independently confirmed no residual leak in the covered surface and no weakened
assertion. The one in-scope test gap was closed in-cycle; the retriever second-layer opportunity
is filed as #61.
