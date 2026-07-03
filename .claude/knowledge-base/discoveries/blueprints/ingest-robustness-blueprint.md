# Blueprint: Ingest Robustness — document versioning, external_id re-ingest, granular lifecycle webhooks

**Discover-confidence verdict:** SHIPPABLE (weighted_avg 99.4, no hard caps — 2026-07-03)
**Source plan:** `.claude/knowledge-base/discoveries/plans/ingest-robustness-plan.md`
**Edge-case review:** `.claude/knowledge-base/reviews/ingest-robustness-edge-cases-2026-07-03.md`

## Context

M11 EXTENDS theo-rag's shipped ingest + webhook infra (audit 2026-07-03). Already present, NOT re-derived here: HMAC-SHA256 signed webhooks (`packages/api/src/server/webhooks/webhook-signing.ts`), worker lifecycle emission (`webhook-delivery-writer.ts`), two idempotency axes with return-existing + ON-CONFLICT recovery (`packages/api/src/server/handlers/documents.ts:279-324`). This blueprint designs the 3 gaps: `version` column, `external_id` re-ingest, granular events.

## Objective

Lock the `version` shape, the external_id re-ingest algorithm, and the granular event names — each cited.

## Coverage Corner 1 — Integration Tests

### llama-index — deterministic dedup/upsert test (the pattern to mirror)

`references/llama-index/llama-index-core/tests/ingestion/test_pipeline.py:230` — `test_pipeline_dedup_duplicates_only()`: runs a document set → asserts 3 nodes created; re-runs the SAME documents → asserts **0 new nodes** (skip when the content hash already exists). `:252` — `test_pipeline_dedup_within_single_batch()` — multiple docs with identical content collapse to one by hash. Deterministic (fixed content → fixed hash → asserted node count). This is exactly the shape theo-rag mirrors: re-ingest same `sha256_hash` → no-op; re-ingest same `external_id` + NEW content → `version` bump; the test asserts the resulting `version` + node delta deterministically.

## Coverage Corner 2 — Dependencies

`references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:10` — `from hashlib import sha256` (stdlib). `references/llama-index/llama-index-core/llama_index/core/schema.py:624` — `sha256(...).hexdigest()`. Change detection is pure stdlib hashing. **Conclusion:** theo-rag ALREADY computes `sha256_hash` on ingest (audit) — external_id re-ingest reuses it; the `version` counter is `+1` integer arithmetic. **Zero new runtime dependencies** (`rules/parsimony-ladder.md`).

## Coverage Corner 3 — Tools

`references/llama-index/llama-index-core/pyproject.toml:19` — `pytest>=7.2,<10.0`. `references/r2r/py/pyproject.toml:99` — `pytest>=8.2.0,<9.0.0`; `:143-148` — `[tool.pytest.ini_options]` (`asyncio_mode = "auto"`, coverage addopts). Both use pytest; theo-rag mirrors the **deterministic-fixture pattern** under vitest (real Postgres for the migration + upsert path, per the M10 precedent).

## Coverage Corner 4 — Techniques

### (Q1) Document version field — r2r scalar

`references/r2r/py/shared/abstractions/document.py:189` — `version: str` on `DocumentResponse`: a **scalar** version label (r2r stamps an ingestion-run label), NOT an immutable version chain (no linked-list of prior versions). theo-rag's need is "how many revisions has this document had?" → a monotonic **integer counter** is simpler + orderable than r2r's string. **Divergence (EC-2):** theo-rag picks `version: integer default 1`, not r2r's string — deliberate (a counter answers "which revision" + orders naturally).

### (Q2) Upsert / re-ingest by stable identity + hash change detection — llama-index

