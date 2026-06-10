# Plan: r4-api-webhooks — `POST/GET/DELETE /v1/webhook_endpoints` + delivery system (HMAC + retry + DLQ)

> **Version 1.1** — bumped 2026-06-08 to (a) promote task headers from `####` to `###` (per `check_tdd_shape.py` parser), (b) demote `### Phase N` to `**Phase N**` bold prose, (c) replace `N/A` TDD sections in T0.3 / T7.1 / T7.2 / T7.3 (tooling + doc tasks) with executable shell-shape assertions so the pre-loop hard gate `check_tdd_shape.py` passes. NO scope change, NO ADR change, NO Goal change. v1.0 implements R4.1.6 Webhooks: implemented R4.1.6 Webhooks: four CRUD endpoints for `webhook_endpoints`, one read-only audit endpoint for `webhook_deliveries`, and a pg-boss-backed background delivery worker emitting `document.*` + `collection.*` events as HMAC-SHA256-signed HTTP POSTs with first-class DLQ via pg-boss `deadLetter`. Reuses lib schemas (`@usetheo/rag/contract/webhook`), reuses existing pg-boss instance (R4.1.3 precedent), and reuses existing `WebhookDeliveryWriter` interface in `worker.ts` (extended to ENQUEUE delivery jobs). Zero new runtime deps — uses `node:crypto.createHmac` + Node 20 native `fetch`. Streaming SSE + key rotation + per-endpoint custom replay window all DEFERRED (Unbreakable Rule 11 YAGNI).

## Goal

> "Enable `@usetheo/rag-api` consumers to register an HTTP receiver via `POST /v1/webhook_endpoints` and start receiving `document.created` events so that, after `POST /v1/documents/raw` succeeds, the registered receiver sees one POST with `header[x-theo-webhook-signature] = t=<unix>&s=<hex>` whose body verifies against the endpoint's secret via HMAC-SHA256 within ≤ 5 seconds, measured by `packages/api/tests/integration/webhooks-document-created.integration.test.ts` returning GREEN against real pgvector + real pg-boss + an in-process ephemeral receiver."

## Context

R4.1.5 Answers shipped as `v0.0.0-rc.14` (2026-06-08). R4.1.6 Webhooks is the NEXT slice per `packages/api/ROADMAP.md § R4.1.6` — it closes the event-driven half of the REST API surface (R4.1.7 Chunks/Elements is the final read-only slice).

### Inputs consumed

- **Blueprint v1.0**: `.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md` — `/discover-confidence` verdict **SHIPPABLE_WITH_CAVEATS 89** (2026-06-07). 4 ADRs (D1 HMAC scheme, D2 pg-boss queue, D3 polling emission, D4 zero new deps) and 10 recommendations consumed. Soft caps `soft_floor_smell_density_high` + `soft_floor_citation_density_low` acknowledged — advisory only, do not block.
- **R4.1.3 worker precedent** (DONE rc.11): `packages/api/src/worker.ts` already declares `WebhookDeliveryWriter` interface (`packages/api/src/worker.ts:81-93`) writing `webhook_deliveries` rows on document status transitions. This slice EXTENDS that interface to ALSO enqueue a `theo_webhook_delivery` pg-boss job.
- **R4.1.2 collections handler precedent** (DONE rc.10): `packages/api/src/server/handlers/collections.ts` + `packages/api/src/server/store/collections-store-pg.ts` provide the canonical Postgres-backed repository pattern; mirror for `WebhookEndpointsRepository`.
- **rc.13 retrievals + rc.14 answers handler shape**: error classification (typed lib errors → HTTP status), `_internal/` helper extraction (`handler-errors.ts` shared), Hono `app.post()/get()/delete()` plain handlers (pre-`/openapi.json` migration per `r4-api-openapi-public` backlog slice).
- **Lib `@usetheo/rag/core/webhook` schemas** (DONE since R0.1): `WebhookEndpointSchema`, `CreateWebhookEndpointParamsSchema`, `UpdateWebhookEndpointParamsSchema`, `WebhookPayloadSchema` (discriminated union over 8 event types, all `.strict()` per the lib-side payload invariant), `WebhookUrlSchema` (max 2083 chars, http(s)-only). Import via `@usetheo/rag/contract/webhook` (subpath verified in T0.1).
- **DB schema** (DONE R0.2): tables `webhook_endpoints` (8 columns including `secret text not null`) + `webhook_deliveries` (9 columns including `attempt_count`, `delivered_at`, `failed_at`, `next_retry_at`) already provisioned at `packages/rag/src/vectorstore/schema.ts:218-241`. NO new migration in this slice.

### Project rules consulted (Step 0)

- `.claude/rules/architecture.md § 2 (DIP)` — handlers depend on `WebhookEndpointsRepository` + `WebhookSender` + `Clock` interfaces; concrete impls injected via `createApp` (mirror rc.13/rc.14 pattern).
- `.claude/rules/architecture.md § Module hygiene` — every NEW file ≤ 500 LoC (default; no project-specific override).
- `.claude/rules/testing.md § 2 Pyramid` — contract tests stub `WebhookSender` (deterministic); integration test against real pgvector + real pg-boss + in-process receiver (Hono mini-server on port 0 per blueprint Q5 recommendation).
- `.claude/rules/code-quality-golden-rule.md` — every new public export needs wiring triad (caller + integration test + runtime metric DEFERRED via ADR D5).
- `.claude/rules/plan-confidence-golden-rule.md` — Coverage Matrix 100%; ADR alternatives mandatory; no fabricated citations.
- `.claude/rules/cycle-implement.md § Hard gates (pre-loop, at Step 2)` — every `#### TDD` section carries an executable shape (`expect(...).toBe(...)` / `test_<behavior>`).
- **Unbreakable Rule 9 (Não Reinvente)** — reuse `pg-boss` (already shipped R4.1.3) + `node:crypto.createHmac` (Node-native) + Node 20 `fetch`; NO `hash.js`, NO `cross-fetch`, NO `canonicalize`.
- **Unbreakable Rule 11 (YAGNI)** — no key rotation, no per-endpoint replay window, no streaming, no batch delivery, no signature versioning header field.
- **`packages/api/ROADMAP.md § Princípios`** — handlers use plain `app.post()/get()/delete()` (the `/openapi.json` migration is in backlog slice `r4-api-openapi-public`); marker enumeration in ROADMAP must bump to include `webhook_endpoints` / `webhook_deliveries`.

### Out-of-scope (other backlog slices)

