# Review — issue #61: workspace_id 2nd layer on the retrieval path

**Date:** 2026-07-02
**Slug:** issue-61-retriever-workspace-layer · **Repo:** theo-rag
**Commits:** `2fb0414` (impl) + `d833fd9` (review-fix: unit SQL-shape tests)
**Verdict:** **READY_TO_MERGE**

## What #61 is

Sibling of #60. #60 closed the two-layer isolation on the entity STORES; the #60 review found the
HOT retrieval path (keyword + vector retrievers) still scoped chunks by `collection_id` only
(single layer — the handler collection→workspace gate was the sole isolation; no live leak). #61
adds `AND c.workspace_id = $ws` to the retrieval SQL, completing the two-layer model across ALL
chunk read paths.

## Implementation (TDD, real-pg proven)

- **Contract** — `RetrieveParams` + pipeline `QueryOptions` carry an optional `workspaceId`
  (INTERNAL — NOT the HTTP request body, which is the separate `.strict()` `RetrievalRequestSchema`
  / `AnswerRequestSchema`; set from the resolved Principal, never the client).
- **Retrievers** — keyword-retriever + vector-retriever (via `build-retrieve-sql` `composeWhere`)
  add `c.workspace_id = $ws` when present, bound via `ParamBuilder` (parameterized, no injection).
  Hybrid inherits it (reuses both).
- **Threading** — pipeline `query.ts` forwards `opts.workspaceId`; all 3 API paths supply
  `getPrincipal(c).workspaceId`: `/v1/retrievals` (direct), `/v1/answers` + `/v1/answers/stream`
  (via the pipeline, incl. the CRAG corrective re-retrieve).
- **#60 chunk-write hardening** — replaced the per-row `(SELECT workspace_id …)` subquery with a
  single pre-loop `SELECT` + `'default'` fallback, so a concurrent doc-delete still fails on the
  `document_id` FK (23503 → storeStage EC-3 abort), not a workspace_id NOT-NULL violation.
- **Regression proof** — `workspace-isolation.integration.test.ts` (real pg): a chunk under `ws-b`
  never surfaces for `ws-a` at the retriever SQL layer (vector + keyword + no-collection case).
- **Unit SQL-shape** (`d833fd9`) — keyword + `buildRetrieveSql` assert the predicate is present when
  workspaceId is set and absent when not (mirrors the existing `collection_id` unit tests).

**Gates:** typecheck 0 (core+api); lint 0; **core 535 unit + 251 integration**, **api 743 + 96
integration** green; `/code-quality` PASS.

## Specialist agents (2, parallel)

| Agent | Verdict | Findings |
|---|---|---|
| security completeness (adversarial, leak + client-settable hunt) | **READY_TO_MERGE** | 7/7 VERIFIED; 1 INFO |
| test-quality + cross-validation | **READY_TO_MERGE** | 1 MEDIUM (unit TDD gap) — **fixed in-cycle** |

## Security — two-layered on ALL paths, workspaceId never client-settable (agent 1)

- Both retrievers add the parameterized predicate; hybrid inherits; dispatcher passes through.
- **workspaceId NOT client-settable**: the HTTP body schemas are `.strict()` and omit it; a
  `{"workspaceId":"victim"}` body → `422`. Handlers set it explicitly from the Principal — no
  `...req`/`...body` spread anywhere.
- **Every path supplies it** — retrievals (direct), answers + stream (pipeline), and the CRAG
  corrective re-retrieve (same opts). Stream ctx carries workspaceId independent of the analytics sink.
- **#60 write fix correct** — a chunk can never commit with a wrong `'default'` (it only accompanies
  a row whose `document_id` FK will fail); EC-3 preserved (test green).
- **No residual leak** — full sweep of `FROM chunks`/`FROM embeddings`: only the two retrievers
  (now scoped) + the #60-scoped entity store; the answer cache is workspace-namespaced.

## Test quality — genuine + full suite green (agent 2)

- Regression test bidirectional (wrong-tenant empty AND owner-present), covers vector + keyword +
  no-collection; would fail without the fix.
- schema-introspection `toEqual` → `arrayContaining` is a correct de-brittling of a stale
  over-strict 8-table assertion (auth/elements/etc. tables legitimately exist), not a weakening.
- Full suite green; contract optionality backward-safe (existing callers omit workspaceId, unaffected).

## Finding resolved in-cycle

| Sev | Finding | Resolution (`d833fd9`) |
|---|---|---|
| MEDIUM | plan T2.1/T2.2 promised per-task UNIT SQL-shape assertions; only integration coverage was delivered | **FIXED** — added 4 unit tests (keyword + buildRetrieveSql: predicate present-when-set / absent-when-not). core unit 531 → 535. |

## Verdict

**READY_TO_MERGE** — the retrieval path is now two-layered on every tenant-facing path
(`/v1/retrievals`, `/v1/answers`, `/v1/answers/stream`, incl. CRAG re-retrieve); `workspaceId` is
never client-settable (strict body schemas + Principal-sourced); binding is parameterized; no
residual leak. The #60 chunk-write was hardened (EC-3 preserved). Both agents independently
confirmed; the one MEDIUM (unit TDD gap) was closed in-cycle. This completes the invariant-2
two-layer isolation across ALL chunk read paths (stores in #60, retrieval in #61).
