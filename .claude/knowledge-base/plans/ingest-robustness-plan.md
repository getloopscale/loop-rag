---
slug: ingest-robustness
milestone_id: M11
created_at: 2026-07-03
goal: Add a document version counter and external_id-driven re-ingest that bumps it, plus granular signed lifecycle webhook events, extending the shipped ingest+webhook infra.
---

# Plan: Ingest Robustness — document versioning + `external_id` re-ingest + granular lifecycle webhooks

> **Version 1.0** — An EXTEND-not-reinvent milestone. theo-rag already ships HMAC-SHA256 signed webhooks, worker lifecycle emission, and two idempotency axes (`sha256_hash` + `idempotency_key`). This plan adds the three genuine gaps: a monotonic `version` counter on `documents`, an `external_id`-driven re-ingest path that updates in place + bumps `version` (mirroring llama-index `_handle_upserts`), and granular signed events `document.ready` / `document.failed` / `document.version_created` (reusing the shipped signer). Zero new runtime dependencies.

## Goal

> "Enable ingest callers to re-send a document by its own `external_id` so that a changed document updates in place and increments a `version` counter (unchanged content is an idempotent no-op) while subscribers receive granular signed lifecycle webhooks, measured by the new unit + integration suite — incl. a 3-axis idempotency matrix, a version-bump-on-reingest test against real Postgres, and a signed `document.version_created` subscriber test — passing green."

## Context

M11 (`ROADMAP.md`) closes the ingest-robustness gaps found by the hands-on Ragie analysis + a 2026-07-03 code audit. The audit (recorded in `knowledge-base/discoveries/blueprints/ingest-robustness-blueprint.md`) confirmed most of the pack ALREADY ships: HMAC-SHA256 signed webhooks (`packages/api/src/server/webhooks/webhook-signing.ts`), worker lifecycle emission (`webhook-delivery-writer.ts` → `document.status_changed`), and `checkContentHash` + `checkIdempotencyKey` return-existing paths (`packages/api/src/server/handlers/documents.ts:279-324`). The genuine gaps: no `version` column; `external_id` is uniquely-indexed (`documents_collection_external_id_unique`) but has NO return/update path (a re-send hits a raw unique violation); and events are one opaque `document.status_changed`. The blueprint (SHIPPABLE 99.4) locked the design: `version` = integer counter (D1); external_id re-ingest = llama-index `_handle_upserts` keyed on `(collection_id, external_id)`+`sha256_hash` (D2); add granular `document.<past-tense>` events, keep `status_changed` (D3).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | 512 | — | Drizzle schema; `documents` table at :165 (`status`:179, `external_id`:182, `sha256_hash`:204, `idempotency_key`:210, `updated_at`:212; NO `version`) | Existing columns + partial-unique indexes unchanged; ADD `version` additively |
| `packages/core/src/infrastructure/db/migrations/00NN_document_version.sql` (NEW) | 0 | — | (version column migration) | Additive `ADD COLUMN version integer NOT NULL DEFAULT 1`; backfill 1; journaled |
| `packages/api/src/server/store/documents-store.ts` | ~200 | — | Store interface: `checkContentHash`:81, `checkIdempotencyKey`:91, `update`:? | Existing method signatures unchanged; ADD `checkExternalId` + a version-bump update |
| `packages/api/src/server/store/documents-store-pg.ts` | ~300 | — | PG impl: `checkContentHash`:235, `checkIdempotencyKey`:266, `update`:151 | Mirror the existing check-method shape; ON-CONFLICT recovery reused |
| `packages/api/src/server/handlers/documents.ts` | 775 | — | Ingest handlers; idempotency block :279-324 | The sha256 + idempotency_key paths unchanged; ADD the external_id path AFTER them (precedence documented) |
| `packages/api/src/server/webhooks/webhook-delivery-writer.ts` | 83 | — | `statusTransitionToEventType` :40 → `document.status_changed` | Keep `status_changed`; ADD granular mapping |
| `packages/api/src/server/webhooks/webhook-enqueuer.ts` | ~110 | — | `enqueueWebhookDelivery` — emits events to the outbox | Signature reused; emit the new event types through it |
| `packages/core/src/contract/webhook/*.ts` (event enum + payload schema) | — | — | The registerable webhook-event enum + payload Zod schema | ADD `document.ready`/`document.failed`/`document.version_created` to the enum + payload |
| `packages/core/src/contract/document/document.ts` (or the read shape) | — | — | The Document response shape | ADD `version` field |
| `packages/sdk/src/types.ts` | ~165 | — | SDK Document type + ingest params | ADD `version` to the Document response type |