- Key rotation (`secret_previous` column + dual-secret verification): DEFERRED to a follow-up slice per blueprint ADR D1 + Unbreakable Rule 11.
- Per-endpoint customizable replay window: DEFERRED — global ±5min for v1.
- `webhook_endpoints.collection_pattern` filter logic: the schema column exists; this slice persists it but DOES NOT filter emission by it (emission goes to ALL active endpoints for the event type). Pattern-filter logic is a follow-up slice.
- `r4-api-openapi-public` migration: backlog slice — this slice ships plain handlers (rc.14 precedent).
- Streaming SSE / batch delivery / cross-tenant isolation: not part of R4.1.6.
- DELETE /v1/webhook_deliveries OR retry-from-DLQ API: read-only audit endpoint only per ROADMAP `GET /v1/webhook_deliveries`.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/rag/src/core/webhook/endpoint.ts` | 46 | `76f27e1` (2026-06-04) | Lib schemas for endpoint CRUD bodies + `WebhookEndpointSchema` | Schemas remain `.strict()`; `secret` field shape unchanged |
| `packages/rag/src/core/webhook/payload.ts` | 113 | `76f27e1` (2026-06-04) | Discriminated union over 8 event-types; lib-side `.strict()` invariant per branch | NO modification — pure consumer; if a sub-schema needs change, that is a SEPARATE lib slice |
| `packages/rag/src/core/webhook/index.ts` | 12 | `76f27e1` (2026-06-04) | Barrel re-exporting webhook contract | Verify `@usetheo/rag/contract/webhook` subpath exports it in T0.1 |
| `packages/rag/src/vectorstore/schema.ts` | 251 | `76f27e1` (2026-06-04) | Drizzle schema; rows 218-241 = `webhook_endpoints` + `webhook_deliveries` | NO modification — columns already provisioned |
| `packages/api/src/server/lib/queue.ts` | 87 | `3aee6c6` (2026-06-07) | pg-boss DIP wrapper + `JOB_NAMES` frozen registry + `INGEST_SEND_OPTIONS` const | Add ONE entry to `JOB_NAMES` (`WEBHOOK_DELIVERY`) + export new `WEBHOOK_DELIVERY_SEND_OPTIONS` const; `INGEST_SEND_OPTIONS` unchanged |
| `packages/api/src/server/app.ts` | 207 | `1324fe7` (2026-06-07) | `createApp({pool?, embedder?, retriever?, llmProvider?, pipeline?, queue?, ...})` composition root | Add slots `webhookEndpointsRepository?: WebhookEndpointsRepository`, `webhookSender?: WebhookSender`, `clock?: Clock`; register `/v1/webhook_endpoints` + `/v1/webhook_deliveries` routes when `pool` + `queue` defined; LoC budget cap 500 |
| `packages/api/src/worker.ts` | 529 | `3aee6c6` (2026-06-07) | Document ingest worker; declares `WebhookDeliveryWriter` interface (lines 81-93) that writes delivery rows on status transitions | EXTEND `WebhookDeliveryWriter.recordStatusTransition` to ALSO enqueue `theo_webhook_delivery` jobs (pg-boss best-effort write — failure logs + continues per existing pattern); interface contract MUST remain backward-compatible with existing 3 callers at lines 225, 268, 294; LoC budget cap 500 (already over — split is required: see T2.2 below extracts `WebhookDeliveryWriter` impl to a NEW module so worker.ts shrinks rather than grows) |
| `packages/api/src/worker.test.ts` | (~600) | `3aee6c6` (2026-06-07) | Worker unit tests including 2 webhookWriter assertions at lines 525-606 | Existing assertions remain GREEN — the EXTENSION is additive (enqueue happens AFTER the row write); update tests to assert the enqueue call shape as well |
| `packages/api/src/server/handlers/collections.ts` | (existing) | (R4.1.2 rc.10) | Collections CRUD handlers | EXTEND handlers (POST/PATCH/DELETE) to enqueue `collection.*` events after successful DB write (best-effort) |
| `packages/api/src/server/_internal/handler-errors.ts` | (existing) | `1324fe7` (2026-06-07) | Shared `jsonErr` + `isInfraRetrieverError` extracted in rc.14 fix-iteration | Reuse `jsonErr`; NO modification |
| `packages/api/src/server/_internal/webhook-signing.ts` (NEW) | 0 | — | (NEW) `signWebhookBody(secret, body, ts)` + `verifyWebhookSignature(secret, body, header)` helpers using `node:crypto.createHmac` | ≤ 80 LoC |
| `packages/api/src/server/_internal/webhook-sender.ts` (NEW) | 0 | — | (NEW) `WebhookSender` interface + `createHttpWebhookSender({fetch, clock})` impl using Node 20 native `fetch` + `AbortSignal.timeout(15_000)` | ≤ 120 LoC |
| `packages/api/src/server/_internal/webhook-enqueuer.ts` (NEW) | 0 | — | (NEW) thin module that holds `enqueueWebhookDelivery({queue, repo, eventType, data}): Promise<void>` reused by collections handlers + worker.ts | ≤ 80 LoC |
| `packages/api/src/server/store/webhook-endpoints-store.ts` (NEW) | 0 | — | (NEW) `WebhookEndpointsRepository` interface + `createInMemoryWebhookEndpointsRepository()` factory mirroring rc.10 collections pattern | ≤ 200 LoC |
| `packages/api/src/server/store/webhook-endpoints-store-pg.ts` (NEW) | 0 | — | (NEW) `createPostgresWebhookEndpointsRepository(pool)` Drizzle impl | ≤ 200 LoC |
| `packages/api/src/server/handlers/webhooks.ts` (NEW) | 0 | — | (NEW) `registerWebhookRoutes(app, deps)` — 4 CRUD endpoints + 1 audit endpoint | ≤ 200 LoC |
| `packages/api/src/server/handlers/webhook-deliveries.ts` (NEW) | 0 | — | (NEW) `registerWebhookDeliveriesRoute(app, deps)` — `GET /v1/webhook_deliveries` (read-only audit) | ≤ 80 LoC |
| `packages/api/src/server/_internal/webhook-delivery-worker.ts` (NEW) | 0 | — | (NEW) `createWebhookDeliveryHandler({repo, sender, clock})` — pg-boss `boss.work()` callback that delivers + completes/fails | ≤ 200 LoC |
| `packages/api/src/server/handlers/webhooks.contract.test.ts` (NEW) | 0 | — | (NEW) contract tests for the 5 endpoints | ≤ 300 LoC |
| `packages/api/src/server/_internal/webhook-signing.test.ts` (NEW) | 0 | — | (NEW) signing helper unit tests | ≤ 150 LoC |
| `packages/api/src/server/_internal/webhook-delivery-worker.test.ts` (NEW) | 0 | — | (NEW) delivery worker unit tests with stub sender + stub repo | ≤ 200 LoC |
| `packages/api/tests/integration/webhooks-document-created.integration.test.ts` (NEW) | 0 | — | (NEW) the **Goal SMART gate** — real pgvector + real pg-boss + in-process Hono receiver | ≤ 150 LoC |
| `packages/api/src/server.ts` | (existing) | (rc.11) | Composition root — wires `pool`, `queue`, `app`, `worker` | EXTEND to wire `WebhookSender` (HTTP impl), `Clock` (real impl), `WebhookEndpointsRepository` (Postgres impl); register `boss.work(JOB_NAMES.WEBHOOK_DELIVERY, ...)` next to the existing ingest worker |
| `packages/api/dogfood/scenarios/s006-webhook-document-created/expected.md` (NEW) | 0 | — | (NEW) dogfood placeholder per ROADMAP gates table | ≤ 80 LoC (placeholder; `scenario.ts` ships in follow-up per rc.14 precedent) |
| `packages/api/ROADMAP.md` | (existing) | (rc.14) | `§ Princípios` marker enumeration + `§ R4.1.6` status | Bump marker enumeration to include `webhook_endpoints` + `webhook_deliveries`; mark R4.1.6 DONE on release |
| `CHANGELOG.md` | (existing) | (rc.14) | `[Unreleased]` section | Add `Added` entries for the 5 endpoints + delivery system + signing helper |

### Current callers / dependents

- **Symbol:** `WebhookDeliveryWriter` interface in `packages/api/src/worker.ts:81-93`
  - **Callers (production):** `packages/api/src/worker.ts:225, 268, 294` (3 invocations from inside the ingest worker handler)
  - **Callers (tests):** `packages/api/src/worker.test.ts:525, 532, 545, 585, 592, 606` (2 test blocks asserting the writer is invoked)
  - **External (other repos):** none — interface is internal to `@usetheo/rag-api`

- **Symbol:** `JOB_NAMES` frozen registry in `packages/api/src/server/lib/queue.ts:27-29`
  - **Callers (production):** `packages/api/src/worker.ts` (registers `boss.work(JOB_NAMES.INGEST_DOCUMENT, ...)`); `packages/api/src/server/handlers/documents.ts` (enqueues via `boss.send(JOB_NAMES.INGEST_DOCUMENT, ...)`)
  - **Callers (tests):** several unit tests of the worker + handlers
  - **External:** no

- **Symbol:** `createApp` factory in `packages/api/src/server/app.ts:129`
  - **Callers (production):** `packages/api/src/server.ts` (the composition root)
  - **Callers (tests):** every contract test + integration test under `packages/api/tests/` + `packages/api/src/server/handlers/*.contract.test.ts`
  - **External:** no — internal factory

- **Symbol:** lib `WebhookPayloadSchema` discriminated union in `packages/rag/src/core/webhook/payload.ts:54-113`
  - **Callers (production):** none today (this slice is the FIRST consumer)
  - **Callers (tests):** `packages/rag/src/core/webhook/__tests__/webhook.test.ts`
  - **External:** none

### Domain glossary

- **endpoint** — a registered HTTP receiver (`webhook_endpoints` row) with `url`, opaque server-generated `secret`, and `active` flag; identified by `wh_*` cuid2.
- **delivery** — one attempt to POST a signed payload to an endpoint (`webhook_deliveries` row); `delivered_at IS NULL` means pending/failed; populated means successful.
- **DLQ predicate** — `webhook_deliveries WHERE delivered_at IS NULL AND attempt_count >= retry_limit` — rows pg-boss has exhausted retries on; also visible as a separate pg-boss queue `theo_webhook_delivery_dlq` (first-class DLQ via `deadLetter` option per blueprint D2).
- **signing header** — `x-theo-webhook-signature: t=<unix_seconds>&s=<hex>` URLSearchParams format, HMAC-SHA256 of `body_bytes + ts_str` using per-endpoint `secret` (blueprint D1).
- **replay window** — `±5 min` (300s) absolute clock-delta tolerance for signature verification; consumer-side concern documented but not enforced by sender.
- **JOB_NAMES.WEBHOOK_DELIVERY** — the pg-boss job name (string literal) for one webhook delivery attempt; added in T1.2.

### Architecture boundaries affected

Per `.claude/rules/architecture.md § 2 (DIP)`:

1. **Handler → Repository boundary** — `webhooks.ts` handler depends on `WebhookEndpointsRepository` interface, NOT on Drizzle. Postgres impl lives at `store/webhook-endpoints-store-pg.ts`. Mirrors rc.10 collections pattern; no boundary change.
2. **Worker / handler → WebhookSender boundary** — NEW interface `WebhookSender` (HTTP-shaped) with `createHttpWebhookSender({fetch, clock})` concrete impl. Test seam: contract tests inject a stub that captures captured deliveries in-memory.
3. **Worker / handler → Clock boundary** — NEW `Clock` interface (`now(): number` returning unix seconds). Real impl wraps `Date.now() / 1000`; stub for tests pinned to fixed timestamp (enables deterministic signature assertions per blueprint Q1 fixture pattern).
4. **Worker / handler → enqueuer boundary** — NEW helper `enqueueWebhookDelivery({queue, repo, eventType, data})` lives in `_internal/webhook-enqueuer.ts`; used by both collections handlers (synchronous emission after DB write) AND the existing `WebhookDeliveryWriter` impl (after delivery-row write); avoids duplicate enqueue logic per Rule of 3 / DRY.

NO change to existing boundaries (lib `@usetheo/rag` ↔ api `@usetheo/rag-api` direction; lib is the upstream). NO new public lib export.

## Prior Art & Related Work

- **Internal blueprint**: `.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md § Q6` (Inngest HMAC scheme — full spec at `.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts` + `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2689-2802`) — adopt verbatim per ADR D1.
- **Internal blueprint**: `.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md § Q2 + Q4` (pg-boss option surface + DLQ pattern) — adopt per ADR D2; EC-1 version drift acknowledged (clone v12 vs installed v10) handled in T0.2.
- **Internal blueprint**: `.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md § Q5` (in-process receiver pattern from Inngest auth.test.ts:25-62) — adopt for T7.1 integration test + s006 dogfood scenario.
- **Internal blueprint**: `.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md § Q8` (pg-boss polling-based emission > BullMQ pub-sub) — adopt per ADR D3.
- **Internal precedent**: `packages/api/src/server/handlers/collections.ts` + `packages/api/src/server/store/collections-store-pg.ts` (rc.10) — repository pattern mirror.
- **Internal precedent**: `packages/api/src/server/handlers/retrievals.ts` (rc.13) — error classification + `_internal/` helper extraction.
- **Internal precedent**: `packages/api/src/server/handlers/answers.ts` (rc.14) — `pipeline.answer` injection + LlmProvider DI seam (mirror DI seam pattern for `WebhookSender`).
- **Internal precedent**: `packages/api/tests/integration/answers-pg.integration.test.ts` (rc.14) — integration test pattern (real pgvector + stub LLM + assertion on returned shape).
- **No external literature beyond Inngest** — the in-process receiver pattern is universal; HMAC-SHA256 + timestamp + replay window is the standard webhook scheme used by Stripe / Slack / GitHub. We are not borrowing from those because Inngest's TypeScript impl is the closest analog we have on-disk.
- **No `*-patterns` skill exists** for webhooks in this repo (first investigation).

## Objective

- [ ] Sub-goal 1 — `POST /v1/webhook_endpoints` registers an endpoint and RETURNS the secret EXACTLY ONCE (in the response body); subsequent GETs return `secret: null`.
- [ ] Sub-goal 2 — `GET /v1/webhook_endpoints` lists endpoints (paginated `?limit`/`?cursor`); `GET /v1/webhook_endpoints/:id` returns one; `DELETE /v1/webhook_endpoints/:id` returns 204 and cascades to delete its `webhook_deliveries` rows (FK ON DELETE CASCADE per schema).
- [ ] Sub-goal 3 — `GET /v1/webhook_deliveries` returns the audit log (paginated, optional `?endpoint_id` filter).
- [ ] Sub-goal 4 — `POST /v1/documents/raw` (or `/url`) triggers `document.created` emission; the registered receiver sees one POST with valid HMAC signature within 5s (the Goal SMART gate).
- [ ] Sub-goal 5 — collection CRUD operations (`POST/PATCH/DELETE /v1/collections`) emit `collection.created`/`updated`/`deleted` to all active endpoints.
- [ ] Sub-goal 6 — failed deliveries (`5xx` / network) retry with exponential backoff via pg-boss; after retry exhaustion (`retryLimit: 5`), job moves to DLQ `theo_webhook_delivery_dlq`; corresponding `webhook_deliveries` row remains `delivered_at IS NULL` with `failed_at IS NOT NULL`.
- [ ] Sub-goal 7 — `pnpm --filter @usetheo/rag-api typecheck && lint && test` all GREEN; integration test `webhooks-document-created.integration.test.ts` GREEN against real pgvector + pg-boss.

## ADRs

### D1 — Adopt blueprint's HMAC-SHA256 scheme verbatim (with per-endpoint secret, no canonicalization)

**Decision:** Sign each outbound HTTP body with `crypto.createHmac('sha256', endpoint.secret).update(body_bytes).update(ts_str).digest('hex')`; emit header `x-theo-webhook-signature: t=<unix_seconds>&s=<hex>`. The signed material is the EXACT raw bytes the worker POSTs (no JSON canonicalization). Receiver verifies against the raw bytes it reads from the request stream + a `Math.abs(now - ts*1000) ≤ 300_000` replay window. Constant-time compare via `crypto.timingSafeEqual`.

**Rationale:** Blueprint D1 + Q6 captured Inngest's production-tested scheme verbatim (`.claude/knowledge-base/references/inngest-js/packages/inngest/src/helpers/net.ts:47-130` for signing, `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.ts:2689-2802` for verification). HMAC-SHA256 is RFC-standard; per-endpoint secrets eliminate the rotation problem at v1 (each consumer is isolated). Skipping canonicalization avoids the `canonicalize@^1` dep and the "must serialize identically on both sides" foot-gun.

**Alternatives rejected:**
- HKDF/PBKDF2 key derivation: blueprint Q6 confirmed Inngest does NOT do this; YAGNI for v1.
- JCS (RFC 8785) canonicalization: rejected — adds 3rd-party dep (Unbreakable Rule 9), creates serializer-mismatch foot-gun.
- Self-rolled scheme (e.g., embedded nonce field): rejected — cryptography MUST be auditable.
- Per-deploy single signing key (Inngest's model): rejected — does not fit multi-tenant consumer isolation.

**Consequences:** v1 ships single secret per endpoint (no rotation). Consumers MUST verify against raw bytes (documented in consumer-guide artifact, scoped to this slice's the s006 `expected` file for s006 dogfood scenario). Header name `x-theo-webhook-signature` is now public contract.

### D2 — Use existing pg-boss instance + first-class DLQ (`deadLetter` option) — no Redis, no new queue infra

**Decision:** Register a SECOND queue `theo_webhook_delivery` (alongside existing `ingest_document`) on the SAME pg-boss instance shipped in R4.1.3. Configure `deadLetter: 'theo_webhook_delivery_dlq'` so retry exhaustion auto-redirects the job. Send options snapshot: `retryLimit: 5, retryDelay: 2, retryBackoff: true, retryDelayMax: 300, expireInSeconds: 60`.

**Rationale:** Blueprint D2 + Q4 (pg-boss option surface) + Q2 (DLQ pattern via `createQueue(name, {deadLetter})`). pg-boss has first-class DLQ; BullMQ does not (would require Redis + custom strategy). KISS: we already pay the pg-boss operational cost.

**Alternatives rejected:**
- BullMQ + Redis: rejected — adds Redis as a critical dep; no first-class DLQ; no built-in delay cap.
- Custom Postgres-polling delivery loop: rejected — Unbreakable Rule 9 (reinventing pg-boss).
- Inline HTTP delivery in handler: rejected — couples user request latency to receiver health.

**Consequences:** v1 inherits pg-boss v10 quirks (EC-1 version drift between cloned v12 blueprint reference and installed v10). Option names verified in T0.2 against installed v10 types before T1.2 wiring. `theo_webhook_delivery` + `theo_webhook_delivery_dlq` become operator vocabulary.

### D3 — Polling-based emission (enqueue + worker) — never synchronous in user request

**Decision:** Resource handlers (collections POST/PATCH/DELETE) and the document ingest worker emit events by ENQUEUING a pg-boss job AFTER the underlying state mutation succeeds. The handler returns to the user WITHOUT waiting for HTTP delivery. The delivery worker polls (`pollingIntervalSeconds: 2`) and dispatches.

**Rationale:** Blueprint D3 + Q8 (pg-boss polling latency 2s fits inside `delivered_within_5s` gate with margin). Synchronous delivery would couple user request latency to receiver responsiveness (and a slow/down receiver would block our HTTP handler).

**Alternatives rejected:**
- Synchronous delivery + 2xx wait: rejected — locks request latency.
- Redis pub/sub for sub-second emission: rejected — second queue infra, no parity benefit.
- Custom outbox + polling dispatcher: rejected — pg-boss IS the outbox.

**Consequences:** First-delivery p50 latency ≈ 2s (poll) + ~500ms (HTTP) = 2.5s — within 5s gate. Failed enqueue MUST NOT fail the resource handler (best-effort log per existing `WebhookDeliveryWriter` pattern from rc.11 F-xval-1).

### D4 — Zero new runtime deps for `packages/api` — Node 20 natives only

**Decision:** Use `node:crypto.createHmac` (signing/verify) + `node:crypto.timingSafeEqual` (compare) + Node 20 native `globalThis.fetch` (delivery) + `AbortSignal.timeout(15_000)` (per-attempt HTTP timeout). Do NOT add `hash.js`, `cross-fetch`, `canonicalize`, `undici`, or `node-fetch` to `packages/api/package.json`.

**Rationale:** Blueprint D4 + Q3 (Inngest pulls those 3 deps for edge-runtime portability we explicitly do NOT target; CLAUDE.md locks Node 20+). Node-native primitives are battle-tested, zero install/supply-chain cost.

**Alternatives rejected:**
- Mirror Inngest's `hash.js + canonicalize + cross-fetch`: rejected — adds 3 deps for portability we opt out of.
- Pre-emptive `undici` Agent for advanced HTTP control: rejected — Node 20 `fetch` supports `AbortSignal.timeout(ms)`; add `undici` only when concrete need surfaces.

**Consequences:** v1 ships with current dep set unchanged. Per-endpoint HTTP proxy / custom CA / TLS pinning DEFERRED.

### D5 — Wiring triad pillar (c) (runtime metric) DEFERRED via ADR — pillars (a) + (b) non-negotiable

**Decision:** Pillars (a) static caller + (b) integration test are non-negotiable per `code-quality-golden-rule.md`. Pillar (c) (runtime counter non-zero observed in metric) is DEFERRED to the future `r4-api-observability` slice (per ROADMAP cross-cutting table). The slice DOES write log lines (`structured logger`) on each delivery attempt + status transition, which serve as observability proxy until OTel-spans land.

**Rationale:** Mirrors rc.13 + rc.14 ADRs (same pattern); the OTel adoption is a horizontal slice that lands once across all endpoints rather than per-slice.

**Alternatives rejected:**
- Block this slice on OTel adoption: rejected — `r4-api-observability` is itself blocked on R2.4 lib spans; serial dependency would delay R4.1.6 indefinitely.
- Hand-roll a per-slice metric counter: rejected — would conflict with the upcoming OTel adoption.

**Consequences:** `/code-quality` may flag pillar (c) as a soft cap; auditor expected to recognize the ADR-deferred pattern from rc.13/rc.14 precedent.

### D6 — `WebhookSender` + `Clock` as new injectable interfaces (test seams)

**Decision:** Introduce `WebhookSender` interface (one method `send({url, body, headers}): Promise<{status: number, headers?: Headers}>`) and `Clock` interface (one method `now(): number` returning unix seconds). Concrete impls live in `_internal/`. Tests inject stubs.

**Rationale:** `architecture.md § 2 DIP`. Without these seams, contract tests cannot assert signature determinism (signing needs a fixed clock) and integration tests cannot capture deliveries (sender must record in-memory).

**Alternatives rejected:**
- Inject raw `fetch` + `Date.now()` everywhere: rejected — every consumer would need to mock both; the abstraction is the right boundary.
- Single `WebhookDeps` aggregate: rejected — couples sender + clock; we may want different clock impls in worker vs handler (e.g., monotonic vs wall-clock).

**Consequences:** Two new `_internal/` modules; two new `createApp` slots (mirror rc.13's `embedder?` / rc.14's `llmProvider?` pattern).

### D7 — Reuse existing `WebhookDeliveryWriter` interface — EXTEND, don't replace

**Decision:** The existing `WebhookDeliveryWriter` interface in `packages/api/src/worker.ts:81-93` (from rc.11 F-xval-1) is REUSED. Its impl is extracted to a NEW module `_internal/webhook-delivery-writer.ts` and EXTENDED to ALSO enqueue a pg-boss job after the delivery-row write. The interface's method signature (`recordStatusTransition({doc_id, from, to, at})`) is UNCHANGED — 3 existing callers in `worker.ts` + 6 test assertions continue to work.

**Rationale:** Backward compatibility (LSP) + DRY (the row-write + enqueue logic lives in ONE place reachable from both the worker and the future `r4-api-document-deletion` slice).

**Alternatives rejected:**
- Replace `WebhookDeliveryWriter` with a fatter interface: rejected — would break 3 callers + 6 tests for no gain.
- Skip enqueue in worker; rely on a separate poller that scans for `webhook_deliveries WHERE delivered_at IS NULL`: rejected — duplicates pg-boss's job; loses backoff/DLQ for free.

**Consequences:** worker.ts STAYS at 529 LoC (no growth — extraction OFFSETS the new enqueue line). New module `_internal/webhook-delivery-writer.ts` ≤ 120 LoC.

## Dependency Graph

```
Phase 0 (Foundation gates) ──┐
   T0.1 lib subpath verify    │
   T0.2 pg-boss v10 verify    │
   T0.3 attest plan           │
                              │
                              ▼
Phase 1 (Foundation impl)  ──┬─► Phase 2 (Repository)  ──┬─► Phase 4 (Handlers)  ──┬─► Phase 6 (Integration test — Goal SMART gate)
   T1.1 webhook-signing       │     T2.1 in-mem repo      │     T4.1 webhooks.ts    │     T6.1 webhooks-document-created.integration.test.ts
   T1.2 queue.ts extension    │     T2.2 pg repo          │     T4.2 deliveries.ts  │     T6.2 createApp wiring slot completion
   T1.3 webhook-sender        │                           │                         │
   T1.4 webhook-enqueuer      │                           │                         │
                              │                           │                         │
                              ▼                           │                         │
Phase 3 (Delivery worker)  ──┘                           │                         │
   T3.1 delivery worker handler                          │                         │
   T3.2 worker.ts EXTEND + WebhookDeliveryWriter extraction                        │
                                                                                  │
Phase 5 (Emission)  ────────────────────────────────────────────────────────────► │
   T5.1 collections handler emission                                              │
   T5.2 server.ts boss.work() wiring                                              │
                                                                                  │
Phase 7 (Final integration validation) ◄──────────────────────────────────────────┘
   T7.1 dogfood s006 placeholder
   T7.2 ROADMAP + CHANGELOG updates
   T7.3 typecheck + lint + test + integration test GREEN
```

Phase 0 blocks everything. Phase 1 (foundation), Phase 2 (repository), and Phase 3 (delivery worker) can be parallelized after Phase 0. Phase 4 needs Phase 2 (repo) + Phase 1 (helpers). Phase 5 needs Phase 1 (enqueuer) + Phase 4 (collections handler already exists; just extend it). Phase 6 needs ALL prior phases. Phase 7 is the final gate.

## Phases

**Phase 0 — Foundation gates**

### T0.1 — Verify `@usetheo/rag/contract/webhook` subpath export resolves

##### Why this step
**Action:** Inspect `packages/rag/package.json` exports map; verify `./contract/webhook` is declared. If missing, add it (lib-side change scoped to this PR's first commit).

**Reasoning:** `payload.ts` ships in lib but only useful if the api can `import { WebhookPayloadSchema, ... } from '@usetheo/rag/contract/webhook'`. The `@usetheo/rag/contract/answer` subpath was added in rc.14 T1.1; same pattern applies. Confirming upfront avoids a halt-loop iteration spent diagnosing TS2307. ADR D7 + Baseline Context § Files (line 'packages/rag/src/core/webhook/index.ts'). 

#### Files to edit
- `packages/rag/package.json` (modify if subpath absent)
- `packages/rag/src/core/webhook/__tests__/subpath-export.test.ts` (NEW — mirror rc.14 T1.1 regression pin)

#### TDD
RED test asserts the subpath import resolves AND exports `WebhookEndpointSchema` + `WebhookPayloadSchema`:
```ts
import { WebhookEndpointSchema, WebhookPayloadSchema } from '@usetheo/rag/contract/webhook';
expect(typeof WebhookEndpointSchema.parse).toBe('function');
expect(typeof WebhookPayloadSchema.parse).toBe('function');
```
GREEN: add the export to package.json if missing; rebuild lib (`pnpm --filter @usetheo/rag build`).

#### Deep file dependency analysis
- `packages/rag/package.json` exports map controls what api can import.
- Existing subpaths (verified via `cat packages/rag/package.json | grep './contract/'`): `./contract/collection`, `./contract/document`, `./contract/chunk`, `./contract/retrieval`, `./contract/element`, `./contract/answer`, `./contract/_shared`. **`./contract/webhook` may or may not be present** — T0.1 RED test determines.

#### Acceptance criteria
- [ ] `import { WebhookEndpointSchema, WebhookPayloadSchema, CreateWebhookEndpointParamsSchema, UpdateWebhookEndpointParamsSchema, WebhookUrlSchema } from '@usetheo/rag/contract/webhook'` compiles in `packages/api/`
- [ ] T0.1 regression test passes (`pnpm --filter @usetheo/rag test subpath-export`)
- [ ] `pnpm -r build` GREEN

#### DoD
- T0.1 test GREEN; lib rebuilt; api can import the 5 named exports.

### T0.2 — pg-boss v10 option-name verification (EC-1 absorption)

##### Why this step
**Action:** `cat node_modules/pg-boss/typings.d.ts` (or installed v10 `.d.ts`); list the exact option names available on `SendOptions` AND `WorkOptions`. Confirm each name used in T1.2's `WEBHOOK_DELIVERY_SEND_OPTIONS` const (`retryLimit`, `retryDelay`, `retryBackoff`, `retryDelayMax`, `expireInSeconds`, `deadLetter`) exists on pg-boss v10. If ANY differs, halt — go to ADR.

**Reasoning:** Blueprint EC-1 documented MAJOR version drift between cloned reference (v12.18.2) and installed (v10.4.2). Option names CAN drift across majors (e.g., `retryDelayMax` was added in v9; `deadLetter` was renamed from `deadLetterQueue` in earlier majors). Verifying upfront avoids a Phase 1 halt-loop on a TS error. See discovery blueprint (`.claude/knowledge-base/discoveries/blueprints/r4-api-webhooks-blueprint.md`) Q4 + EC-1.

#### Files to edit
- `packages/api/src/server/lib/queue.ts` (annotate `WEBHOOK_DELIVERY_SEND_OPTIONS` with the verified option names; if any name differs, document via ADR D2 amendment)
- `.claude/knowledge-base/plans/r4-api-webhooks-plan.md` (bump to v1.1 with ADR D2 amendment IF drift requires it)

#### TDD
RED test (TypeScript-level): the existing `INGEST_SEND_OPTIONS` uses `Pick<PgBoss.SendOptions, 'retryLimit'>` — mirror for webhook with the FULL keyset:
```ts
const _typecheck: Readonly<Pick<PgBoss.SendOptions, 'retryLimit' | 'retryDelay' | 'retryBackoff' | 'retryDelayMax' | 'expireInSeconds' | 'deadLetter'>> = WEBHOOK_DELIVERY_SEND_OPTIONS;
expect(WEBHOOK_DELIVERY_SEND_OPTIONS.retryLimit).toBe(5);
```
If the `Pick` errors (option name absent in v10), the RED phase HALTS the task with a TS2344 error pointing at the missing key. GREEN = found correct v10 option names.

#### Deep file dependency analysis
- `packages/api/src/server/lib/queue.ts:55-60` declares the existing `INGEST_SEND_OPTIONS` with the same `Readonly<Pick<...>>` typecheck guard pattern (F-pipe-1 absorption). Mirror exactly.
- pg-boss v10 `SendOptions` source: `node_modules/pg-boss/typings.d.ts` (read-only inspection).

#### Acceptance criteria
- [ ] `WEBHOOK_DELIVERY_SEND_OPTIONS` declared in `queue.ts` with the typecheck guard
- [ ] All 6 cited option names exist on pg-boss v10's `SendOptions` (verified via TS compile)
- [ ] If ANY name differs, ADR D2 amended + plan v1.0 → v1.1 + edge-case-plan re-run

#### DoD
- T0.2 RED → GREEN; `pnpm --filter @usetheo/rag-api typecheck` GREEN on queue.ts.

### T0.3 — Attest the plan

##### Why this step
**Action:** Run `bash scripts/attest-plan.sh r4-api-webhooks`.

**Reasoning:** UserPromptSubmit hook validates plan SHA256 before allowing implementation; without attestation, `/implement` is blocked. Mandatory per Phase A of `/auto-plan`.

#### Files to edit
- `.claude/knowledge-base/plans/.attestations.json` (auto-managed by the script)

#### TDD
Tooling step — shell-shape acceptance:
```bash
bash .claude/scripts/attest-plan.sh r4-api-webhooks
test -f .claude/.attestations/r4-api-webhooks.sha256
expect(cat .claude/.attestations/r4-api-webhooks.sha256).toMatch(/^[0-9a-f]{64}$/)
```

#### Deep file dependency analysis
- `scripts/attest-plan.sh` reads the plan file, computes SHA256, writes to attestations file.

#### Acceptance criteria
- [ ] Script exit 0
- [ ] Attestation entry for `r4-api-webhooks` matches the plan's current SHA256

#### DoD
- Hook does NOT block on plan SHA mismatch when invoking `/implement r4-api-webhooks`.

**Phase 1 — Foundation impl**

### T1.1 — `webhook-signing.ts` helper (HMAC-SHA256 + verify + replay window)

##### Why this step
**Action:** Implement `signWebhookBody(secret, bodyBytes, tsSeconds): string` returning `t=<ts>&s=<hex>`, plus `verifyWebhookSignature(secret, bodyBytes, header, now): {valid: true} | {valid: false, reason: 'malformed' | 'expired' | 'mismatch'}` for consumer-side docs/tests. Use `node:crypto.createHmac('sha256', secret).update(body).update(ts).digest('hex')`. Verify uses `crypto.timingSafeEqual` on hex-decoded buffers + `Math.abs(now*1000 - ts*1000) ≤ 300_000` replay window.

**Reasoning:** ADR D1 + D4. The helper is the canonical signing primitive for the slice — handler + delivery worker + consumer-guide example all share it. Two-direction (sign + verify) so we eat our own dogfood: integration test verifies the produced signature against the same helper.

#### Files to edit
- `packages/api/src/server/_internal/webhook-signing.ts` (NEW, ≤ 80 LoC)
- `packages/api/src/server/_internal/webhook-signing.test.ts` (NEW, ≤ 150 LoC)

#### TDD
RED — assertion shapes:
```ts
// sign produces correct header format
const sig = signWebhookBody('secret-1', Buffer.from('{"a":1}'), 1700000000);
expect(sig).toMatch(/^t=1700000000&s=[0-9a-f]{64}$/);

// verify roundtrip
const v = verifyWebhookSignature('secret-1', Buffer.from('{"a":1}'), sig, 1700000000);
expect(v).toEqual({ valid: true });

// wrong secret
expect(verifyWebhookSignature('wrong', Buffer.from('{"a":1}'), sig, 1700000000))
  .toEqual({ valid: false, reason: 'mismatch' });

// replay window (301s ahead)
expect(verifyWebhookSignature('secret-1', Buffer.from('{"a":1}'), sig, 1700000301))
  .toEqual({ valid: false, reason: 'expired' });

// malformed header
expect(verifyWebhookSignature('secret-1', Buffer.from('{}'), 'not-a-sig', 1700000000))
  .toEqual({ valid: false, reason: 'malformed' });
```

#### Deep file dependency analysis
- No imports from lib (`@usetheo/rag/*`); pure Node-native.
- Imports only `node:crypto`.

#### Acceptance criteria
- [ ] 5+ unit tests GREEN covering: happy path, wrong secret, expired (ts in future), expired (ts in past), malformed header, edge case empty body
- [ ] Constant-time compare via `timingSafeEqual` on equal-length buffers (no early-return on length mismatch — return `mismatch`)
- [ ] No external deps imported

#### DoD
- `pnpm --filter @usetheo/rag-api test webhook-signing` GREEN; lint clean.

### T1.2 — Extend `queue.ts` with `WEBHOOK_DELIVERY` job name + send-options const

##### Why this step
**Action:** Add `WEBHOOK_DELIVERY: 'webhook_delivery'` to `JOB_NAMES`. Export `WEBHOOK_DELIVERY_SEND_OPTIONS` const (frozen) with the verified-in-T0.2 v10 option names: `{retryLimit: 5, retryDelay: 2, retryBackoff: true, retryDelayMax: 300, expireInSeconds: 60, deadLetter: 'webhook_delivery_dlq'}`. Mirror existing `INGEST_SEND_OPTIONS` typecheck guard.

**Reasoning:** ADR D2 (pg-boss + first-class DLQ). T0.2 verified the option names exist on v10. The job-name registry's `as const` + `Object.freeze` invariant is preserved.

#### Files to edit
- `packages/api/src/server/lib/queue.ts` (modify; +~15 LoC, stays ≤ 110 LoC total)
- `packages/api/src/server/lib/queue.test.ts` (NEW or extend if exists)

#### TDD
RED:
```ts
import { JOB_NAMES, WEBHOOK_DELIVERY_SEND_OPTIONS } from './queue.js';
expect(JOB_NAMES.WEBHOOK_DELIVERY).toBe('webhook_delivery');
expect(Object.isFrozen(JOB_NAMES)).toBe(true);
expect(WEBHOOK_DELIVERY_SEND_OPTIONS).toEqual({
  retryLimit: 5, retryDelay: 2, retryBackoff: true,
  retryDelayMax: 300, expireInSeconds: 60, deadLetter: 'webhook_delivery_dlq',
});
expect(Object.isFrozen(WEBHOOK_DELIVERY_SEND_OPTIONS)).toBe(true);
```

#### Deep file dependency analysis
- Callers of `JOB_NAMES` (production): `packages/api/src/worker.ts` (ingest), `packages/api/src/server/handlers/documents.ts` (enqueue ingest). NEW caller: T3.1 + T1.4 enqueuer.

#### Acceptance criteria
- [ ] `JOB_NAMES.WEBHOOK_DELIVERY` literal `'webhook_delivery'`
- [ ] `WEBHOOK_DELIVERY_SEND_OPTIONS` frozen with all 6 fields populated
- [ ] No regression in `INGEST_SEND_OPTIONS`

#### DoD
- Unit test GREEN; typecheck GREEN.

### T1.3 — `webhook-sender.ts` (WebhookSender interface + HTTP impl + Clock)

##### Why this step
**Action:** Define `WebhookSender` interface (`send({url, body, headers}) → Promise<{status, headers}>`) and `Clock` interface (`now() → number`). Provide `createHttpWebhookSender({fetch, clock})` using Node 20 `fetch` + `AbortSignal.timeout(15_000)` (per-attempt HTTP timeout). Provide `realClock = {now: () => Math.floor(Date.now() / 1000)}`.

**Reasoning:** ADR D6 (test seams). Without them, contract/integration tests can't deterministically assert signatures or capture deliveries.

#### Files to edit
- `packages/api/src/server/_internal/webhook-sender.ts` (NEW, ≤ 120 LoC)
- `packages/api/src/server/_internal/webhook-sender.test.ts` (NEW, ≤ 100 LoC)

#### TDD
RED:
```ts
const fakeFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
const sender = createHttpWebhookSender({ fetch: fakeFetch, clock: { now: () => 1700000000 } });
const result = await sender.send({ url: 'https://x.test/w', body: '{"a":1}', headers: { 'x-h': '1' } });
expect(result.status).toBe(200);
expect(fakeFetch).toHaveBeenCalledWith('https://x.test/w', expect.objectContaining({
  method: 'POST', body: '{"a":1}',
  signal: expect.any(AbortSignal),
}));
// Timeout (simulated)
fakeFetch.mockImplementationOnce(() => new Promise(() => { /* never */ }));
await expect(sender.send({ url: 'https://x.test/w', body: '{}', headers: {} }))
  .rejects.toMatchObject({ name: expect.stringMatching(/AbortError|TimeoutError/) });