`references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py:242-259` — `class DocstoreStrategy(str, Enum)`: `UPSERTS = "upserts"`, `DUPLICATES_ONLY = "duplicates_only"`, `UPSERTS_AND_DELETE = "upserts_and_delete"`. `:469` — `_handle_upserts(nodes)`: for each node, look up the stored hash by `ref_doc_id`; if the hash MATCHES → skip (idempotent no-op); if it DIFFERS → delete the old + re-run (update). **Identity-key mapping (EC-1, explicit):** llama-index keys on `ref_doc_id` + hash; theo-rag keys on **`(collection_id, external_id)` + `sha256_hash`** — the update MUST stay workspace/collection-scoped (isolation invariant). **Algorithm for theo-rag external_id re-ingest:** POST with `(collection_id, external_id)` → (a) if no existing external_id → create v1; (b) if existing + `sha256_hash` MATCHES → idempotent no-op, return existing 200; (c) if existing + `sha256_hash` DIFFERS → UPDATE in place (replace content, `version += 1`, bump `updated_at`, re-queue for ingest, emit `document.version_created`), return 200. The `(collection_id, external_id)` unique-violation race is recovered by return-existing (the proven ON-CONFLICT pattern).

### (Q3) Granular webhook event taxonomy — stripe + inngest

`references/stripe-node/src/resources/Events.ts:1299` — `type: 'charge.succeeded'`; `:2397` — `type: 'invoice.payment_failed'`; `:739` — `type: 'account.application.authorized'`. The convention: **`<resource>.<past-tense-action>`**. `references/inngest-js/packages/inngest/src/types.ts:677` — lowercase dot-notation recommendation. **Grounds theo-rag's names:** `document.ready`, `document.failed`, `document.version_created` — all `document.<past-tense-action>`, consistent with the existing `document.created` / `document.deleted`. **Scope (EC-3):** borrow the NAMING only; delivery + signing already exist (theo-rag's HMAC-SHA256 signed worker). **Backward-compat decision:** KEEP `document.status_changed` alongside the granular events (add, don't remove) to avoid breaking existing subscribers — versioning the webhook contract is deferred (YAGNI).

## Cross-cutting Comparison

| Technique | r2r | llama-index | stripe/inngest | theo-rag ALREADY ships | theo-rag M11 decision |
|---|---|---|---|---|---|
| Doc version field | `version: str` scalar | hash-based (no field) | — | ✗ (no version col) | `version: integer default 1` (counter) |
| Re-ingest by identity+hash | NOT FOUND | `DocstoreStrategy` + `_handle_upserts` (skip=/update≠) | — | sha256 + idempotency_key axes | external_id axis: no-op if sha256 match, bump version if differ |
| Event naming | — | — | `resource.action` past-tense | signed delivery + `document.created/deleted/status_changed` | add `document.ready/failed/version_created` (naming only) |
| Change-detection dep | — | stdlib hashlib | — | already computes sha256_hash | reuse (zero new dep) |
| Signing | — | — | (their own) | HMAC-SHA256 signed (shipped) | reuse verbatim |

## ADRs

### D1 — `version` is a monotonic integer counter (default 1), not r2r's string nor an immutable chain

**Decision:** add `version: integer NOT NULL DEFAULT 1` to `documents`; increment on each external_id-driven content update. Existing rows backfill to 1.
**Rationale:** a counter answers "which revision" + orders naturally (Q1); r2r's `str` is an ingestion-run label (weaker); an immutable version chain (keep all prior versions) is YAGNI until a caller needs rollback (`rules/parsimony-ladder.md`).
**Alternatives considered:** r2r string version (rejected — not orderable, no revision count); immutable chain / version table (rejected — YAGNI, storage + query cost for an unrequested rollback feature).
**Consequences:** additive journaled migration; `version` on the read/response shape + SDK + OpenAPI.

### D2 — external_id re-ingest = update-in-place + version bump (skip if sha256 unchanged)

**Decision:** implement the llama-index `_handle_upserts` algorithm keyed on `(collection_id, external_id)` + `sha256_hash`: no existing → v1; existing + sha256 match → idempotent no-op 200; existing + sha256 differ → update content in place, `version += 1`, re-queue, emit `document.version_created`, return 200. Race on the unique index → return-existing (proven ON-CONFLICT recovery).
**Rationale:** matches the reference upsert (Q2); update-in-place is what "re-send my document" means; sha256 guards against a needless bump on identical content; the ON-CONFLICT recovery is already proven for the other two axes (audit).
**Alternatives considered:** immutable version chain (rejected — YAGNI, D1); reject-on-external_id-conflict with 409 (rejected — the milestone's whole point is a clean re-ingest, not an error); update on sha256/idempotency_key too (rejected — those are content/request identity, NOT document identity; only external_id is the caller's stable document handle → data-loss risk if any axis triggered a version overwrite, so ONLY external_id does).
**Consequences:** a `checkExternalId`/update path in the raw handler + store; a 3-axis precedence + test matrix (same sha256 → no-op; same external_id + new content → bump; same idempotency_key → return-existing).

### D3 — granular events are ADDED (`document.ready/failed/version_created`), `document.status_changed` retained

**Decision:** map `processing→ready` → also emit `document.ready`, `processing→failed` → also emit `document.failed`; emit `document.version_created` on a version bump. KEEP `document.status_changed` (add, don't remove). All flow through the existing signed delivery worker + payload schema + registerable-event enum.
**Rationale:** `resource.action` past-tense naming (Q3) is the field convention; keeping `status_changed` avoids breaking existing subscribers (backward-compat) — versioning the webhook contract is YAGNI.
**Alternatives considered:** replace `status_changed` with granular events (rejected — breaks subscribers, EC-3); new signing per event (rejected — reuse the shipped HMAC signer, Rule 9).
**Consequences:** extend `statusTransitionToEventType` + the webhook event enum + payload schema; a subscriber test asserts a signed `document.version_created` on re-ingest.

## Recommendations for the project

1. Migration: `version integer NOT NULL DEFAULT 1` on `documents` (additive, journaled, backfill 1) — D1.
2. Store + handler: `checkExternalId` return/update path mirroring `checkContentHash`/`checkIdempotencyKey` (`documents.ts:279-324`) — D2; workspace/collection-scoped (EC-1 isolation).
3. Webhooks: extend `statusTransitionToEventType` + the event enum + payload schema with `document.ready`/`document.failed`/`document.version_created`, keep `document.status_changed` — D3; reuse the signer.
4. Tests: 3-axis idempotency matrix + version-bump-on-reingest + cross-tenant isolation + a signed `document.version_created` subscriber test; deterministic (mirror llama-index dedup test, Q4).
5. Zero new runtime deps (Q5); real-Postgres integration for the migration + upsert path (M10 precedent).

## Blocked questions (if any)

None — all 6 research questions answered with verified citations.

## Halt-loop progress (audit trail)

- Q1 done — `r2r/.../document.py:189` (`version: str` scalar).
- Q2 done — `llama-index/.../ingestion/pipeline.py:242-259` (`DocstoreStrategy`) + `:469` (`_handle_upserts`).
- Q3 done — `stripe-node/.../Events.ts:1299,2397,739` + `inngest-js/.../types.ts:677`.
- Q4 done — `llama-index/.../tests/ingestion/test_pipeline.py:230,252`.
- Q5 done — `pipeline.py:10` + `schema.py:624` (stdlib hashlib).
- Q6 done — `llama-index pyproject.toml:19`, `r2r pyproject.toml:99,143-148`.

## Related

- Plan: `.claude/knowledge-base/plans/ingest-robustness-plan.md` (to be produced by `/to-plan` for M11)
- Competitive source: `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`
- theo-rag shipped infra (EXTENDED, not re-derived): `packages/api/src/server/webhooks/{webhook-signing,webhook-delivery-writer,webhook-enqueuer}.ts`, `packages/api/src/server/handlers/documents.ts:279-324`
- Rules: `rules/architecture.md` (DIP), `rules/testing.md` (deterministic tests), `rules/parsimony-ladder.md` (reuse/zero-dep)