### Current callers / dependents

- **Symbol:** `checkContentHash` / `checkIdempotencyKey` (`documents-store.ts:81,91`) — callers: the raw ingest handler (`documents.ts:280,290`). The new `checkExternalId` follows the same call-site pattern.
- **Symbol:** `statusTransitionToEventType` (`webhook-delivery-writer.ts:40`) — caller: the worker's delivery writer on each status transition. Adding granular event types extends its return union.
- **Symbol:** the webhook-event enum — consumed by the webhook endpoint registration (which events an endpoint subscribes to) + the payload validator. Adding events is backward-compatible (existing subscribers unaffected).
- **Symbol:** the `documents` table `version` — new column; read by the document GET/response serializer + the SDK type.

### Domain glossary

- **external_id** — the caller's OWN stable document identifier (unique per collection); the identity across re-ingests.
- **sha256_hash** — content hash; the content-dedupe idempotency axis (already shipped).
- **idempotency_key** — client-supplied request idempotency key (already shipped).
- **version** — monotonic integer revision counter on a document (default 1); incremented on an external_id-driven content update.
- **re-ingest** — POSTing a document with an existing `(collection_id, external_id)`: no-op if content unchanged, version bump if changed.
- **`document.version_created`** — new granular webhook event fired on a version bump.
- **`_handle_upserts`** — llama-index's skip-if-hash-match / update-if-hash-differs algorithm (blueprint Q2) theo-rag mirrors.

### Architecture boundaries affected