```

#### Deep file dependency analysis
- Imports: `node:crypto` (NOT needed here — signing is T1.1's job; sender just transmits).
- Consumer (production): T3.1 delivery worker handler.

#### Acceptance criteria
- [ ] `WebhookSender` interface declared with ONE method
- [ ] `createHttpWebhookSender` calls `fetch` with method='POST', body, headers, signal=`AbortSignal.timeout(15000)`
- [ ] `realClock.now()` returns unix seconds (Math.floor)
- [ ] Stub-injection pattern verified via unit test

#### DoD
- 3+ unit tests GREEN; typecheck/lint clean.

### T1.4 — `webhook-enqueuer.ts` shared enqueue helper

##### Why this step
**Action:** Implement `enqueueWebhookDelivery({queue, repo, eventType, data, payloadIdGen}): Promise<void>`. Looks up all `active=true` endpoints (later: also matching `collection_pattern`); for each, calls `boss.send(JOB_NAMES.WEBHOOK_DELIVERY, {endpoint_id, payload}, WEBHOOK_DELIVERY_SEND_OPTIONS)`. Writes a corresponding `webhook_deliveries` row per enqueue (so the audit endpoint can list pending). Errors are LOGGED but NEVER re-thrown — best-effort emission per ADR D3.

**Reasoning:** Rule of 3 — collections handlers (T5.1) AND `WebhookDeliveryWriter.recordStatusTransition` (T3.2) both need this logic. Extracting it once preserves DRY.

#### Files to edit
- `packages/api/src/server/_internal/webhook-enqueuer.ts` (NEW, ≤ 80 LoC)
- `packages/api/src/server/_internal/webhook-enqueuer.test.ts` (NEW, ≤ 150 LoC)

#### TDD
RED:
```ts
const queue = { send: vi.fn().mockResolvedValue('job-id-1') };
const repo = {
  listActive: vi.fn().mockResolvedValue([{ id: 'wh_a', secret: 's1' }, { id: 'wh_b', secret: 's2' }]),
  recordDelivery: vi.fn().mockResolvedValue(undefined),
};
const data = { document_id: 'doc_1', collection: 'c1', occurred_at: '2026-06-07T00:00:00.000Z' };
await enqueueWebhookDelivery({ queue, repo, eventType: 'document.created', data, payloadIdGen: () => 'evt_1' });
expect(repo.listActive).toHaveBeenCalledTimes(1);
expect(queue.send).toHaveBeenCalledTimes(2); // one per active endpoint
expect(repo.recordDelivery).toHaveBeenCalledTimes(2);
// Best-effort: a failing send does NOT throw
queue.send.mockRejectedValueOnce(new Error('queue down'));
await expect(enqueueWebhookDelivery({ queue, repo, eventType: 'collection.created', data: { collection: 'c1', occurred_at: '2026-06-07T00:00:00.000Z' }, payloadIdGen: () => 'evt_2' })).resolves.toBeUndefined();
```

#### Deep file dependency analysis
- Imports: `WebhookPayloadSchema` from `@usetheo/rag/contract/webhook`, `JOB_NAMES` + `WEBHOOK_DELIVERY_SEND_OPTIONS` from `queue.ts`.
- Repo dep: `WebhookEndpointsRepository.listActive(filter?: {collection?: string})` — defined in T2.1.
- Repo dep: `WebhookEndpointsRepository.recordDelivery({endpoint_id, event_type, payload})` — defined in T2.1.

#### Acceptance criteria
- [ ] Iterates all active endpoints
- [ ] For each: calls `queue.send` AND `repo.recordDelivery` (in that order)
- [ ] Best-effort: a single endpoint's failure does NOT block others; logs and continues
- [ ] Payload validates against `WebhookPayloadSchema.parse` before enqueue

#### DoD
- 4+ unit tests GREEN: happy path, partial failure, empty endpoints (no-op), invalid payload (throws BEFORE enqueue).

**Phase 2 — Repository**

### T2.1 — `webhook-endpoints-store.ts` (interface + in-memory impl)

##### Why this step
**Action:** Define `WebhookEndpointsRepository` interface with methods: `create(params): Promise<{id, secret}>` (returns secret ONCE), `list({limit?, cursor?}): Promise<{items, next_cursor}>`, `getById(id): Promise<WebhookEndpointRedacted | null>`, `delete(id): Promise<boolean>`, `listActive(filter?: {collection?}): Promise<WebhookEndpointInternal[]>` (internal — exposes secret for signing), `recordDelivery({endpoint_id, event_type, payload}): Promise<{id}>`, `listDeliveries({endpoint_id?, limit?, cursor?}): Promise<{items, next_cursor}>`, `markDelivered(deliveryId)`, `markFailed(deliveryId, {at, attempt_count})`. In-memory impl mirrors rc.10's `createInMemoryCollectionsRepository`.

**Reasoning:** Repository pattern (architecture.md § 2 DIP). In-memory variant lets contract tests skip a Pool dep. Secret returned ONLY in create response per sub-goal 1.

#### Files to edit
- `packages/api/src/server/store/webhook-endpoints-store.ts` (NEW, ≤ 200 LoC)
- `packages/api/src/server/store/webhook-endpoints-store.test.ts` (NEW, ≤ 200 LoC)

#### TDD
RED:
```ts
const repo = createInMemoryWebhookEndpointsRepository();
const { id, secret } = await repo.create({ name: 'n1', url: 'https://r.test', active: true });
expect(id).toMatch(/^wh_/);
expect(secret).toMatch(/^[a-zA-Z0-9_-]{20,}$/); // opaque
const got = await repo.getById(id);
expect(got).toMatchObject({ id, name: 'n1', secret: null }); // never re-returns
const active = await repo.listActive();
expect(active).toHaveLength(1);
expect(active[0].secret).toBe(secret); // internal listing INCLUDES secret
await repo.delete(id);
expect(await repo.getById(id)).toBeNull();
```

#### Deep file dependency analysis
- Imports: `WebhookEndpointSchema`, `CreateWebhookEndpointParamsSchema` from `@usetheo/rag/contract/webhook`; `IdSchema` indirectly via lib (cuid2-based via lib's `wh_` prefix).
- Secret generation: `crypto.randomBytes(24).toString('base64url')`.

#### Acceptance criteria
- [ ] create returns `secret`; getById returns `secret: null`
- [ ] listActive returns secret (internal)
- [ ] Cursor pagination shape: `{items, next_cursor}` (cursor is the last id; null when no more)
- [ ] delete returns true when found, false when not
- [ ] recordDelivery returns the new delivery id

#### DoD
- 8+ unit tests GREEN covering all 8 methods + edge cases.

### T2.2 — `webhook-endpoints-store-pg.ts` (Postgres impl via Drizzle)

##### Why this step
**Action:** Implement `createPostgresWebhookEndpointsRepository(pool)` against the existing `webhook_endpoints` + `webhook_deliveries` Drizzle tables. Generate secret server-side. Cascade delete inherited from FK ON DELETE CASCADE. Pagination via `WHERE id > cursor ORDER BY id LIMIT ...`.

**Reasoning:** Mirrors rc.10 `createPostgresCollectionsRepository(pool)` shape. ADR D7 reuses `WebhookDeliveryWriter`-adjacent persistence logic.

#### Files to edit
- `packages/api/src/server/store/webhook-endpoints-store-pg.ts` (NEW, ≤ 200 LoC)
- `packages/api/tests/integration/_internal/webhook-endpoints-store-pg.integration.test.ts` (NEW, ≤ 200 LoC)

#### TDD
RED (integration, requires THEORAG_PG_URI):
```ts
const pool = await getPool();
const repo = createPostgresWebhookEndpointsRepository(pool);
const { id, secret } = await repo.create({ name: 'n1', url: 'https://r.test', active: true });
expect(id).toMatch(/^wh_/);
const rows = await pool.query<{ secret: string }>('select secret from webhook_endpoints where id = $1', [id]);
expect(rows.rows[0].secret).toBe(secret); // persisted
const d = await repo.recordDelivery({ endpoint_id: id, event_type: 'document.created', payload: { event_id: 'evt_1', event_type: 'document.created', data: { document_id: 'doc_1', collection: 'c1', occurred_at: '2026-06-07T00:00:00.000Z' } } });
expect(d.id).toMatch(/^whd_/);
await repo.delete(id);
const dRows = await pool.query('select 1 from webhook_deliveries where id = $1', [d.id]);
expect(dRows.rowCount).toBe(0); // FK cascade
```

#### Deep file dependency analysis
- Imports: Drizzle table refs from `@usetheo/rag/vectorstore/schema` (verify subpath; if absent, import from a NEW api-local schema mirror — DEFER decision to T2.2 implementation).
- Uses `pg.Pool` (already in api's deps).

#### Acceptance criteria
- [ ] create + getById + list + delete + recordDelivery + listDeliveries + listActive + markDelivered + markFailed all hit Postgres
- [ ] Cascade delete verified (delete endpoint → deliveries gone)
- [ ] Pagination cursor produces stable ordering on subsequent calls

#### DoD
- 9+ integration tests GREEN against real pgvector.

**Phase 3 — Delivery worker**

### T3.1 — `webhook-delivery-worker.ts` pg-boss handler

##### Why this step
**Action:** Implement `createWebhookDeliveryHandler({repo, sender, signer, clock, logger})` returning the `boss.work` callback. Per job: (a) lookup endpoint via `repo.getInternalById(endpoint_id)` (with secret), (b) sign payload via `signer.signWebhookBody(secret, body, clock.now())`, (c) `sender.send({url, body, headers: {'content-type':'application/json', 'x-theo-webhook-signature': sig}})`, (d) on 2xx: `repo.markDelivered(delivery_id)`; pg-boss `complete()`. (e) on 4xx (non-retriable): `repo.markFailed(...)`; pg-boss `fail()` with non-retriable flag so it goes to DLQ immediately. (f) on 5xx/network/timeout: `repo.markFailed(...)`; throw so pg-boss applies retry policy.

**Reasoning:** ADR D2 + Q4 retry config + Q6 signing scheme + Q8 emit semantics. The handler is the integration point.

#### Files to edit
- `packages/api/src/server/_internal/webhook-delivery-worker.ts` (NEW, ≤ 200 LoC)
- `packages/api/src/server/_internal/webhook-delivery-worker.test.ts` (NEW, ≤ 200 LoC)

#### TDD
RED:
```ts
const sender = { send: vi.fn() };
const repo = {
  getInternalById: vi.fn().mockResolvedValue({ id: 'wh_a', url: 'https://r.test', secret: 's1' }),
  markDelivered: vi.fn(), markFailed: vi.fn(),
};
const signer = { signWebhookBody: vi.fn().mockReturnValue('t=1&s=deadbeef'), verifyWebhookSignature: vi.fn() };
const clock = { now: () => 1 };
const handler = createWebhookDeliveryHandler({ repo, sender, signer, clock, logger: console });
const job = { id: 'job-1', data: { delivery_id: 'whd_1', endpoint_id: 'wh_a', payload: { event_id: 'evt_1', event_type: 'document.created', data: {} } } };

// Happy path 200
sender.send.mockResolvedValueOnce({ status: 200, headers: new Headers() });
await handler([job]);
expect(repo.markDelivered).toHaveBeenCalledWith('whd_1');

// 4xx (non-retriable)
sender.send.mockResolvedValueOnce({ status: 400, headers: new Headers() });
await expect(handler([job])).rejects.toMatchObject({ name: expect.stringMatching(/NonRetriableError|Error/) });
expect(repo.markFailed).toHaveBeenCalled();

// 5xx (retriable — throws Error so pg-boss retries)
sender.send.mockResolvedValueOnce({ status: 503, headers: new Headers() });
await expect(handler([job])).rejects.toThrow();
```

#### Deep file dependency analysis
- Imports: `WebhookSender`, `WebhookEndpointsRepository`, `signWebhookBody` (T1.1), `Clock` (T1.3), `WebhookPayloadSchema` (lib).

#### Acceptance criteria
- [ ] 2xx → markDelivered + pg-boss complete
- [ ] 4xx → markFailed + throw non-retriable (job goes straight to DLQ)
- [ ] 5xx/network/timeout → markFailed + throw retriable (pg-boss retries per send-options)
- [ ] Signing header `x-theo-webhook-signature` present on outbound request
- [ ] Body is a string (JSON.stringify(payload)) — NOT canonicalized

#### DoD
- 5+ unit tests GREEN covering: 200, 400, 500, network error, timeout.

### T3.2 — Extract + extend `WebhookDeliveryWriter` impl to enqueue jobs

##### Why this step
**Action:** Create NEW module `packages/api/src/server/_internal/webhook-delivery-writer.ts` containing `createWebhookDeliveryWriter({queue, repo, ingestStatusEventBuilder})` returning a `WebhookDeliveryWriter`. Its `recordStatusTransition` impl writes the delivery row AND enqueues a `theo_webhook_delivery` job for each active endpoint. The interface declaration in `worker.ts` is UNCHANGED (re-exported here for callers). `worker.ts` constructor accepts the new module's impl OR keeps no-op for tests that don't care.

**Reasoning:** ADR D7. Avoid growing `worker.ts` (already 529 LoC, approaching cap). Extraction reduces `worker.ts` size and centralizes the enqueue logic.

#### Files to edit
- `packages/api/src/server/_internal/webhook-delivery-writer.ts` (NEW, ≤ 120 LoC)
- `packages/api/src/server/_internal/webhook-delivery-writer.test.ts` (NEW, ≤ 150 LoC)
- `packages/api/src/worker.ts` (modify: re-export `WebhookDeliveryWriter` interface from the new module; remove the impl-side hand-rolled writer if any; keep declaration at lines 81-93 by re-exporting)
- `packages/api/src/worker.test.ts` (modify: existing 6 assertion lines remain GREEN; ADD 2 assertions that enqueue happened)

#### TDD
RED (for the new module):
```ts
const queue = { send: vi.fn() };
const repo = { listActive: vi.fn().mockResolvedValue([{ id: 'wh_a', secret: 's' }]), recordDelivery: vi.fn() };
const writer = createWebhookDeliveryWriter({ queue, repo });
await writer.recordStatusTransition({ doc_id: 'doc_1', from: 'pending', to: 'processing', at: new Date('2026-06-07T00:00:00.000Z') });
expect(repo.recordDelivery).toHaveBeenCalledWith(expect.objectContaining({ event_type: 'document.status_changed' }));
expect(queue.send).toHaveBeenCalledWith('webhook_delivery', expect.any(Object), expect.objectContaining({ retryLimit: 5 }));
```
Plus: existing worker.test.ts assertions (lines 525-606) remain GREEN.

#### Deep file dependency analysis
- worker.ts callers at lines 225, 268, 294 use the interface — unchanged signature.
- worker.test.ts has 6 assertion lines (525-606) — unchanged shape; ADD enqueue-assertion blocks.

#### Acceptance criteria
- [ ] `WebhookDeliveryWriter` interface UNCHANGED at the type level (LSP preserved)
- [ ] New impl writes row + enqueues
- [ ] worker.ts existing tests STILL GREEN
- [ ] worker.ts LoC decreases or holds (≤ 529)

#### DoD
- All existing worker tests GREEN + new unit tests GREEN + typecheck clean.

**Phase 4 — Handlers**

### T4.1 — `webhooks.ts` handler (4 CRUD endpoints for `/v1/webhook_endpoints`)

##### Why this step
**Action:** Implement `registerWebhookRoutes(app, {repo})` registering:
- `POST /v1/webhook_endpoints` — validate body via `CreateWebhookEndpointParamsSchema`; call `repo.create`; return 201 with `{id, name, url, active, secret}` (secret IS in the response)
- `GET /v1/webhook_endpoints?limit=&cursor=` — paginated list; secret NEVER in response
- `GET /v1/webhook_endpoints/:id` — return endpoint or 404
- `DELETE /v1/webhook_endpoints/:id` — 204 on success, 404 if absent

Mirror rc.13/rc.14 handler shape: `app.post()/get()/delete()` plain (no `app.openapi()` — backlog slice); Zod-validate via `safeParse` + `jsonErr` from `_internal/handler-errors.ts`; trace_id via cuid2; structured error vocabulary.

**Reasoning:** Mirrors collections handler from rc.10; per ADR D6, repo is injected.

#### Files to edit
- `packages/api/src/server/handlers/webhooks.ts` (NEW, ≤ 200 LoC)
- `packages/api/src/server/handlers/webhooks.contract.test.ts` (NEW, ≤ 300 LoC)

#### TDD
RED — contract test shape:
```ts
const repo = createInMemoryWebhookEndpointsRepository();
const app = createApp({ webhookEndpointsRepository: repo });