Per `rules/architecture.md`: the handler (interface layer) orchestrates; the store (`documents-store*.ts`) owns the SQL (DIP — the interface declares `checkExternalId` + `updateWithVersionBump`, the PG adapter implements). The webhook event-type mapping stays in the webhook module. No new outward dependency direction. The API layer remains the only place reading the request body + resolving the Principal (invariant #3).

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/ingest-robustness-blueprint.md` — D1 (`version` integer counter), D2 (external_id re-ingest = `_handle_upserts` keyed on `(collection_id, external_id)`+`sha256_hash`), D3 (granular events, keep `status_changed`). SHIPPABLE 99.4.
- **Reference projects:** `knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:242-259` (`DocstoreStrategy`) + `:469` (`_handle_upserts` skip/update algorithm), `.../tests/ingestion/test_pipeline.py:230` (deterministic dedup test), `.../pipeline.py:10` (stdlib hashlib — zero dep); `knowledge-base/references/r2r/py/shared/abstractions/document.py:189` (`version` scalar); `knowledge-base/references/stripe-node/src/resources/Events.ts:1299` (`charge.succeeded` — `resource.action` naming).
- **theo-rag shipped infra (EXTENDED, not re-derived):** `packages/api/src/server/handlers/documents.ts:279-324` (idempotency return-existing pattern), `packages/api/src/server/webhooks/{webhook-signing,webhook-delivery-writer,webhook-enqueuer}.ts` (signed delivery).
- **Rules:** `rules/architecture.md` (DIP store boundary), `rules/testing.md` (deterministic tests, § 4.1 edge vs negative), `rules/parsimony-ladder.md` (reuse the signer + ON-CONFLICT; zero new dep), `rules/error-handling.md` (typed errors at the boundary).

## Dependencies

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `drizzle-orm` | (as declared) | npm | `version` column + migration + the external_id upsert query |
| `zod` | (as declared) | npm | Document response + webhook event enum/payload schemas |

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale (libs evaluated) | Why this one |
|---|---|---|---|---|
| (none) | — | — | Blueprint Q5: change-detection is stdlib hashing (theo-rag already computes `sha256_hash`); versioning is `+1` integer arithmetic; signing is the shipped HMAC signer — no library warranted | — |

### Removed

| Package | Last version | Why removed |
|---|---|---|
| (none) | | |

## Objective

- [ ] Sub-goal 1 — `documents.version` column added (integer, default 1, NOT NULL, journaled migration, backfill 1); surfaced on the response + SDK + OpenAPI.
- [ ] Sub-goal 2 — `external_id` re-ingest works: no existing → v1; existing + sha256 match → idempotent no-op 200; existing + sha256 differ → update in place + `version += 1` + re-queue + return 200; race recovered (no 500, no duplicate).
- [ ] Sub-goal 3 — granular signed events `document.ready` / `document.failed` / `document.version_created` emitted through the existing signer; `document.status_changed` retained; a signed `document.version_created` subscriber test passes.
- [ ] Sub-goal 4 — 3-axis idempotency precedence documented + a test matrix (same sha256 → no-op; same external_id + new content → bump; same idempotency_key → return-existing).
- [ ] Sub-goal 5 — cross-tenant isolation: external_id uniqueness + version bump scoped by `(workspace_id, collection_id)`; a cross-tenant test proves no overwrite across tenants.

## ADRs

### D1 — `version` is a monotonic integer counter (default 1)

**Decision:** `version: integer NOT NULL DEFAULT 1` on `documents`; increment on each external_id-driven content update; existing rows backfill to 1.
**Rationale:** a counter answers "which revision" + orders naturally (blueprint Q1); r2r's `str` is a run-label (weaker); an immutable version chain is YAGNI until a rollback caller exists (`rules/parsimony-ladder.md`).
**Alternatives considered:** r2r string version (rejected — not orderable); immutable version-chain table (rejected — YAGNI, storage/query cost for an unrequested rollback feature).
**Consequences:** additive journaled migration; `version` on the read shape + SDK + OpenAPI.

### D2 — external_id re-ingest = update-in-place + version bump (skip if sha256 unchanged), ONLY on the external_id axis

**Decision:** add a `checkExternalId` + `updateWithVersionBump` store path; handler precedence: sha256 no-op → idempotency_key return-existing → external_id (no existing → v1; sha256 match → no-op; sha256 differ → update in place + `version += 1` + re-queue + emit `document.version_created` + return 200). Race on `(collection_id, external_id)` → return-existing (proven ON-CONFLICT recovery).
**Rationale:** matches llama-index `_handle_upserts` (blueprint Q2); ONLY external_id triggers versioning (it is the caller's document identity) — sha256/idempotency_key are content/request identity and must NOT overwrite (data-loss guard).
**Alternatives considered:** 409 on external_id conflict (rejected — the milestone's point is clean re-ingest); versioning on any axis (rejected — data-loss risk); immutable chain (rejected — D1 YAGNI).
**Consequences:** a documented 3-axis precedence + a test matrix; the update stays `(workspace_id, collection_id)`-scoped (isolation).

### D3 — granular events ADDED, `document.status_changed` retained

**Decision:** `statusTransitionToEventType` also emits `document.ready` (processing→ready) + `document.failed` (processing→failed); a new `document.version_created` fires on a bump; keep `document.status_changed`; extend the event enum + payload schema; reuse the shipped HMAC signer + outbox.
**Rationale:** `resource.action` past-tense naming (blueprint Q3); keeping `status_changed` avoids breaking subscribers (backward-compat); reuse the signer (Rule 9).
**Alternatives considered:** replace `status_changed` (rejected — breaks subscribers); new signing per event (rejected — reuse shipped signer).
**Consequences:** extend the event enum + payload + the writer; a subscriber test asserts a signed `document.version_created`.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Re-ingest data loss (an update overwrites a doc the caller didn't mean to replace) | Medium | ONLY external_id triggers versioning (never sha256/idempotency_key); `version` history is intent-visible; ADR D2 update-in-place (chain deferred) | impl |
| Event-taxonomy break (subscribers on `document.status_changed` break) | Medium | ADD granular events, KEEP `status_changed` (D3); subscriber-compat test | impl |
| 3-axis idempotency ambiguity (which axis wins on collision) | Low | Documented precedence (sha256 → idempotency_key → external_id) + a test matrix | impl |
| Concurrent re-ingest race on `(collection_id, external_id)` | Low | Reuse the proven ON-CONFLICT race-recovery pattern (already used for sha256/idempotency_key) | impl |

## Unresolved Questions

- Q1 — should `document.version_created` carry the new `version` number in its payload? Yes — the payload includes `document_id` + `version` + `collection`. Resolved at impl.
- Q2 — (none further — the blueprint ADRs resolve version shape, upsert algorithm, and event naming).

## Dependency Graph

```
Phase 1 (version column + migration) ──▶ Phase 2 (external_id re-ingest) ──▶ Phase 4 (precedence + isolation) ──▶ Final (integration)
Phase 3 (granular events)            ──▶ Phase 4
Phase 2 depends on Phase 1 (needs the version column); Phase 3 is independent of 1/2 (webhook events);
Phase 4 depends on 2 + 3; Final depends on 4.
```

---

## Phase 1: `version` column + migration

**Objective:** Add the version counter to the schema + a journaled migration.

### T1.1 — Add `version` column + migration + response/SDK surface

#### Objective
`documents.version` exists (default 1) and appears on the document response + SDK type.

#### Why this step (action + reasoning)
1. **What:** add `version: integer('version').notNull().default(1)` to the `documents` table; generate a journaled additive migration; add `version` to the Document response shape + SDK type + OpenAPI.
2. **Why now:** Phase 2 (re-ingest) needs the column to increment; D1 locks the shape.

#### Evidence
`schema.ts:165-212` (documents table, no version); blueprint D1; `r2r/.../document.py:189` (version field precedent).

#### Files to edit
```
packages/core/src/infrastructure/db/schema.ts — add version column
packages/core/src/infrastructure/db/migrations/00NN_document_version.sql — NEW (drizzle-kit generate)
packages/core/src/contract/document/document.ts — add version to the response schema
packages/sdk/src/types.ts — add version to the Document type
packages/core/tests/unit/... or api tests — assert version defaults to 1
```

#### Deep file dependency analysis
The `documents` schema is read by the store + the response serializer. Adding a defaulted column is backward-compatible (existing rows backfill to 1 via the migration default).

#### Deep Dives
- Migration: `ALTER TABLE documents ADD COLUMN version integer NOT NULL DEFAULT 1` — journaled via `drizzle-kit generate` (the M10 precedent).
- Invariant: existing columns + partial-unique indexes unchanged.
- Edge: existing rows → version 1 via the DEFAULT.

#### TDD

RED:  test_document_response_carries_version_default_1() — asserts a freshly-created doc has `version === 1`
GREEN: add the column + surface it
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test documents`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Migration generated + journaled; `drizzle-kit migrate` applies with exit 0 against real Postgres
- [ ] A created document has `version === 1` — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Pass: `pnpm -r lint` zero warnings; every changed file ≤ 500 lines; `pnpm -r typecheck` exits 0

#### DoD
- [ ] core + api tests green; `pnpm -r typecheck` exits 0; `pnpm -r lint` clean

---

## Phase 2: `external_id` re-ingest = version bump

**Objective:** Re-ingest by external_id updates in place + bumps version (no-op if unchanged).

### T2.1 — `checkExternalId` + `updateWithVersionBump` store methods

#### Objective
The store can find a doc by `(workspace_id, collection_id, external_id)` and update it with a version bump.

#### Why this step (action + reasoning)
1. **What:** add `checkExternalId(workspaceId, collection_id, external_id)` (mirrors `checkContentHash`) + `updateWithVersionBump(...)` to the store interface + PG impl.
2. **Why now:** the handler (T2.2) orchestrates these; DIP keeps the SQL in the store.

#### Evidence
`documents-store.ts:81,91` (checkContentHash/checkIdempotencyKey to mirror); `documents-store-pg.ts:235,266,151` (impls + update); blueprint D2 + `llama-index/.../pipeline.py:469` (`_handle_upserts`).

#### Files to edit
```
packages/api/src/server/store/documents-store.ts — add checkExternalId + updateWithVersionBump to the interface
packages/api/src/server/store/documents-store-pg.ts — PG impl (scoped by workspace_id + collection_id)
packages/api/tests/... — store-level tests (DB-backed)
```

#### Deep Dives
- `checkExternalId`: `SELECT ... WHERE workspace_id=$1 AND collection_id=$2 AND external_id=$3` (isolation-scoped, EC-1).
- `updateWithVersionBump`: `UPDATE documents SET content..., sha256_hash=$, status='pending', version = version + 1, updated_at = now() WHERE id=$ RETURNING *`.
- Invariant: NEVER cross workspace/collection scope.

#### TDD

RED:  test_check_external_id_finds_scoped_doc() — returns the doc only for the owning workspace+collection
RED:  test_update_with_version_bump_increments_version() — version 1 → 2, content replaced, status pending
GREEN: implement both store methods
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test documents-store`

#### Concurrency tests

(none — single-threaded) — the ON-CONFLICT race is exercised at the handler level in T2.2.

#### Acceptance Criteria
- [ ] `checkExternalId` returns the doc ONLY for the owning `(workspace_id, collection_id)` — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] `updateWithVersionBump` sets `version = version + 1` + status `pending` — asserted by a DB-backed test
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; `pnpm -r typecheck` exits 0

#### DoD
- [ ] api tests green; typecheck; lint

### T2.2 — Handler external_id re-ingest path + `document.version_created` emit

#### Objective
The raw ingest handler routes an existing-external_id + changed-content POST to an in-place version bump.

#### Why this step (action + reasoning)
1. **What:** after the sha256 + idempotency_key checks (`documents.ts:279-324`), add: if `external_id` present → `checkExternalId`; if found + sha256 match → no-op return-existing 200; if found + sha256 differ → `updateWithVersionBump` + emit `document.version_created` + return 200; handle the unique-violation race with return-existing.
2. **Why now:** T2.1 store methods exist; D2 locks the algorithm + precedence.

#### Evidence
`documents.ts:279-324` (the idempotency block to extend); blueprint D2; `llama-index/.../pipeline.py:469`.

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — add the external_id re-ingest path after the existing checks
packages/api/tests/contract/... — the 3-axis matrix + version-bump-on-reingest test
```

#### Deep Dives
- Precedence (D2): sha256 no-op → idempotency_key return-existing → external_id (create v1 / no-op / bump).
- Race: `isUniqueViolation(err, 'documents_collection_external_id_unique')` → return-existing (mirror the sha256 race recovery at `documents.ts:312`).
- Edge: version bump on a `deleting` document → refuse (the worker's EC-3 guard); invalid external_id type → typed 4xx.

#### TDD

RED:  test_reingest_same_external_id_new_content_bumps_version() — v1 → v2, content replaced, 200
RED:  test_reingest_same_external_id_same_content_is_noop() — sha256 match → no-op 200, version unchanged
RED:  test_reingest_new_external_id_creates_v1()
RED:  test_external_id_unique_race_recovers_return_existing() — no 500, no duplicate
GREEN: implement the handler path + emit document.version_created
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test documents`

#### Concurrency tests

(none — single-threaded) — the unique-violation race is simulated via a forced conflict in the RED test, asserting return-existing not a 500.

#### Acceptance Criteria
- [ ] Re-ingest same external_id + new content → `version` bumps, returns 200 — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Re-ingest same external_id + same content → no-op 200, `version` unchanged
- [ ] The `(collection_id, external_id)` race → return-existing, never a `500`
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines; coverage ≥ 90% on changed lines

#### DoD
- [ ] api tests green; typecheck; lint

---

## Phase 3: granular lifecycle webhook events

**Objective:** Emit `document.ready` / `document.failed` / `document.version_created` (signed), keep `status_changed`.

### T3.1 — Extend the webhook event enum + payload schema + `statusTransitionToEventType`

#### Objective
The three granular events are registerable, validated, and mapped from status transitions + version bumps.

#### Why this step (action + reasoning)
1. **What:** add `document.ready`/`document.failed`/`document.version_created` to the webhook-event enum + payload Zod schema; extend `statusTransitionToEventType` (processing→ready → also `document.ready`; processing→failed → `document.failed`); keep `document.status_changed`.
2. **Why now:** D3; reuse the shipped signer + outbox (no new signing code).

#### Evidence
`webhook-delivery-writer.ts:40-43` (`statusTransitionToEventType`); the event enum + payload schema (contract/webhook); blueprint D3 + `stripe-node/.../Events.ts:1299` (naming).

#### Files to edit
```
packages/core/src/contract/webhook/*.ts — add the 3 events to the enum + payload schema
packages/api/src/server/webhooks/webhook-delivery-writer.ts — map transitions to granular events (keep status_changed)
packages/api/src/server/handlers/documents.ts — emit document.version_created on a bump (T2.2 wires the call; this defines the event)
packages/api/tests/... — a signed document.version_created subscriber test
```

#### Deep Dives
- Naming: `document.<past-tense>` (D3 / stripe convention).
- Backward-compat: `document.status_changed` retained (add, don't remove).
- Signing: reuse `webhook-signing.ts` (Rule 9) — the delivery worker already signs; the new events flow through it unchanged.

#### TDD

RED:  test_processing_to_ready_emits_document_ready() — the granular event is produced (alongside status_changed)
RED:  test_processing_to_failed_emits_document_failed()
RED:  test_reingest_emits_signed_document_version_created() — a subscriber receives a SIGNED document.version_created
GREEN: extend the enum + payload + mapping + emit
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test webhook`

#### Concurrency tests

(none — single-threaded) — the delivery worker's concurrency is unchanged.

#### Acceptance Criteria
- [ ] The 3 events are in the enum + payload schema; `pnpm -r typecheck` exits 0
- [ ] A re-ingest yields a SIGNED `document.version_created` delivery (`x-theo-webhook-signature` present) — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] `document.status_changed` still emitted (subscriber-compat) — asserted by a test
- [ ] Pass: `pnpm -r lint` zero warnings; file ≤ 500 lines

#### DoD
- [ ] api tests green; typecheck; lint

---

## Phase 4: precedence + isolation

**Objective:** Prove the 3-axis precedence + cross-tenant isolation.

### T4.1 — 3-axis idempotency precedence matrix test

#### Objective
A test matrix pins which axis wins on collision.

#### Why this step (action + reasoning)
1. **What:** a test asserting: same sha256 → no-op; same external_id + new content → version bump; same idempotency_key → return-existing; documented precedence.
2. **Why now:** D2 — prevents future ambiguity.

#### Files to edit
```
packages/api/tests/contract/document-idempotency-matrix.test.ts — NEW
```

#### TDD

RED:  test_same_sha256_is_noop()
RED:  test_same_external_id_new_content_bumps_version()
RED:  test_same_idempotency_key_returns_existing()
GREEN: (behavior already implemented in Phase 2) — the matrix passes once precedence is correct
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test document-idempotency-matrix`

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] The 3-axis matrix is green — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Pass: `pnpm -r lint` zero warnings

#### DoD
- [ ] api tests green; typecheck; lint

### T4.2 — Cross-tenant isolation on external_id re-ingest

#### Objective
A colliding external_id across tenants never overwrites.

#### Why this step (action + reasoning)
1. **What:** a DB-backed test — tenant A and tenant B each ingest a doc with external_id `x`; A's re-ingest bumps only A's; B's doc is untouched.
2. **Why now:** invariant #2/#3 (`theo-data/CLAUDE.md`) — any ingest change re-proves isolation.

#### Files to edit
```
packages/api/tests/... or packages/core/tests/integration/... — cross-tenant re-ingest isolation test
```

#### TDD

RED:  test_external_id_reingest_does_not_cross_tenant() — A bumps A only; B unchanged
GREEN: (isolation SELECT scoped by workspace_id + collection_id from T2.1) — passes
REFACTOR: None expected
VERIFY: `pnpm --filter @usetheo/rag-api test isolation` (real Postgres)

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Cross-tenant re-ingest isolation green against real Postgres — asserted by `pnpm --filter @usetheo/rag-api test`
- [ ] Pass: `pnpm -r lint` zero warnings

#### DoD
- [ ] api tests green; typecheck; lint

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `version` column + migration | T1.1 | Additive journaled migration + response/SDK surface |
| 2 | external_id re-ingest store methods | T2.1 | `checkExternalId` + `updateWithVersionBump` (scoped) |
| 3 | external_id re-ingest handler + bump | T2.2 | Handler path + precedence + race recovery |
| 4 | `document.version_created` emit | T2.2, T3.1 | Event + signed delivery |
| 5 | granular `document.ready`/`document.failed` | T3.1 | Transition mapping (keep status_changed) |
| 6 | 3-axis idempotency precedence | T4.1 | Matrix test |
| 7 | cross-tenant isolation | T4.2 | Scoped SELECT + test |
| 8 | Negative/edge (deleting-doc bump refused, invalid external_id → 4xx, same-content no-op) | T2.2 | Handler guards + tests |

**Coverage: 8/8 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm -r test` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm -r lint` on changed files
- [ ] File-size budget respected (≤ 500 lines per changed file, per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] Backward compatibility preserved — `version` defaulted; `document.status_changed` retained; existing idempotency axes unchanged
- [ ] Plan-specific: 3-axis matrix green; cross-tenant isolation green; signed `document.version_created` proven
- [ ] Runtime-metric proof — a `document.version_created` webhook delivery row is observed on a re-ingest in an integration test (not just compiled)
- [ ] Migration applied + proven against real Postgres
- [ ] Plan archived after `/review` = READY_TO_MERGE + PR merged

## Failure scenarios (external I/O — Postgres)

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres:documents` (DB) | `(collection_id, external_id)` unique violation on a concurrent re-ingest | force a conflicting insert in the test (mirror the sha256 race at `documents.ts:312`) | return-existing 200, no duplicate, no `500` |
| `postgres:documents` (DB) | version bump attempted on a `deleting` document | seed a doc in `deleting`, re-ingest by external_id | refuse the bump (worker EC-3 guard); typed response, no corruption |
| `pg-boss:webhook-outbox` (queue) | `document.version_created` enqueue fails after the version bump commits | force the enqueuer to throw (existing best-effort path) | the bump still succeeds + returns 200; the webhook failure is swallowed (existing best-effort delivery), no unhandled rejection |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** Validate all three features against a real workload.

### Execution
```
pnpm -r test          # unit + integration
pnpm -r typecheck     # zero type errors
pnpm -r lint          # zero warnings
pnpm --filter @usetheo/rag-api test   # endpoint integration incl. matrix + isolation + signed version_created
```

### Acceptance Criteria
- [ ] All suites green (unit + integration)
- [ ] Coverage ≥ 90% on changed files
- [ ] Zero type errors; zero lint warnings
- [ ] Runtime-metric proof — a `document.version_created` delivery observed on a re-ingest
- [ ] Failure scenarios green — the 3 rows exercised
- [ ] Migration applied against real Postgres; `version` bump proven

### If Validation Fails
1. Separate plan-caused vs pre-existing failures
2. Fix all plan-caused failures
3. Re-run the chain
4. Log pre-existing issues in the PR description (do not block)