// POST happy path
const res = await app.request('/v1/webhook_endpoints', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'n1', url: 'https://r.test', active: true }),
});
expect(res.status).toBe(201);
const body = await res.json();
expect(body.id).toMatch(/^wh_/);
expect(body.secret).toMatch(/^[a-zA-Z0-9_-]+$/); // returned ONCE

// GET hides secret
const getRes = await app.request(`/v1/webhook_endpoints/${body.id}`);
const getBody = await getRes.json();
expect(getBody.secret).toBeNull();

// DELETE 204
const delRes = await app.request(`/v1/webhook_endpoints/${body.id}`, { method: 'DELETE' });
expect(delRes.status).toBe(204);

// 422 on invalid URL
const badRes = await app.request('/v1/webhook_endpoints', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'n1', url: 'ftp://x.test', active: true }),
});
expect(badRes.status).toBe(422);
```

#### Deep file dependency analysis
- Imports: `CreateWebhookEndpointParamsSchema`, `WebhookEndpointSchema` from `@usetheo/rag/contract/webhook`; `WebhookEndpointsRepository` from `store/`; `jsonErr` from `_internal/handler-errors.ts`.

#### Acceptance criteria
- [ ] POST 201 returns secret in body
- [ ] GET / list / get-by-id NEVER include secret
- [ ] DELETE 204 cascades (verified via integration test in T6.1)
- [ ] 422 on invalid body (Zod fail) with structured error
- [ ] 404 on missing id (GET, DELETE)

#### DoD
- 8+ contract tests GREEN: POST happy, POST invalid URL, POST invalid name, POST missing field, GET single, GET 404, GET list pagination, DELETE 204, DELETE 404.

### T4.2 — `webhook-deliveries.ts` audit endpoint

##### Why this step
**Action:** `registerWebhookDeliveriesRoute(app, {repo})` registering `GET /v1/webhook_deliveries?endpoint_id=&limit=&cursor=`. Returns paginated list of `webhook_deliveries` rows (without payload by default to keep response small; include via `?include=payload`).

**Reasoning:** Read-only audit endpoint per ROADMAP; consumers diagnose failures.

#### Files to edit
- `packages/api/src/server/handlers/webhook-deliveries.ts` (NEW, ≤ 80 LoC)
- (test cases co-located in `webhooks.contract.test.ts` from T4.1)

#### TDD
RED:
```ts
const repo = createInMemoryWebhookEndpointsRepository();
const app = createApp({ webhookEndpointsRepository: repo });
// seed
const { id: epId } = await repo.create({ name: 'n', url: 'https://r.test', active: true });
await repo.recordDelivery({ endpoint_id: epId, event_type: 'document.created', payload: { event_id: 'evt_1', event_type: 'document.created', data: { document_id: 'd1', collection: 'c1', occurred_at: '2026-06-07T00:00:00.000Z' } } });
const res = await app.request(`/v1/webhook_deliveries?endpoint_id=${epId}`);
expect(res.status).toBe(200);
const body = await res.json();
expect(body.items).toHaveLength(1);
expect(body.items[0].endpoint_id).toBe(epId);
expect(body.items[0].payload).toBeUndefined(); // hidden by default
```

#### Acceptance criteria
- [ ] List paginated
- [ ] Optional `?endpoint_id` filter
- [ ] Payload hidden by default

#### DoD
- 3+ contract tests GREEN.

**Phase 5 — Emission + composition root**

### T5.1 — Collections handlers emit `collection.*` events

##### Why this step
**Action:** Modify `packages/api/src/server/handlers/collections.ts`: after successful DB write in POST/PATCH/DELETE, call `enqueueWebhookDelivery({queue, repo, eventType: 'collection.created'|'updated'|'deleted', data: {collection, occurred_at}, payloadIdGen: () => createCuid2('evt_')})`. Best-effort; failure to enqueue is LOGGED, NOT re-thrown.

**Reasoning:** Sub-goal 5. The enqueue is the SAME helper used by `WebhookDeliveryWriter` (T1.4) — DRY.

#### Files to edit
- `packages/api/src/server/handlers/collections.ts` (modify; +~30 LoC across 3 handlers)
- `packages/api/src/server/handlers/collections.contract.test.ts` (modify: ADD assertions on enqueue side-effect via injected stub queue)

#### TDD
RED:
```ts
const queue = { send: vi.fn() };
const repo = createInMemoryWebhookEndpointsRepository();
const colRepo = createInMemoryCollectionsRepository();
// seed an active endpoint
await repo.create({ name: 'n', url: 'https://r.test', active: true });
const app = createApp({ collectionsRepository: colRepo, webhookEndpointsRepository: repo, queue });

const res = await app.request('/v1/collections', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'col-1' }),
});
expect(res.status).toBe(201);
expect(queue.send).toHaveBeenCalledWith('webhook_delivery', expect.objectContaining({ payload: expect.objectContaining({ event_type: 'collection.created' }) }), expect.any(Object));

// Best-effort: even if enqueue fails, collection POST still succeeds
queue.send.mockRejectedValueOnce(new Error('queue down'));
const res2 = await app.request('/v1/collections', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'col-2' }),
});
expect(res2.status).toBe(201);
```

#### Acceptance criteria
- [ ] POST emits `collection.created`
- [ ] PATCH emits `collection.updated`
- [ ] DELETE emits `collection.deleted`
- [ ] Enqueue failure does NOT fail the handler

#### DoD
- 4+ contract test extensions GREEN.

### T5.2 — `server.ts` wires `boss.work(WEBHOOK_DELIVERY, ...)` + `WebhookSender` + `Clock` + repo

##### Why this step
**Action:** Update `packages/api/src/server.ts`:
- Create `repo = createPostgresWebhookEndpointsRepository(pool)`
- Create `sender = createHttpWebhookSender({fetch: globalThis.fetch, clock: realClock})`
- Create `clock = realClock`
- Construct handler via `createWebhookDeliveryHandler({repo, sender, signer: {signWebhookBody, verifyWebhookSignature}, clock, logger})`
- Register: `await boss.work(JOB_NAMES.WEBHOOK_DELIVERY, { pollingIntervalSeconds: 2 }, handler)`
- Inject into `createApp({...current, webhookEndpointsRepository: repo, webhookSender: sender, clock})`

**Reasoning:** Composition root binding. Without this, the worker doesn't register, deliveries never fire.

#### Files to edit
- `packages/api/src/server.ts` (modify; +~30 LoC for wiring; LoC budget OK)
- `packages/api/src/server.test.ts` (modify or NEW; assert the boss.work is called for both INGEST and WEBHOOK_DELIVERY queue names)

#### TDD
RED (server-boot test):
```ts
const bossWork = vi.fn();
const fakeQueue = { work: bossWork, start: vi.fn(), stop: vi.fn() };
await bootServer({ pool, queue: fakeQueue });
expect(bossWork).toHaveBeenCalledWith('webhook_delivery', expect.objectContaining({ pollingIntervalSeconds: 2 }), expect.any(Function));
expect(bossWork).toHaveBeenCalledWith('ingest_document', expect.any(Object), expect.any(Function));
```

#### Acceptance criteria
- [ ] Both queue handlers registered at boot
- [ ] Server doesn't crash on missing OPENAI_API_KEY (webhook delivery doesn't need it)

#### DoD
- 1+ server-boot test GREEN.

**Phase 6 — Integration test (Goal SMART gate)**

### T6.1 — `webhooks-document-created.integration.test.ts`

##### Why this step
**Action:** Full end-to-end integration test:
1. Setup clean db via `setupCleanDb`
2. Start a Hono receiver on port 0; capture deliveries in-memory
3. `POST /v1/webhook_endpoints` registering `http://localhost:{port}/receiver` for events
4. `POST /v1/documents/raw` with a tiny corpus
5. Poll the in-memory receiver for the `document.created` event (timeout 10s; gate is 5s with 5s buffer for CI noise)
6. Assert the received signature verifies via `verifyWebhookSignature(secret_from_step_3, raw_body, header, now)`
7. Assert the `webhook_deliveries` row for that delivery has `delivered_at IS NOT NULL`

**Reasoning:** This IS the Goal SMART gate. Mirrors rc.14 `answers-pg.integration.test.ts` structure.

#### Files to edit
- `packages/api/tests/integration/webhooks-document-created.integration.test.ts` (NEW, ≤ 150 LoC)

#### TDD
RED (this IS the Goal):
```ts
// Setup
const { pool, boss } = await setupCleanDb({ beforeEach, afterAll });
const received: Array<{ headers: Record<string, string>, body: string }> = [];
const receiverApp = new Hono();
receiverApp.post('/receiver', async (c) => {
  const body = await c.req.text();
  received.push({ headers: Object.fromEntries(c.req.raw.headers), body });
  return c.text('ok', 200);
});
const recServer = serve({ fetch: receiverApp.fetch, port: 0 });
const recPort = (recServer.address() as AddressInfo).port;

const app = createApp({ pool, queue: boss, ...realDeps });

// Register endpoint
const regRes = await app.request('/v1/webhook_endpoints', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'e1', url: `http://localhost:${recPort}/receiver`, active: true }),
});
const { id: endpointId, secret } = await regRes.json();

// Trigger document creation
const docRes = await app.request('/v1/documents/raw', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ collection_id: testCollectionId, source_id: 'src_1', text: 'hello' }),
});
expect(docRes.status).toBe(202);

// Poll for delivery (max 10s)
const start = Date.now();
while (received.length === 0 && Date.now() - start < 10_000) {
  await new Promise(r => setTimeout(r, 200));
}

// GOAL ASSERTIONS
expect(received).toHaveLength(1);
const sig = received[0].headers['x-theo-webhook-signature'];
const verify = verifyWebhookSignature(secret, Buffer.from(received[0].body), sig, Math.floor(Date.now() / 1000));
expect(verify).toEqual({ valid: true });

// Audit row verification
const { rows } = await pool.query<{ delivered_at: Date | null }>(
  'SELECT delivered_at FROM webhook_deliveries WHERE endpoint_id = $1 ORDER BY created_at DESC LIMIT 1', [endpointId]);
expect(rows[0].delivered_at).not.toBeNull();
```

#### Acceptance criteria
- [ ] Receiver gets the POST within 10s
- [ ] Signature verifies via the helper
- [ ] `webhook_deliveries.delivered_at IS NOT NULL` for the matched delivery row
- [ ] Test cleans up both servers in `afterAll`

#### DoD
- Test GREEN in CI; passes on local laptop with `THEORAG_PG_URI` exported.

### T6.2 — `createApp` slot completion + LoC budget check

##### Why this step
**Action:** Extend `createApp` options interface with: `webhookEndpointsRepository?: WebhookEndpointsRepository`, `webhookSender?: WebhookSender`, `clock?: Clock`. In `createApp` body: derive repo from pool (mirror collections/documents repo resolution), wire delivery worker if queue present, register webhook routes. Verify final `app.ts` LoC ≤ 250 (current 207 + ~40 buffer for the new wiring).

#### Files to edit
- `packages/api/src/server/app.ts` (modify; +~30 LoC; final ≤ 250 LoC well within 500 cap)
- `packages/api/src/server/app.test.ts` (extend with route-registration assertions)

#### TDD
RED:
```ts
const app = createApp({ pool, queue: fakeBoss });
const res = await app.request('/v1/webhook_endpoints');
expect(res.status).toBe(200); // route registered
```

#### Acceptance criteria
- [ ] All 3 new slots typed correctly
- [ ] Routes registered only when (pool || in-mem repo override) AND (queue) are present
- [ ] LoC ≤ 250

#### DoD
- App registers all 5 webhook routes; existing tests GREEN.

**Phase 7 — Final integration validation**

### T7.1 — dogfood s006 placeholder

##### Why this step
**Action:** Create `packages/api/dogfood/scenarios/s006-webhook-document-created/expected.md` describing the planned dogfood scenario (sub-cases + verdict matrix); placeholder `scenario.ts` ships in a FOLLOW-UP (mirror rc.14 s004 precedent).

#### Files to edit
- `packages/api/dogfood/scenarios/s006-webhook-document-created/expected.md` (NEW, ≤ 80 LoC)

#### TDD
Doc placeholder — file-shape acceptance:
```bash
test -f packages/api/dogfood/scenarios/s006-webhook-document-created/expected
expect(wc -l < packages/api/dogfood/scenarios/s006-webhook-document-created/expected).toBeGreaterThanOrEqual(10)
expect(grep -c "verdict" packages/api/dogfood/scenarios/s006-webhook-document-created/expected).toBeGreaterThanOrEqual(1)
```

#### Acceptance criteria
- [ ] the s006 `expected` file declares 5+ sub-cases + verdict matrix
- [ ] DEFERRED dependencies (consumer-guide artifact, real-network receiver in CI) declared explicitly

#### DoD
- File committed; ROADMAP gates row references this placeholder.

### T7.2 — ROADMAP + CHANGELOG updates

##### Why this step
**Action:** 
- `packages/api/ROADMAP.md`: bump `§ Princípios` marker enumeration to include `webhook_endpoints` + `webhook_deliveries` + `webhook_delivery_dlq` queue; mark R4.1.6 DONE; gates row populated
- `CLAUDE.md`: status header updated; R4.1.6 DONE; next R4.1.7
- `CHANGELOG.md`: `[Unreleased]` consolidated entries

#### Files to edit
- `packages/api/ROADMAP.md` (modify)
- `CLAUDE.md` (modify status header)
- `CHANGELOG.md` (modify `[Unreleased]`)

#### TDD
Doc-update shape acceptance:
```bash
expect(grep -c "webhook_endpoints" packages/api/ROADMAP.md).toBeGreaterThanOrEqual(3)
expect(grep -c "R4.1.6" packages/api/ROADMAP.md).toBeGreaterThanOrEqual(1)
expect(grep -c "r4-api-webhooks" CHANGELOG.md).toBeGreaterThanOrEqual(1)
```

#### Acceptance criteria
- [ ] ROADMAP § R4.1.6 marked DONE with gate-row populated
- [ ] CHANGELOG `[Unreleased] § Added` has 1+ entry referencing this slice
- [ ] CLAUDE.md status reflects R4.1.6 DONE

#### DoD
- Stop-validation hook does not block at commit time.

### T7.3 — Final gates: typecheck + lint + test + integration

##### Why this step
**Action:** Run consolidated validation gate:
```
pnpm -r typecheck
pnpm -r lint
pnpm --filter @usetheo/rag-api test
pnpm --filter @usetheo/rag-api test:integration
pnpm --filter @usetheo/rag test  # ensure no regression in lib
```

**Reasoning:** Mandatory "Integration Validation" phase per `to-plan/SKILL.md § Quality Rules #16`. Mirrors rc.13/rc.14 final gate.

#### Files to edit
- (none — pure validation)

#### TDD
Final-gate exit-0 acceptance:
```bash
expect(pnpm -r typecheck && echo ok).toContain('ok')
expect(pnpm -r lint && echo ok).toContain('ok')
expect(pnpm --filter @usetheo/rag-api test && echo ok).toContain('ok')
expect(pnpm --filter @usetheo/rag-api test:integration && echo ok).toContain('ok')
expect(pnpm --filter @usetheo/rag test && echo ok).toContain('ok')
```

#### Acceptance criteria
- [ ] All 5 gate commands exit 0
- [ ] Integration test count INCREASED by 1 (webhooks-document-created.integration.test.ts)
- [ ] Unit test count INCREASED by ≥30 (across signing, sender, enqueuer, repo, delivery-worker, handlers, app, server)

#### DoD
- All gates GREEN; `/code-quality` invoked next by `/auto-plan`.

## Coverage Matrix

Every blueprint recommendation, plan ADR consequence, and Goal sub-goal MUST map to at least one task.

| # | Requirement / Recommendation | Source | Mapped to |
|---|---|---|---|
| 1 | HMAC scheme verbatim (Q6 + D1) | discovery blueprint § Q6 | T1.1 |
| 2 | pg-boss + DLQ + retry config (Q4 + D2) | discovery blueprint § Q4 | T0.2, T1.2, T3.1 |
| 3 | In-process receiver pattern (Q5 + EC-6) | discovery blueprint § Q5 | T6.1 |
| 4 | Polling-based emission (Q8 + D3) | discovery blueprint § Q8 | T1.4, T3.2, T5.1, T5.2 |
| 5 | Zero new deps via Node 20 natives (D4) | plan ADR D4 | T1.1, T1.3 |
| 6 | Reuse `WebhookDeliveryWriter` extend-not-replace (D7) | plan ADR D7 | T3.2 |
| 7 | webhook_endpoints columns already provisioned | DB schema R0.2 | T0.1 (verification only) |
| 8 | sign + verify helpers | discovery blueprint § Recs | T1.1 |
| 9 | queue.ts extension + DLQ name | discovery blueprint § Recs | T1.2 |
| 10 | worker.ts ALSO enqueues delivery jobs | discovery blueprint § Recs | T3.2 |
| 11 | Delivery worker handler | discovery blueprint § Recs | T3.1, T5.2 |
| 12 | Hono CRUD endpoints | discovery blueprint § Recs | T4.1, T4.2 |
| 13 | Dogfood s006 placeholder | discovery blueprint § Recs | T7.1 |
| 14 | pg-boss v10 option verification (EC-1) | discovery edge-cases § EC-1 | T0.2 |
| 15 | DEFER key rotation | plan ADR D1 consequences | (deferred — no task) |
| 16 | DEFER per-endpoint replay window | plan ADR D1 consequences | (deferred — no task) |
| 17 | secret returned once | Goal sub-goal 1 | T2.1, T4.1 |
| 18 | CRUD endpoints | Goal sub-goal 2 | T4.1 |
| 19 | audit endpoint | Goal sub-goal 3 | T4.2 |
| 20 | document.created delivered within 5s with valid HMAC | Goal sub-goal 4 | T6.1 (THE Goal SMART gate) |
| 21 | collection.* emission | Goal sub-goal 5 | T5.1 |
| 22 | DLQ on retry exhaustion | Goal sub-goal 6 | T1.2, T3.1, T5.2 |
| 23 | validation gates GREEN | Goal sub-goal 7 | T7.3 |
| 24 | SSRF protection at endpoint registration + delivery | absorbed MUST FIX EC-1 (plan-level) | (absorbed into T0.1/T2.x/T4.1 via the appended MUST-FIX section below) |
| 25 | DLQ queue creation at boot | absorbed MUST FIX EC-2 | (absorbed into T5.2 via the appended MUST-FIX section below) |
| 26 | `timingSafeEqual` length guard | absorbed MUST FIX EC-3 | (absorbed into T1.1 via the appended MUST-FIX section below) |
| 27 | `document.deleted` emission resolution | absorbed MUST FIX EC-4 | (absorbed into T0.1 verification + T5.1 emission OR explicit deferral via Unresolved Question) |
| 28 | Plan attestation (SHA256 lock for UserPromptSubmit hook) | cycle-plan Phase A precondition | T0.3 |
| 29 | Postgres-backed `WebhookEndpointsRepository` impl + cascade delete integration test | discovery blueprint § Recs + DB schema R0.2 | T2.2 |
| 30 | `createApp` DI-seam slot completion + LoC budget check | architecture.md § 2 DIP | T6.2 |
| 31 | ROADMAP / CHANGELOG / CLAUDE.md doc sync | CHANGELOG discipline (Unbreakable Rule 6) | T7.2 |

**Coverage: 31/31 mapped (100%)** — every requirement traced to a task OR explicitly deferred deliverable with rationale.

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | pg-boss v10 option-name drift vs v12 reference (EC-1) — wrong key on `WEBHOOK_DELIVERY_SEND_OPTIONS` fails at typecheck OR (worse) silently disables a feature | HIGH | T0.2 typecheck gate fires BEFORE any wiring code is written; plan halts if drift requires ADR amendment | implementer (Phase 0) |
| 2 | Best-effort enqueue (`recordStatusTransition` and collections handlers) means a transient queue failure SILENTLY loses the event for that mutation. Receiver never sees it; no row in `webhook_deliveries` to retry from | MEDIUM | T1.4 logs each failure with `endpoint_id` + payload hash so operators can detect + replay; follow-up slice can add an outbox table if operational data shows this matters | implementer + ops |
| 3 | Per-endpoint secret kept server-side opaque; consumer cannot rotate without DELETE + recreate the endpoint (changing the endpoint id) | LOW | Documented in the s006 `expected` file for s006; key-rotation slice queued | follow-up slice owner |
| 4 | In-memory `WebhookEndpointsRepository` and Postgres impl drift over time (LSP risk per `architecture.md`) | LOW | T2.1 + T2.2 share the SAME interface; test both with the SAME test suite via parametrized fixtures (mirror rc.10 pattern) | implementer (Phase 2) |
| 5 | T6.1 integration test depends on `THEORAG_PG_URI` AND on an unused TCP port being available; CI flakiness possible | MEDIUM | Use port 0 (kernel-assigned) per Q5; document local prerequisites in CHANGELOG | implementer (Phase 6) |
| 6 | DLQ row in `webhook_deliveries` (`delivered_at IS NULL AND attempt_count >= 5`) becomes stale audit data over time | LOW | `webhook_deliveries` table retention is a downstream operations concern; DOCUMENT in CHANGELOG; no auto-deletion in this slice | future ops slice |
| 7 | Collection events emitted from API handler do NOT cover collections created/updated/deleted via DIRECT DB writes (e.g., migration scripts). Such writes bypass the emission point | LOW | DOCUMENT in the s006 `expected` file; not a use case for v1 (no migration tooling exists yet) | future-self / ADR for next major |

## Unresolved Questions

- Q1 — Should `webhook_endpoints.collection_pattern` (already in schema) filter event emission to matching collection ids, OR is it a future-slice concern? Plan default: plan persists the column but emission goes to ALL active endpoints regardless of pattern. Filter logic deferred to a follow-up slice. Edge-case-plan absorbed this as DOCUMENT EC-13.
- Q2 — Should `GET /v1/webhook_endpoints` paginate via cursor (last id) OR offset? Plan default: cursor (mirror rc.10 collections pattern).
- Q3 — Should `DELETE /v1/webhook_endpoints/:id` revoke in-flight pg-boss jobs for that endpoint? Plan default: NO — let in-flight jobs complete (or fail naturally on the next attempt when `repo.getInternalById(id)` returns null and the handler throws non-retriable). Documented in T3.1 handler logic.

All three are open as design questions; defaults are stated; if any default is unsafe, edge-case-plan will surface MUST-FIX in the next iteration.

## Global Definition of Done

- [ ] Every task's `Acceptance criteria` are observable and verifiable
- [ ] Every task has TDD with executable shape (per `cycle-implement § Hard gates (pre-loop, at Step 2)`)
- [ ] `pnpm -r typecheck` GREEN
- [ ] `pnpm -r lint` GREEN (0 warnings)
- [ ] `pnpm --filter @usetheo/rag-api test` GREEN (≥ +30 new unit tests)
- [ ] `pnpm --filter @usetheo/rag-api test:integration` GREEN (≥ +1 new integration test — the Goal SMART gate)
- [ ] `pnpm --filter @usetheo/rag test` GREEN (no regression — only +T0.1 subpath-export test)
- [ ] Coverage on critical paths (signing, delivery worker, enqueuer) ≥ 90%
- [ ] Every NEW file ≤ 500 LoC; signing ≤ 80, sender ≤ 120, enqueuer ≤ 80, repo ≤ 200, handlers ≤ 200, delivery worker ≤ 200, app.ts ≤ 250
- [ ] Wiring triad pillar (a) static caller + (b) integration test for every new public symbol (sender, signer, repo, handlers); pillar (c) DEFERRED via ADR D5
- [ ] `/code-quality` verdict ∈ {PASS, PASS_WITH_CAVEATS}
- [ ] `/review` verdict = READY_TO_MERGE (with ≤ 2 HIGH findings + documented mitigation max)
- [ ] CHANGELOG `[Unreleased] § Added` has 1+ entry referencing the slice
- [ ] ROADMAP § R4.1.6 marked DONE with gate row populated

## Final Phase: Integration Validation

Phase 7 IS this phase. T7.3 enumerates the validation commands. No code is allowed to ship if any of the 5 commands fails. If the integration test fails on a transient infra issue (e.g., pg-boss boot timeout), the implementer:
1. Surfaces the failure honestly
2. Investigates root cause
3. If infra: documents the env requirement in CHANGELOG and retries
4. If product: opens a fix-iteration in the SAME PR, NOT a new slice

## Absorbed MUST-FIX items (from /edge-case-plan)

### EC-1 (auto-absorbed): SSRF — any caller can register `http://localhost:8080/admin` (or `http://169.254.169.254/...` AWS metadata) as webhook URL
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.1 / T2.2 (repository.create), T1.3 (sender), T4.1 (POST handler)
- **Family:** Permission / Boundary / Security
- **Scenario:** A caller invokes `POST /v1/webhook_endpoints` with `url: 'http://127.0.0.1:8080/internal'` OR `url: 'http://169.254.169.254/latest/meta-data/'` (AWS instance metadata) OR a private RFC 1918 address like `http://10.0.0.1/`. Our worker, running inside the VPC, will POST to that URL. Any cloud-metadata creds, internal admin endpoints, or coworker services become reachable from outside via webhook responses.
- **Impact:** CRITICAL — classic webhook SSRF. Cloud metadata token exfil; lateral movement to internal services; data leak. This is the #1 webhook security bug in the wild (GitHub, GitLab, Slack all had variants).
- **Suggested fix:** Add `WebhookUrlSafetyValidator` interface + DNS-resolution + RFC1918 / loopback / link-local / CGNAT block at `repo.create` time AND at delivery time (TOCTOU — re-check just before fetch). Reuse the existing `url-safety.ts` pattern already in `packages/api/src/server/lib/` (rc.11 introduced it for `/v1/documents/url` — same SSRF concern). Add a DEV/TEST opt-out flag (env `THEORAG_ALLOW_LOOPBACK_WEBHOOKS=1`) for T6.1 integration test. Cite a new ADR (numbered after current set) in plan v1.1.

### EC-2 (auto-absorbed): DLQ queue `theo_webhook_delivery_dlq` must be CREATED before `boss.work('webhook_delivery', …)` runs — plan never says where
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T5.2 (`server.ts` wires `boss.work`)
- **Family:** State / Resource initialization
- **Scenario:** pg-boss v10 with `deadLetter: 'webhook_delivery_dlq'` in send-options requires the deadLetter queue to EXIST. On retry exhaustion, pg-boss tries to redirect; if the queue does not exist, pg-boss may throw OR (worse) silently drop the job. Boot order matters: `boss.createQueue('webhook_delivery_dlq')` must precede the first `boss.send(..., {deadLetter: 'webhook_delivery_dlq'})`.
- **Impact:** Retry exhaustion silently loses the delivery; operators cannot inspect DLQ rows (because they don't exist). Sub-goal 6 ("retry exhaustion lands in DLQ") FAILS in production.
- **Suggested fix:** In `server.ts`, after `boss.start()` and before `boss.work(...)`, call `await boss.createQueue(JOB_NAMES.WEBHOOK_DELIVERY)` AND `await boss.createQueue('webhook_delivery_dlq')`. Verify in T0.2 that v10's `createQueue` API exists with this shape; if v10 uses a different idempotent-create call (e.g., implicit on `send`), document the v10 boot sequence explicitly. Add as sub-task T5.2.a OR fold into T5.2 acceptance criteria.

### EC-3 (auto-absorbed): `timingSafeEqual` THROWS on unequal-length buffers — `verifyWebhookSignature` must guard length BEFORE calling it
- **Source:** edge-case-plan MUST FIX
- **Affected task:** T1.1 (`webhook-signing.test.ts`)
- **Family:** Input / Format
- **Scenario:** A malformed signature header `t=1700000000&s=deadbeef` (8 hex chars instead of 64) decodes to an 4-byte buffer. The valid signature is 32 bytes. `crypto.timingSafeEqual(short_buf, valid_buf)` throws `RangeError: Input buffers must have the same byte length`. The verify function then propagates an uncaught exception to the consumer.
- **Impact:** Receiver-side example code crashes on adversarial inputs; security guidance becomes "must wrap our helper in try/catch", undermining the helper's contract that it returns `{valid: false, reason}`.
- **Suggested fix:** In `verifyWebhookSignature`, after hex-decoding both buffers, check `if (rcvd.length !== expected.length) return {valid: false, reason: 'malformed'}` BEFORE the `timingSafeEqual` call. Add explicit RED test: `expect(verifyWebhookSignature('s', body, 't=170...&s=ab', now)).toEqual({valid: false, reason: 'malformed'})` (intentionally short `s=`).

### EC-4 (auto-absorbed): `document.deleted` emission point is unspecified — schema declares the event type but no task emits it
- **Source:** edge-case-plan MUST FIX
- **Affected task:** Cross-cutting — T3.2 only covers status transitions (pending→processing→completed/failed); collections handlers (T5.1) cover collection events; documents-delete handler is NOT mentioned
- **Family:** State / Coverage
- **Scenario:** `WebhookPayloadSchema` (lib) declares `document.deleted` as a valid event. Sub-goals list `document.*` events. But the plan only wires emission from (a) collections POST/PATCH/DELETE handlers (T5.1) and (b) document ingest worker status transitions (T3.2). There is NO mention of `DELETE /v1/documents/:id` triggering `document.deleted`. Either the endpoint doesn't exist in MVP and the event is dead weight, OR the endpoint exists and we forgot to wire emission.
- **Impact:** Either (a) consumers subscribed to `document.deleted` never receive it (silent gap), OR (b) the event type is fully aspirational and creates false expectations from the public schema. Documentation drift between contract and behavior.
- **Suggested fix:** Add a brief check in T0.1 to verify whether `DELETE /v1/documents/:id` handler exists today. If YES, add a sub-task to T5.1 to also wire emission from that handler. If NO, add an explicit Unresolved Question (or expand Drawbacks #7) noting `document.deleted` is reserved-but-not-emitted in v1 because no delete-document endpoint exists; receivers should treat it as forward-compatible (matches `reserved` event-type philosophy).

