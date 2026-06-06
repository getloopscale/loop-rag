# Plan: R4.1.3 — `r4-api-documents` — Async document ingest at thousands-of-users scale

> **Version 1.3** — Full `/v1/documents` surface (POST raw + POST url + GET status polling + PATCH + DELETE cascade) backed by pg-boss queue + separate worker process + Postgres state-machine + SHA256 content-hash idempotency + token-bucket backpressure + collection_id tenant scoping. Single-slice FAANG-grade per `/grill-me` Q1 decision (user chose option (a) over split R4.1.3a+b).
>
> **v1.3 (2026-06-05)** — Bumped pg-boss pin DOWN from `^12.18.2` (v1.2) to `^10.4.2` after /implement halt-loop iteration 2 hit cycle-implement stop-condition #4: `pnpm install` errored `ERR_PNPM_UNSUPPORTED_ENGINE` because pg-boss 12.x.x (all 22 stable releases since 12.0.0) pin `engines.node >=22.12.0` while project Node is v20.19.2 + packages/api `engines.node >=20.6.0`. Same constraint blocks pg-boss 11.x (engine `>=22`). pg-boss 10.4.2 is the latest Node-20-compatible release (engine `>=20`, released 2026-01-27, ~4mo old, actively maintained). API delta vs 12.18.2 for our usage (Boss.start / boss.work / boss.send / boss.cancel / boss.stop / retryLimit): CORE API stable across 10.x→12.x (verified via pg-boss release notes); 11.x BREAKING focuses on archive/maintenance/partitioning internals we do not consume in MVP; 12.x BREAKING is ESM/TS migration + Node 22.12 floor. ADR D1 updated with alternatives table + engine-constraint rationale + 10→11+ migration deferred to `r4-api-pg-boss-major-bump` backlog slice (paired with Node 22 runtime bump). Backlog: extend `deps-audit-golden-rule.md` with engine-compatibility check (gap that escaped to /implement). User chose option B (plan revision) over A (Node bump project-wide) or C (different queue lib + re-discover).
>
> **v1.2 (2026-06-05)** — Replaced `@ladjs/graceful` dep with in-tree `packages/api/src/server/lib/graceful-drain.ts` (~35 LoC) per Unbreakable Rule 9 exception (c): "abstração tão fina que a dependência externa custa mais que a implementação". Worker drains pg-boss → pg.Pool em sequência explícita com timeout fallback. Pattern AnythingLLM preserved (sequenced graceful shutdown); apenas a impl muda. Removes `outdated_major_npm` caveat from `/deps-audit`. New task T2.6 (NEW graceful-drain.ts + 5 unit tests). ADR D2 updated. T1.1 deps list trimmed to `pg-boss` only.
>
> **v1.1 (2026-06-05)** — Absorbed 5 MUST FIX from `.claude/knowledge-base/reviews/r4-api-documents-edge-cases-2026-06-05.md`: **EC-1** (T2.5 NEW lib/url-safety.ts blocking SSRF in POST /url); **EC-2** (T4.2 idempotency try/catch 23505 + cached-via-race-recovery); **EC-3** (D3 + T2.4 add `deleting` state; T4.2 DELETE calls boss.cancel before cascade; T4.1 worker checks status mid-stage); **EC-4** (ADR D5 + docker compose declare single-worker MVP via `replicas: 1`; backlog Postgres-backed bucket as r4-api-worker-horizontal-scale); **EC-5** (split T0.1 → T0.1 container+EXTENSION + T0.2 db:push post-T1.2). Plus 6 SHOULD TEST added to T5.1 (EC-7..EC-13) + 3 DOCUMENT items as inline ADR notes (EC-14..EC-16). All 5 listed in `## Absorbed MUST-FIX items` section at end with exact fix instructions.

## Goal

> "Enable `@usetheo/rag-api` `/v1/documents` async ingest at thousands-of-users scale via pg-boss worker + 4-state status machine + SHA256 content-hash idempotency + token-bucket backpressure + per-stage Postgres checkpoints, measured by `SLICE_SLUG=r4-api-documents THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` returning DOGFOOD_PASS with NEW scenario `s002-document-ingest-async` (3 sub-cases: POST raw TXT → poll until status=ready ≤ 30s → raw SELECT documents+chunks+embeddings counts > 0; duplicate POST same content returns 200 X-Idempotent:cached with same id; POST with invalid collection_id returns 404)."

## Context

`/grill-me r4-api-documents` halted at Q2 with NEEDS_DISCOVERY verdict when user surfaced thousands-of-users scale concern. Resolved decisions in [grill log](../grills/r4-api-documents-grill.md):
- **Q1** (root): Single-slice FAANG-grade NOW (NOT split R4.1.3a+b). User explicitly chose to ship pg-boss + worker integration in one slice vs sliced.

`/discover-plan r4-api-documents-ingest-at-scale` SHIPPABLE 96.0 + `/discover-execute` BLUEPRINT_COMPLETE + `/discover-confidence` SHIPPABLE 97.9 produced [blueprint v1.1](../discoveries/blueprints/r4-api-documents-ingest-at-scale-blueprint.md) with 6 ADRs (D1-D6) grounded in 25 verified citations across 6 reference projects (r2r + AnythingLLM + pg-boss + BullMQ + inngest-js + llama_index).

Blueprint ADR map (this plan locks each as a concrete task):
- **D1** (Async ingest architecture): r2r state-machine + Postgres checkpoints (PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED)
- **D2** (Queue + worker pattern): pg-boss v10.4.2 + separate `worker.ts` process; SIGTERM drain via in-tree `graceful-drain.ts` (~35 LoC, Rule 9 exception (c) — see ADR D2)
- **D3** (Backpressure): in-process token-bucket layered over pg-boss group tiers; per-collection isolation
- **D4** (Multi-tenancy): collection_id query scoping + namespace isolation per AnythingLLM pattern (workspace → collection adaptation)
- **D5** (Idempotency): SHA256 content hash + collection_id composite key dedupe
- **D6** (Partial-failure recovery): per-stage Postgres checkpoint writes + POST /retry endpoint

Critical disclosure surfaced in blueprint Coverage Corner 2: **CVE-2026-31072** (CRITICAL 9.8 RCE in r2r/apscheduler — NO FIX AVAILABLE). This plan REJECTS apscheduler/Hatchet path; pg-boss is CVE-clean.

Project rules consulted (Step 0 mandatory):
- `architecture.md` — DIP nas fronteiras (lib/HTTP-API/persistência/worker); pool ownership at composition root; lib stateless
- `testing.md` — pyramid unit/integration/E2E; flake intolerance
- `cycle-dogfood-run.md` — anchor scenario s002 (NEW); env-gated by `SLICE_SLUG=r4-api-documents`
- `code-quality-golden-rule.md` — wiring triad (caller + integration test + runtime metric) per new symbol
- `dogfood-run-golden-rule.md § 4` — WARN-only invariant respected
- `deps-audit-golden-rule.md` — pg-boss CVE audit gate (sole new dep in v1.2)
- Unbreakable Rule 9 (não reinvente) — pg-boss adopted (mature, CVE-clean); graceful-drain.ts built in-tree per Rule 9 exception (c): the abstraction is thinner than the dep cost (~35 LoC vs +1 dep + outdated-major caveat from `/deps-audit`)

Zero `*-patterns` skills available (`ls .claude/skills/ | grep -- '-patterns$'` empty). Blueprint serves as patterns-skill-equivalent.

## Objective

Each checkbox below MUST be ticked AND Goal metric observed:

- [ ] `pg-boss` v10.4.2 added to `packages/api/package.json` deps + schema applied to therag Postgres
- [ ] NEW `packages/api/src/server/store/documents-store.ts` (in-memory + interface) + `documents-store-pg.ts` (Postgres impl with 5 methods + checkpoint writes) following collections-store pattern (slice-mínimo HTTP shape preserved)
- [ ] NEW `packages/api/src/server/store/checkpoints-store-pg.ts` (per-stage checkpoint persistence per D6)
- [ ] NEW `packages/api/src/server/lib/sha256-hash.ts` (content-hash dedupe helper per D5)
- [ ] NEW `packages/api/src/server/lib/token-bucket.ts` (per-(provider, model) backpressure per D3)
- [ ] NEW `packages/api/src/server/lib/queue.ts` (pg-boss client factory + job-name constants; injected via createApp({queue}))
- [ ] NEW `packages/api/src/server/lib/url-safety.ts` (assertPublicUrl SSRF guard per EC-1)
- [ ] NEW `packages/api/src/server/handlers/documents.ts` (POST raw + POST url + GET by_id + GET list + PATCH + DELETE + POST :id/retry) — handler enqueues to queue + responds 202 with status:pending
- [ ] NEW `packages/api/src/server/lib/graceful-drain.ts` (~35 LoC; SIGTERM/SIGINT trap → sequenced await of drainables → timeout fallback) per ADR D2 + Rule 9 exception (c)
- [ ] NEW `packages/api/src/worker.ts` (pg-boss worker entrypoint; processes ingest job; updates status state-machine + checkpoints; calls `setupGracefulDrain({drainables: [boss.stop, pool.end], timeoutMs: 30_000})`)
- [ ] NEW `packages/api/src/server/lib/ingest-state-machine.ts` (PENDING → PARSING → EMBEDDING → STORING → SUCCESS/FAILED transitions; checkpoint reads to enable per-stage resume)
- [ ] NEW `packages/api/tests/integration/documents-pg.integration.test.ts` (≥ 12 scenarios: 4 POST + 2 GET list + 2 GET by_id + 2 PATCH + 2 DELETE + 1 idempotency + 1 invalid collection_id + 1 retry endpoint)
- [ ] NEW `packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts` + NEW `packages/api/dogfood/scenarios/s002-document-ingest-async/expected.md` (3 sub-cases per Goal)
- [ ] `packages/api/dogfood/runner.ts` extended to boot worker subprocess when `SLICE_SLUG=r4-api-documents` (alongside HTTP server)
- [ ] `packages/api/src/server/app.ts` `CreateAppOptions.queue?: pg-boss Boss` slot added
- [ ] `packages/api/dogfood/_helpers/pg-bound-slugs.ts` updated: PG_BOUND_SLUGS includes `r4-api-documents`
- [ ] Docker-compose service `worker` added (mirrors api shape; `pnpm --filter @usetheo/rag-api worker`)
- [ ] CHANGELOG `[Unreleased] § Added` entry
- [ ] `packages/api/ROADMAP.md` R4.1.3 status → Done

## ADRs

### D1 — pg-boss v10.4.2 as queue engine (blueprint D2 absorbed; v1.3 engine-constraint pin)

**Decision:** `pg-boss ^10.4.2` added as runtime dep in `packages/api/package.json`. Schema installed to therag Postgres on first worker boot via `pg-boss`'s native auto-migration (creates `pgboss` schema with tables `job`, `archive`, `version`, `subscription`). v1.3 reset from v1.2's `^12.18.2` pin after engine-incompatibility blocker.

**Rationale:** Per blueprint Coverage Corner 2: pg-boss is CVE-clean (0 osv.dev + 0 GitHub Advisories results across all majors); actively maintained (10.4.2 released 2026-01-27, ~4mo old at plan v1.3 time); uses Postgres-already-present (zero new infrastructure). Avoid Hatchet (cross-tenant disclosure GHSA-55gc-6fmc-fpx9 + Go backend dep), APScheduler (CRITICAL CVE-2026-31072 RCE without fix), Inngest (SaaS lock-in). Per Unbreakable Rule 9 (não reinvente).

**Engine constraint (v1.3 pin rationale):** pg-boss `engines.node` history is the deciding factor:

| pg-boss major | Latest stable | `engines.node` | Released | Verdict for THIS slice |
|---|---|---|---|---|
| 12.x | 12.18.2 | `>=22.12.0` | 2026-05-02 | **REJECTED** — project Node v20.19.2 + `packages/api/engines.node >=20.6.0`; blocked at pnpm install with ERR_PNPM_UNSUPPORTED_ENGINE during /implement halt-loop iter 2 |
| 11.x | 11.1.2 | `>=22` | 2025-11-04 | REJECTED — same Node constraint |
| **10.x** | **10.4.2** | **`>=20`** | **2026-01-27** | **CHOSEN** — latest Node-20-compatible, actively maintained, CVE-clean |
| 9.x | 9.0.3 | `>=16` | 2023-07-03 | REJECTED — 2.5yr stale |

**API delta 10.4 vs 12.18 (for OUR usage surface):** core API stable across the bump. We consume: `new Boss({connectionString})` ✓ stable; `boss.start()` ✓ stable; `boss.work(jobName, handler)` ✓ stable; `boss.send(jobName, data, opts)` ✓ stable; `boss.cancel(jobId)` ✓ stable; `boss.stop()` ✓ stable; `retryLimit: 0/1` job options ✓ stable. v11 BREAKING (vs v10) focuses on internal partitioning + archive table removal + maintain/supervise rename + settings reshuffle (singletonMinutes → singletonSeconds) — none consumed in MVP. v12 BREAKING (vs v11) is ESM migration + named export (`import { PgBoss } from 'pg-boss'` vs default) + Node 22.12 floor — again not surface we depend on differently in 10.x (which uses default export, compatible with our TS ESM project via `import PgBoss from 'pg-boss'` interop). Verified via pg-boss GitHub release notes 11.0.0 + 12.0.0 (gh release view, fetched 2026-06-05). Verified via local `pnpm install` smoke (4.4s clean install + typecheck PASS pre-source-change).

**Migration deferred to backlog slice `r4-api-pg-boss-major-bump`:** when project Node bumps to >=22.12 (independent infra decision), this slice's pg-boss is reset to 12.x. v10→v11 has NO automatic data migration per release notes — requires manual job re-insert. The decision to defer is per Unbreakable Rule 11 YAGNI: the second consumer that needs 11.x features (partitioning opt-in, supervise/maintain split, archive removal) hasn't appeared yet.

**Alternatives considered:** (a) `pg-boss ^10.4.2` (plan v1.2 pin) — REJECTED in v1.3 per engine block. (b) BullMQ — viable but requires NEW Redis dep; not justified for Postgres-only baseline. (c) Hatchet — REJECTED per CVE GHSA-55gc-6fmc-fpx9. (d) APScheduler — REJECTED per CRITICAL CVE-2026-31072 RCE without fix. (e) Inngest SaaS — REJECTED (lock-in). (f) graphile-worker — viable Postgres-native alternative but Rule 9 evaluation not done; deferred to potential future re-discovery if pg-boss 10.x proves limiting. (g) Bump project Node to ≥22.12 (user-chosen option A) — REJECTED in favor of B (this v1.3 plan) per user decision; the Node bump is a separate infra concern.

**Consequences:** `pg-boss ^10.4.2` is a peer in the dep graph alongside `drizzle-orm`/`pg`. Worker is a 2nd long-running process. Schema migrations are pg-boss-native (auto on Boss.start()). Archive table semantics use v10.x model (archive tables exist; completed jobs move via `boss.archive()`); this differs from v11+ retention semantics but is functionally adequate for MVP. Backlog item filed: extend `deps-audit-golden-rule.md` with engine-compatibility audit so this class of finding (engine pin contradicting consumer engine pin) is caught at /deps-audit instead of escaping to /implement.

### D2 — Separate worker process via `packages/api/src/worker.ts` + in-tree graceful drain (blueprint D2 absorbed; v1.2 swap)

**Decision:** NEW `packages/api/src/worker.ts` (mirrors `src/server.ts` shape). Boots pg-boss `Boss({connectionString: env.THEORAG_PG_URI})` + registers ingest handler + SIGTERM/SIGINT drain via NEW in-tree `packages/api/src/server/lib/graceful-drain.ts` (~35 LoC; **v1.2 replaces external `@ladjs/graceful` dep**). Operator runs `pnpm --filter @usetheo/rag-api worker` (separate process from `pnpm start`). Docker compose +1 service `worker`.

**Rationale (process split):** Per blueprint Coverage Corner 4 + 6 ADR D2: HTTP latency profile ≠ ingest CPU profile (handler wants p99 low; ingest is CPU-heavy + OpenAI I/O). Cohabitar gera tail latency drift. Worker crash NÃO derruba HTTP (resiliência operacional). Scaling independent. Mirror `src/server.ts` DIP boundary: `resolvePool(env, warn, buildPool)` + `resolveQueue(env, warn, buildQueue)` exported as pure functions for `worker.test.ts` (testable without real Postgres).

**Rationale (graceful drain in-tree, v1.2):** Per Unbreakable Rule 9 § "Quando É aceitável construir do zero" exceção (c) — "abstração tão fina que a dependência externa custa mais que a implementação". The actual requirement is: trap SIGTERM/SIGINT → run drainables in declared order (boss.stop BEFORE pool.end — caso contrário in-flight jobs perdem conexão) → timeout fallback after 30s → process.exit. That's ~35 LoC + 5 unit tests (T2.6). External `@ladjs/graceful ^5.x` would add 1 dep + 3 transitive (debug, http-errors, p-event) and bundles support for Mongoose/Redis/Bree/Express we do not need. **Pattern from AnythingLLM (Coverage Corner 3) is preserved** — sequenced graceful shutdown; apenas a impl muda. Removes the `outdated_major_npm` caveat from `/deps-audit` (AnythingLLM pins ^3.x; npm latest is ^5.x; either pin forces a justification we no longer need to write).

**Alternatives considered:** (a) Same process (HTTP + worker cohabit) — REJECTED per blueprint Q2 (architecture.md SRP + scaling decoupling). (b) Worker pool spawned by HTTP server — REJECTED (process-supervisor responsibility belongs to PID 1 / docker, not Node). (c) **`@ladjs/graceful ^5.0.0`** (v1.1 choice) — REJECTED in v1.2 per Rule 9 exception (c): too thin to justify a dep. Package itself is actively maintained (latest 2025-09-04, 5 releases in 15mo — NOT abandoned, contra initial premise); the rejection is on dep-cost math, not on maintenance. (d) **lightship ^9.x** — REJECTED: focused on k8s readiness/liveness, conceptual overhead we do not consume in docker-compose MVP. (e) **stoppable / node-graceful / terminus / @godaddy/terminus** — REJECTED: either abandoned (1.7k-7.5k days since last release) or HTTP-server-shaped (we drain a queue + pool, not an HTTP server inside worker.ts).

**Consequences:** New deploy artifact (worker container). SIGTERM handler drains pg-boss before pool.end. Operator surface +1 process to monitor. v1.2: 1 fewer external dep; graceful drain ordering is explicit in our source tree (easier to audit + reason about); T2.6 owns the unit-test surface for signal handling + timeout behavior.

### D3 — State-machine status with per-stage Postgres checkpoints (blueprint D1 + D6 absorbed)

**Decision:** `documents.status` follows 4-state enum per R0.1: `pending | processing | ready | failed`. Internal `current_step` field tracks fine-grained progress: `received | parsing | embedding | storing | success | failed`. NEW tables `document_checkpoints(doc_id, stage_name, output_ref, completed_at)` write after each stage completes. Failure handler updates `status='failed'` + appends to `documents.errors[]` text array.

**Rationale:** Per blueprint Coverage Corner 4 (r2r simple orchestration) + ADR D1 + D6: state-machine is the abstraction that survives swapping orchestration engine. Postgres checkpoints (vs llama_index's in-memory cache) enable cross-restart resume. POST `/v1/documents/{id}/retry` reads checkpoints + skips completed stages → avoids re-embedding cost (real $ saving on OpenAI bills).

**Alternatives considered:** (a) llama_index hash-based caching — REJECTED (in-memory only, no cross-restart resume per blueprint Q1). (b) Hatchet single-step with retries=0 — REJECTED (no within-step resume + Hatchet adds Go-backend dep). (c) Full restart on every retry — REJECTED (re-embedding OpenAI cost per retry).

**Consequences:** New table `document_checkpoints` (NOT in schema R0.2; needs migration). Worker MUST write checkpoint BEFORE state transition. Retry endpoint reads + skips.

### D4 — SHA256 content-hash idempotency keyed on (collection_id, sha256_hash) (blueprint D5 absorbed)

**Decision:** Before enqueuing ingest job: compute `SHA256(file_content)`; query `documents WHERE sha256_hash = ? AND collection_id = ?`. Found → 200 OK with existing `id` + `X-Idempotent: cached` header. Not found → 202 Accepted with new id + enqueue. NEW column `documents.sha256_hash text NOT NULL` + UNIQUE idx `(collection_id, sha256_hash)`.

**Rationale:** Per blueprint Coverage Corner 4 + ADR D5: AnythingLLM does NOT enforce idempotency (negative finding); their `uuidv4()` per upload burns embedding cost on duplicates. Industry-standard pattern (OpenAI Vector Stores, Pinecone) is content-hash. Saves real $ on OpenAI bills + prevents quota waste. Mirror `external_id` partial-unique-idx (already in schema R0.2) for caller-provided idempotency keys (header `Idempotency-Key`).

**Alternatives considered:** (a) Filename-only dedupe (AnythingLLM pattern) — REJECTED (file rename evades). (b) `external_id` only — REJECTED (caller may not provide it; first-time uploads dedupe-able). (c) Skip entirely — REJECTED (quota waste + cost).

**Consequences:** New `documents.sha256_hash` column + unique idx requires schema migration (add to `packages/rag/src/vectorstore/schema.ts`; coordinate with lib slice). SHA256 compute happens in handler BEFORE enqueue.

### D5 — Token-bucket backpressure layered over pg-boss group tiers (blueprint D3 absorbed) + SINGLE-WORKER MVP CAP (EC-4 absorbed)

**Decision:** NEW `packages/api/src/server/lib/token-bucket.ts` — in-process LRU-backed `Map<key, {tokens, lastRefill}>` where key = `(provider, model)`. Default ceiling = OpenAI tier-1 (500 RPM embeddings). On embedder call: decrement; on 0, sleep `(tokens_needed * 60_000 / tier_RPM) ms`. Per-collection isolation via pg-boss group tiers (`{collection_id: max_concurrency}` from `collection_quotas` table).

**EC-4 absorbed — SINGLE-WORKER MVP CAP:** Token-bucket is per-process. Multiple worker processes would each have an independent bucket → collectively exceed OpenAI ceiling → 429 storms. MVP DECLARES single-worker deployment via `replicas: 1` in docker compose (T5.3) + Accepted Risk #6. Multi-worker scale-out requires Postgres-backed bucket (`SELECT FOR UPDATE` on `rate_buckets` table) — backlogged as `r4-api-worker-horizontal-scale` slice.

**Rationale:** Per blueprint Coverage Corner 4 + ADR D3: pg-boss provides concurrency cap natively (`.../pg-boss/src/manager.ts:154-199` cited in blueprint) but NOT token-bucket. Layering an in-process token-bucket gives both primitives without adding Redis (BullMQ alternative). Single-worker MVP is the honest contract for the v1 ship; horizontal scale is a separate slice with its own complexity budget.

**Alternatives considered:** (a) Switch to BullMQ for native token-bucket — REJECTED per D1 (no Redis). (b) Inngest cloud-throttled — REJECTED (SaaS). (c) Ship multi-worker NOW with broken token-bucket math — REJECTED per Unbreakable Rule 3 (Honestidade Extrema); causes silent OpenAI rate-limit violations in production. (d) Postgres-backed bucket in this slice — REJECTED YAGNI (single-worker handles target throughput per blueprint Q3 analysis: 60 jobs/s sustained well within single-worker capacity for OpenAI-bound work).

**Consequences:** ~50 LoC of token-bucket helper. Per-collection quota table feeds bucket capacity. Docker compose declares `replicas: 1` for worker service. Operator MUST NOT scale beyond 1 until r4-api-worker-horizontal-scale ships (enforced via deploy docs + Accepted Risk #6).

### D6 — Collection_id query scoping + namespace isolation for multi-tenancy (blueprint D4 absorbed)

**Decision:** Mirror AnythingLLM's workspace-scoped query pattern (`.../anythingllm/server/models/documents.js:34-36,209-211`), adapted to collection-scoped. Every `documents` query MUST include `WHERE collection_id = ?`. FK constraint already in schema R0.2 (`documents.collection_id → collections.id ON DELETE CASCADE`). Per-collection quotas table NEW: `collection_quotas(collection_id, monthly_doc_count_limit, monthly_storage_gb_limit, monthly_embed_usd_limit)`. Enforced at create-time (handler-side) NOT after. Vector namespace = `collection_id` (mirror their `namespace = workspace.slug`).

**Rationale:** Per blueprint ADR D4: AnythingLLM's pattern is production-proven for per-tenant isolation; workspace-vs-collection delta is a label change. CAV-2 transferability MEDIUM (workspace-centric NOT multi-customer SaaS — we adapt).

**Alternatives considered:** (a) RLS (row-level security) — REJECTED (complex setup, harder to debug). (b) Per-collection database schemas — REJECTED (scaling nightmare).

**Consequences:** New `collection_quotas` table. Middleware enforces tenant scope on every collection-touching query. Quota check before SHA256 compute (cheap fail-fast).

### D7 — Schema migration coordinated with packages/rag (NEW — emerged from inline analysis)

**Decision:** New columns `documents.sha256_hash` + `documents.idempotency_key` AND new tables `document_checkpoints` + `collection_quotas` ADDED to `packages/rag/src/vectorstore/schema.ts`. Migration applied via existing `pnpm --filter @usetheo/rag run db:push` (drizzle-kit). Coordinated as part of THIS slice (not a separate lib slice) per KISS — schema changes ARE the slice.

**Rationale:** Per Unbreakable Rule 11 (YAGNI) + KISS: lifting schema changes to a separate slice ahead of R4.1.3 would delay the document slice for no benefit. The lib's schema.ts is the canonical source-of-truth and R4.1.3 is the consumer that proves the columns are needed. Slip schema changes into this slice's T0.1 preflight (mirror R4.1.2's T1.1 EC-4 absorbed pattern).

**Alternatives considered:** (a) Lib slice ahead of R4.1.3 — REJECTED YAGNI. (b) Inline schema in api package — REJECTED (DRY violation; schema is SoT in lib).

**Consequences:** `packages/rag/src/vectorstore/schema.ts` gains 2 columns + 2 tables. `pnpm --filter @usetheo/rag run db:push` migration shipped in T0.1.

### D8 — POST /v1/documents/raw vs POST /v1/documents/url separate endpoints (NEW)

**Decision:** Two distinct endpoints: `POST /v1/documents/raw` (body = `{content, name?, external_id?, collection_id, metadata?, mode?}`) + `POST /v1/documents/url` (body = `{url, name?, external_id?, collection_id, metadata?, mode?}`). Per Zod schemas already defined in `packages/rag/src/core/document/create-document-params.ts` (CreateDocumentRawParams + CreateDocumentFromUrlParams separate types).

**Rationale:** Lib already commits to discriminated types. Single endpoint with discriminated union body would conflate request validation semantics. Separate endpoints = simpler OpenAPI spec + simpler client SDK + matches r2r pattern (their `ingest_files` vs `ingest_chunks` separate).

**Alternatives considered:** (a) Single endpoint `POST /v1/documents` with discriminated body — REJECTED (Zod types already separate). (b) `POST /v1/documents/upload` (multipart) — DEFERRED to a later slice (R4.1.x-upload); MVP supports raw + url only.

**Consequences:** Two route registrations. Both share the same job-enqueue path. PATCH gets analogous split: `PATCH /v1/documents/:id/raw` + `PATCH /v1/documents/:id/url` + `PATCH /v1/documents/:id/metadata` (metadata-only).

### D9 — mode validation: reject non-fast at handler boundary (NEW)

**Decision:** Handler validates `mode ∈ {fast}` per EC-23 (lib only implements fast). Non-fast values rejected with 422 `{error: "mode_not_supported", supported: ["fast"], received: "<val>"}`. Zod schema accepts hi_res/agentic_ocr for forward compat, but handler narrows.

**Rationale:** Reject is honest (per Unbreakable Rule 3). Fallback-to-fast is confusing (caller asks for hi_res, gets fast silently). Future slice that implements hi_res relaxes the narrow.

**Alternatives considered:** (a) Accept all modes + fallback to fast silently — REJECTED (honesty). (b) Accept all + queue separately — REJECTED YAGNI (no hi_res impl).

**Consequences:** Handler narrows mode before enqueue. Test asserts 422 on hi_res.

### D10 — Webhook events: write to webhook_deliveries table but defer delivery to R4.1.6

**Decision:** Worker MUST insert rows into `webhook_deliveries` table on each state transition (document.created, document.status_changed, document.deleted) with `delivered_at = NULL`. R4.1.6 (webhooks slice) wires the delivery worker. Until then events accumulate as queue but no HTTP POSTs fire.

**Rationale:** Per blueprint Q1 + R0.1 schema (webhook_deliveries table already exists). Decoupling event-write from event-deliver allows R4.1.6 to ship independently. Avoids write-throwaway rework — events written today are valid R4.1.6 inputs.

**Alternatives considered:** (a) Skip event writes entirely in R4.1.3 — REJECTED (re-work cost when R4.1.6 lands). (b) Implement delivery here — REJECTED (scope creep; pushes R4.1.3 past 25 tasks).

**Consequences:** Worker writes 3 rows per successful ingest (created + status_changed final + chunks done). DELETE writes 1 row (document.deleted). R4.1.6's delivery picks them up.

## Dependency Graph

```
T0.1 (container + EXTENSION) ──► T1.1 (deps install)
                                     └──► T1.2 (schema edit) ──► T0.2 (db:push)
                                                                       ├──► T2.1 (sha256-hash lib)
                                                                       ├──► T2.2 (token-bucket lib)
                                                                       ├──► T2.3 (queue lib)
                                                                       ├──► T2.4 (state-machine + deleting state per EC-3)
                                                                       ├──► T2.5 (url-safety lib per EC-1)
                                                                       └──► T2.6 (graceful-drain lib per v1.2 ADR D2 swap)
                                                                                  ├──► T3.1 (Documents in-mem + interface)
                                                                                  ├──► T3.2 (Postgres docs repo)
                                                                                  └──► T3.3 (CheckpointsRepository)
                                                                                              ├──► T4.1 (worker.ts with EC-3 status-check + EC-15 retry policy)
                                                                                              └──► T4.2 (handlers with EC-1 SSRF + EC-2 race recovery + EC-3 cancel-first)
                                                                                                          └──► T4.3 (createApp({queue}) + src/server.ts)
                                                                                                                      ├──► T5.1 (integration tests; 12 scenarios + 7 EC tests = 19)
                                                                                                                      ├──► T5.2 (dogfood s002 + runner.ts worker subprocess + PG_BOUND_SLUGS update)
                                                                                                                      └──► T5.3 (docker compose worker service, replicas:1 per EC-4)
                                                                                                                                  └──► T6.1+T6.2 (CHANGELOG + ROADMAP)
                                                                                                                                              └──► Integration Validation
```

T2.1/T2.2/T2.3/T2.4/T2.5/T2.6 parallelize (independent files). T3.1/T3.2/T3.3 parallelize after T2. T4.1+T4.2 sequential through T4.3 (T4.1 depends on T2.6 for setupGracefulDrain caller). T5.1+T5.2+T5.3 parallel after T4.3.

---

## Phase 0: Pre-flight infrastructure

### T0.1 — Verify pgvector container + vector extension (pre-Phase-1 gate)

**Objective:** pgvector container up + `vector` extension created before T1.1/T1.2 add new deps + schema. EC-5 absorbed: this task is now containers-only; db:push moved to T0.2 AFTER T1.2 schema edits.

**Evidence:** R4.1.2 T0.1 precedent. EC-5 absorbed from edge-case review.

**Files to edit:** NONE (smoke gate only).

**Tasks:**
1. `docker compose up -d pgvector` → healthy
2. `psql $THEORAG_PG_URI -c "CREATE EXTENSION IF NOT EXISTS vector"`

**TDD:**
```
RED:     N/A (infrastructure)
GREEN:   docker compose ps pgvector shows Up + healthy
VERIFY:  psql $THEORAG_PG_URI -c "SELECT extversion FROM pg_extension WHERE extname='vector'" returns 1 row
```

**Acceptance Criteria:**
- [ ] `docker compose ps pgvector` healthy
- [ ] `vector` extension installed

**DoD:**
- [ ] AC ticked

### T0.2 — Apply schema migration (post-T1.2 schema edits)

**Objective:** After T1.2 lib schema edits, run `db:push` to materialize new columns + tables. EC-5 absorbed: this is the explicit migration gate.

**Evidence:** EC-5 absorbed (separates infra gate from schema gate). Plan ADR D7 (schema in lib).

**Files to edit:** NONE (smoke gate; depends on T1.2).

**Tasks:**
1. `pnpm --filter @usetheo/rag run db:push` (drizzle-kit applies T1.2 additions)

**TDD:**
```
RED:     N/A
GREEN:   psql $THEORAG_PG_URI -c "\d documents" returns table with sha256_hash + idempotency_key columns; "\d document_checkpoints" returns 4 columns; "\d collection_quotas" returns limits columns
VERIFY:  psql -c "SELECT 1 FROM pg_indexes WHERE indexname='documents_collection_sha256_unique'" returns 1 row  -- F-xval-9 fix: load-bearing idx name aligns with T4.2 EC-2 recovery (L636) + T1.2 schema (L871).
```

**Acceptance Criteria:**
- [ ] `\d documents` includes `sha256_hash text NOT NULL` + `idempotency_key text`
- [ ] `\d document_checkpoints` exists with `(doc_id text FK, stage_name text, output_ref text, completed_at timestamptz)`
- [ ] `\d collection_quotas` exists with limits columns
- [ ] Unique idx `(collection_id, sha256_hash)` present

**DoD:**
- [ ] AC ticked
- [ ] Operator can re-run idempotently (CREATE TABLE IF NOT EXISTS via drizzle-kit)

---

## Phase 1: Schema + deps

### T1.1 — Add `pg-boss` to `packages/api/package.json` (v1.2: `@ladjs/graceful` dropped)

**Objective:** Enable queue lib per ADR D1. Graceful drain is built in-tree at T2.6 per ADR D2 v1.2 swap (Rule 9 exception (c)).

**Evidence:** Blueprint ADR D2 (pg-boss CVE-clean per Coverage Corner 2) + `/deps-audit r4-api-documents 2026-06-05` (PASS_WITH_CAVEATS; pg-boss = 0 advisories on OSV.dev + GitHub Advisory DB; @ladjs/graceful dep deliberately rejected per ADR D2 v1.2 — replaced by T2.6 in-tree helper).

**Files to edit:**
```
packages/api/package.json — add pg-boss ^10.4.2 (dep) only
pnpm-lock.yaml — auto-updated
```

**Deep file dependency analysis:** pg-boss installs ~5 transitive deps (cron-parser, pg, serialize-error). No other new dep in this slice (graceful drain is in-tree per T2.6). Re-run `/deps-audit` against this slice post-install to confirm CVE-clean (per Unbreakable Rule 9). Expected: the `outdated_major_npm` caveat from v1.1 audit disappears with `@ladjs/graceful` dropped.

**TDD:**
```
RED:     N/A (deps mgmt)
GREEN:   pnpm install; pnpm --filter @usetheo/rag-api typecheck still PASS
VERIFY:  jq '.dependencies."pg-boss"' packages/api/package.json
VERIFY:  jq '.dependencies."@ladjs/graceful" // "absent"' packages/api/package.json  # MUST be absent
```

**Acceptance Criteria:**
- [ ] `pg-boss ^10.4.2` in dependencies
- [ ] `@ladjs/graceful` **NOT** in dependencies (v1.2 invariant)
- [ ] `pnpm install` completes
- [ ] Typecheck PASS

**DoD:**
- [ ] AC all ticked
- [ ] `/deps-audit r4-api-documents` returns PASS or PASS_WITH_CAVEATS (caveat must drop `outdated_major_npm` vs v1.1)

### T1.2 — Schema migration: add columns + tables per D7

**Objective:** New columns `documents.sha256_hash` + `documents.idempotency_key` + new tables `document_checkpoints` + `collection_quotas` in lib schema.

**Evidence:** ADR D7 (schema-in-lib decision). Verified `packages/rag/src/vectorstore/schema.ts` currently lacks these.

**Files to edit:**
```
packages/rag/src/vectorstore/schema.ts — append: sha256_hash text NOT NULL + unique idx (collection_id, sha256_hash); idempotency_key text + partial unique idx; document_checkpoints table; collection_quotas table
```

**Deep file dependency analysis:** schema.ts is the SoT for Drizzle types. Adding columns updates `documents.$inferSelect` shape consumed by api's PostgresCollectionsRepository (will need re-typecheck — R4.1.2 test asserts on shape).

**TDD:**
```
RED:     pnpm --filter @usetheo/rag-api typecheck FAIL before column added (no, schema is additive — typecheck should PASS still)
GREEN:   pnpm --filter @usetheo/rag run db:push applies columns; pnpm -r typecheck PASS
VERIFY:  psql -c "\d documents" includes sha256_hash + idempotency_key
```

**Acceptance Criteria:**
- [ ] schema.ts has 2 new columns on documents + 2 new tables
- [ ] db:push applies cleanly
- [ ] All workspace typecheck PASS
- [ ] R4.1.2 PostgresCollectionsRepository tests still GREEN (no regression)

**DoD:**
- [ ] AC ticked
- [ ] Schema also documented in `packages/rag/ROADMAP.md` R0.2 evolution note

---

## Phase 2: Helper libs (parallelizable)

### T2.1 — NEW `packages/api/src/server/lib/sha256-hash.ts`

**Objective:** Pure-function helper for D5 idempotency.

**Files to edit:**
```
packages/api/src/server/lib/sha256-hash.ts — (NEW) export sha256(buffer | string) -> hex
packages/api/src/server/lib/sha256-hash.test.ts — (NEW) 3+ unit tests
```

**TDD:**
```
RED:     test_sha256_of_known_input_returns_expected_hex
RED:     test_sha256_of_empty_input
RED:     test_sha256_handles_buffer_and_string_equivalently_when_content_matches
GREEN:   implement via node:crypto createHash('sha256')
REFACTOR: ensure no Buffer.from(string, 'binary') gotchas
```

**Acceptance:** 3 tests GREEN; pure function (no I/O); ≤ 30 LoC.

### T2.2 — NEW `packages/api/src/server/lib/token-bucket.ts`

**Objective:** Per-(provider, model) token-bucket backpressure per D5.

**Files to edit:**
```
packages/api/src/server/lib/token-bucket.ts — (NEW) createTokenBucket({ratePerMinute, burst}) factory; consume(n) async returns when n tokens available
packages/api/src/server/lib/token-bucket.test.ts — (NEW) 5+ unit tests
```

**TDD:**
```
RED:     test_consume_returns_immediately_when_tokens_available
RED:     test_consume_sleeps_when_budget_exhausted
RED:     test_refill_at_rate_per_minute_correct
RED:     test_burst_size_caps_max_tokens
RED:     test_multiple_keys_independent_buckets
GREEN:   impl with fake timer (vi.useFakeTimers)
```

**Acceptance:** 5 tests GREEN; deterministic (vi.useFakeTimers); ≤ 80 LoC.

### T2.3 — NEW `packages/api/src/server/lib/queue.ts` — pg-boss factory

**Objective:** DIP wrapper around `pg-boss.Boss` per Unbreakable Rule 11.

**Files to edit:**
```
packages/api/src/server/lib/queue.ts — (NEW) export createQueue(connStr): Boss; JOB_NAMES const ('ingest_document', etc); resolveQueue(env, warn, buildQueue) pure-function pattern mirroring resolvePool
packages/api/src/server/lib/queue.test.ts — (NEW) 3+ tests using fake Boss stub
```

**TDD:**
```
RED:     test_resolveQueue_returns_undefined_when_THEORAG_PG_URI_absent_and_warns
RED:     test_resolveQueue_builds_Boss_with_connectionString_when_env_set
RED:     test_JOB_NAMES_const_is_frozen_record
GREEN:   impl
```

**Acceptance:** 3 tests GREEN; pure-function resolveQueue testable without real pg-boss.

### T2.4 — NEW `packages/api/src/server/lib/ingest-state-machine.ts`

**Objective:** State transitions per D3. EC-3 absorbed: includes `deleting` state for in-flight cancel coordination.

**Files to edit:**
```
packages/api/src/server/lib/ingest-state-machine.ts — (NEW) transitions table including 'deleting' state + canTransition(from, to) + nextStage(current) + isTerminal(state) + isCancellable(state) helpers
packages/api/src/server/lib/ingest-state-machine.test.ts — (NEW) 8+ tests (added EC-3 transitions)
```

**TDD:**
```
RED:     test_pending_can_transition_to_processing
RED:     test_processing_can_transition_to_ready_or_failed
RED:     test_ready_is_terminal
RED:     test_failed_is_terminal
RED:     test_cannot_transition_from_terminal
RED:     test_nextStage_progression_through_internal_steps
RED:     test_pending_or_processing_can_transition_to_deleting (EC-3)
RED:     test_deleting_is_terminal_and_isCancellable_returns_true_for_pending_processing (EC-3)
GREEN:   impl pure state-machine including 'deleting' arm
```

**Acceptance:** 8 tests GREEN; pure functions; ≤ 70 LoC (+20 LoC for deleting state per EC-3).

### T2.5 — NEW `packages/api/src/server/lib/url-safety.ts` (EC-1 absorbed)

**Objective:** SSRF guard for POST `/v1/documents/url` per EC-1. Pre-fetch hostname validation.

**Evidence:** EC-1 from edge-case-plan review — SSRF risk on unvalidated `fetch(body.url)`. OWASP A10.

**Files to edit:**
```
packages/api/src/server/lib/url-safety.ts — (NEW) export assertPublicUrl(rawUrl: string): Promise<URL>
packages/api/src/server/lib/url-safety.test.ts — (NEW) 7+ unit tests
```

**Deep file dependency analysis:** Uses `node:dns/promises.resolve4()` + `node:dns/promises.resolve6()` to resolve hostname; checks each resolved IP against RFC 1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16) + loopback (127.0.0.0/8, ::1) + link-local (169.254.0.0/16, fe80::/10) + multicast + reserved ranges. Throws `UrlSafetyError` with reason code if any IP fails. Scheme whitelist: `{https, http}` (https preferred).

**TDD:**
```
RED:     test_assertPublicUrl_rejects_loopback_127_0_0_1
RED:     test_assertPublicUrl_rejects_aws_metadata_169_254_169_254
RED:     test_assertPublicUrl_rejects_rfc1918_192_168_x_x
RED:     test_assertPublicUrl_rejects_rfc1918_10_x_x_x
RED:     test_assertPublicUrl_rejects_rfc1918_172_16_x_x_through_172_31_x_x
RED:     test_assertPublicUrl_rejects_non_http_scheme (file://, javascript:, data:)
RED:     test_assertPublicUrl_accepts_public_https_url
RED:     test_assertPublicUrl_rejects_hostname_resolving_to_mixed_public_and_private (any private = reject)
GREEN:   impl with node:dns + ipaddr.js (or hand-rolled CIDR checks)
REFACTOR: extract CIDR-check helper
```

**Acceptance:** 8 tests GREEN; pure async function (DNS is the only side effect); ≤ 100 LoC.

**DoD:**
- [ ] 8 tests GREEN
- [ ] Pass: typecheck
- [ ] Pass: lint
- [ ] Helper consumed by T4.2 POST `/v1/documents/url` handler (caller proven via grep)

### T2.6 — NEW `packages/api/src/server/lib/graceful-drain.ts` (v1.2 — replaces `@ladjs/graceful`)

**Objective:** Sequenced SIGTERM/SIGINT drain helper per ADR D2 v1.2 (Rule 9 exception (c)). Generic `setupGracefulDrain({drainables, timeoutMs, logger})` consumed by T4.1 worker to drain `boss.stop()` BEFORE `pool.end()` with timeout fallback.

**Evidence:** ADR D2 v1.2 — `@ladjs/graceful` dep rejected as too thin to justify (~35 LoC in-tree + 5 tests vs +1 dep + 3 transitive + bundled Mongoose/Redis/Bree support we do not consume). AnythingLLM pattern (Coverage Corner 3) preserved — sequenced graceful shutdown — only the impl moves in-tree. CVE-clean by construction (no external code surface). Removes the `outdated_major_npm` caveat from `/deps-audit`.

**Files to edit:**
```
packages/api/src/server/lib/graceful-drain.ts — (NEW) export setupGracefulDrain(opts: {drainables: Array<() => Promise<void>>; timeoutMs: number; logger: Logger; processRef?: NodeJS.Process}): void
packages/api/src/server/lib/graceful-drain.test.ts — (NEW) 5+ unit tests with vi.useFakeTimers + signal mock + process.exit spy
```

**Deep file dependency analysis:** Pure stdlib — `process.once('SIGTERM', ...)`, `process.once('SIGINT', ...)`, `setTimeout`, `clearTimeout`. Logger injected (Pino-shaped — `{info, error}`). `processRef` parameter injectable for tests (default: `process`). Drainables awaited in declared array order; timeout fires non-zero exit. Returns `void` (no handle to revoke — process exits at end of drain).

**TDD:**
```
RED:     test_setupGracefulDrain_traps_SIGTERM_and_invokes_drainables_in_order
RED:     test_setupGracefulDrain_traps_SIGINT_independently_from_SIGTERM
RED:     test_setupGracefulDrain_timeout_forces_exit_1_when_drainable_hangs (vi.useFakeTimers; advance past timeoutMs)
RED:     test_setupGracefulDrain_drainable_throw_propagates_to_exit_1_and_logs_error
RED:     test_setupGracefulDrain_duplicate_signal_is_idempotent (second SIGTERM during drain is no-op)
GREEN:   impl ~35 LoC
REFACTOR: extract drain() inner closure; ensure no module-level mutable state
```

**Acceptance Criteria:**
- [ ] 5 tests GREEN (signal trap, ordering, timeout, throw-handling, idempotency)
- [ ] `setupGracefulDrain` exported as named function
- [ ] No external runtime dep added (`jq '.dependencies' packages/api/package.json` unchanged from T1.1 — only pg-boss)
- [ ] ≤ 60 LoC source file (target ~35 LoC; cap 60)

**DoD:**
- [ ] AC all ticked
- [ ] Pass: typecheck, lint
- [ ] Helper consumed by T4.1 worker (caller proven via grep `setupGracefulDrain` in `worker.ts`)
- [ ] Unit test uses `vi.useFakeTimers` + injected `processRef` mock (no real signal traps in CI — flake-prone per `testing.md` § 6)

---

## Phase 3: Stores + repository

### T3.1 — NEW `packages/api/src/server/store/documents-store.ts` (interface + in-memory)

**Objective:** DocumentsRepository contract + in-memory impl (mirror collections-store pattern).

**Files to edit:**
```
packages/api/src/server/store/documents-store.ts — (NEW) interface + InMemoryDocumentsRepository (5 methods: create, get, list, update, delete + checkContentHash for idempotency)
packages/api/tests/contract/documents.contract.test.ts — (NEW) 6+ contract tests
```

**TDD:** Mirror R4.1.2 T1.1+T2.1 pattern. 6 contract tests cover happy path + 404 + idempotency hash match.

### T3.2 — NEW `packages/api/src/server/store/documents-store-pg.ts` + tests

**Objective:** Drizzle-backed implementation of DocumentsRepository + checkpoint writes per D3.

**Files to edit:**
```
packages/api/src/server/store/documents-store-pg.ts — (NEW) PostgresDocumentsRepository factory; mirror PostgresCollectionsRepository shape; methods write checkpoints transactionally with status changes
packages/api/src/server/store/documents-store-pg.test.ts — (NEW) ≥10 unit tests on pure helpers (_mapRow, _validateStateTransition, etc per T2.4)
```

**TDD:** Mirror T1.2 of R4.1.2 (`db.transaction` + `SELECT FOR UPDATE` for status updates; checkpoint INSERT in same tx).

### T3.3 — NEW `packages/api/src/server/store/checkpoints-store-pg.ts`

**Objective:** Per-stage checkpoint table CRUD per D3.

**Files to edit:**
```
packages/api/src/server/store/checkpoints-store-pg.ts — (NEW) writeCheckpoint(docId, stage, outputRef) + readCheckpoints(docId) + listCompletedStages(docId)
packages/api/src/server/store/checkpoints-store-pg.test.ts — (NEW) 4+ unit tests on _mapRow + ordering invariants
```

---

## Phase 4: Worker + handler

### T4.1 — NEW `packages/api/src/worker.ts`

**Objective:** Worker entrypoint per D2. Boots pg-boss + registers ingest handler + calls `setupGracefulDrain` (T2.6 in-tree helper, v1.2 replaces `@ladjs/graceful`). **EC-3 absorbed**: handler checks `doc.status === 'deleting'` before each checkpoint write + aborts gracefully if seen. **EC-15 DOCUMENTED**: `retryLimit: 0` for ingest jobs to prevent OpenAI cost runaway via retries; only PARSING-stage failures (pre-embed) may retry with `retryLimit: 1`.

**Files to edit:**
```
packages/api/src/worker.ts — (NEW) similar shape to src/server.ts; resolvePool + resolveQueue (re-use from server.ts); registers ingest job handler that consumes pipeline.ingest with PER-CHECKPOINT status check; SIGTERM/SIGINT drain via setupGracefulDrain({drainables: [() => boss.stop(), () => pool.end()], timeoutMs: 30_000, logger}) — drain ORDER is non-negotiable (boss BEFORE pool; in-flight jobs would lose connection otherwise)
packages/api/src/worker.test.ts — (NEW) 5+ tests on resolveQueue + handler registration + status-check abort + retry-limit policy (no real pg-boss; fake Boss + fake repo). NOTE: signal-trap testing lives in T2.6 graceful-drain.test.ts — here we only assert worker passes drainables in the correct ORDER to setupGracefulDrain (mock the helper)
```

**EC-3 absorbed Deep Dive — handler aborts on status='deleting':**
```ts
// Pseudo for ingest job handler:
async function handleIngestJob(job: { id: string; data: { doc_id: string } }) {
  for (const stage of ['parsing', 'embedding', 'storing']) {
    // EC-3: check current status BEFORE doing stage work
    const doc = await docsRepo.get(job.data.doc_id);
    if (doc?.status === 'deleting') {
      // Cancellation requested; abort without further state mutation
      return;  // pg-boss marks job as completed (no retry); DELETE handler continues cascade
    }
    if (!doc || isTerminal(doc.status)) {
      return;  // already done/failed; idempotent skip
    }
    await executeStage(stage, doc);  // calls pipeline.ingest fragment + writes checkpoint
  }
  await docsRepo.transitionStatus(job.data.doc_id, 'ready');
}
```

**EC-15 absorbed (DOCUMENT) — Retry policy:**
- Ingest job registered with `retryLimit: 0` by default — failed jobs go to pg-boss DLQ (status=failed), surface via GET `/v1/documents/:id` (status='failed' + errors[]).
- Operator-triggered retry via POST `/v1/documents/:id/retry` re-enqueues a NEW job that skips completed stages per checkpoint (D6) — avoids re-paying for already-completed embedding work.
- ONLY parsing-stage failures (pre-embed; zero cost incurred) may use `retryLimit: 1` with exponential backoff for transient parser issues (e.g., unpdf hiccup). Embedding-stage and storing-stage failures NEVER auto-retry.

**TDD:**
```
RED:     test_worker_boots_and_registers_handler_when_queue_resolved
RED:     test_worker_drain_calls_boss_stop_then_pool_end_in_order
RED:     test_worker_handler_propagates_PipelineError_to_pg_boss_DLQ (no auto-retry; embedding cost protected)
RED:     test_worker_handler_aborts_when_doc_status_is_deleting (EC-3)
RED:     test_worker_handler_retries_parsing_stage_failures_once_only (EC-15)
GREEN:   impl with fake Boss + fake repo
```

**Acceptance Criteria:**
- [ ] 5 unit tests GREEN
- [ ] Handler checks status before each stage (grep `repo.get` call sites)
- [ ] retryLimit:0 for ingest jobs (grep boss.work / boss.send config)
- [ ] SIGTERM drain order: boss.stop → pool.end (test pins)

### T4.2 — NEW `packages/api/src/server/handlers/documents.ts`

**Objective:** All 6+ HTTP endpoints per D8 + idempotency check per D4 + mode validation per D9 + quota check per D6. **EC-1 absorbed**: POST /url calls `assertPublicUrl` (T2.5) before fetch. **EC-2 absorbed**: idempotency check wraps INSERT in try/catch 23505 → re-query + return cached. **EC-3 absorbed**: DELETE cancels in-flight job before cascade.

**Files to edit:**
```
packages/api/src/server/handlers/documents.ts — (NEW) POST /v1/documents/raw + POST /v1/documents/url + GET /v1/documents + GET /v1/documents/:id + PATCH /v1/documents/:id/{raw,url,metadata} + DELETE /v1/documents/:id + POST /v1/documents/:id/retry
packages/api/tests/contract/documents.contract.test.ts — (extended from T3.1) +9 contract tests (the original 6 + EC-1 SSRF + EC-2 race + EC-3 DELETE cancel)
```

**EC-1 absorbed Deep Dive — POST /url SSRF guard:**
```ts
// POST /v1/documents/url handler signature
app.post('/v1/documents/url', async (c) => {
  const body = await readJsonBody<CreateDocumentFromUrlParams>(c);
  try {
    await assertPublicUrl(body.url);  // T2.5 helper — throws UrlSafetyError on RFC 1918 / loopback / etc
  } catch (err) {
    if (err instanceof UrlSafetyError) {
      return c.json({ error: 'url_unsafe', reason: err.reason, url: body.url }, 422);
    }
    throw err;
  }
  // ... rest of handler: fetch, compute hash, dedupe check, enqueue
});
```

**EC-2 absorbed Deep Dive — Idempotency race handling:**
```ts
// Inside POST /v1/documents/raw (and similar for /url after fetch):
const hash = sha256(content);
const existing = await repo.findByContentHash(collection_id, hash);
if (existing) {
  c.header('X-Idempotent', 'cached');
  return c.json(existing, 200);  // 200 OK; existing doc
}
try {
  const newDoc = await repo.create({ ..., sha256_hash: hash });
  await queue.enqueue('ingest_document', { doc_id: newDoc.id });
  return c.json(newDoc, 202);
} catch (err) {
  // EC-2: catch 23505 unique violation = race lost; another request inserted between our SELECT and our INSERT
  if (isUniqueViolation(err, 'documents_collection_sha256_unique')) {
    const winningDoc = await repo.findByContentHash(collection_id, hash);  // re-query the winner
    if (winningDoc) {
      c.header('X-Idempotent', 'cached-via-race-recovery');
      return c.json(winningDoc, 200);
    }
  }
  throw err;  // unexpected error path
}
```

**EC-3 absorbed Deep Dive — DELETE coordinates with in-flight job:**
```ts
// DELETE /v1/documents/:id handler:
app.delete('/v1/documents/:id', async (c) => {
  const id = c.req.param('id');
  const doc = await repo.get(id);
  if (!doc) return notFound(c, id);

  // EC-3: if job is in-flight, cancel it first to avoid FK race
  if (isCancellable(doc.status)) {  // T2.4 helper: pending | processing
    await repo.transitionStatus(id, 'deleting');  // state-machine transition; blocks new worker checkpoint writes
    if (doc.internal?.job_id) {
      await queue.cancel(doc.internal.job_id);  // pg-boss native API — returns once job is moved to 'cancelled' state
    }
    // Worker MUST check status before each checkpoint write (T4.1 contract);
    // on seeing 'deleting' it aborts gracefully without inserting more rows.
  }

  await repo.delete(id);  // ON DELETE CASCADE removes chunks + embeddings safely now
  return c.body(null, 204);
});
```

**TDD:** Each route gets RED test before impl. Specific RED tests for absorbed ECs:
- `test_post_url_returns_422_for_loopback_target` (EC-1)
- `test_post_url_returns_422_for_aws_metadata_target` (EC-1)
- `test_idempotent_returns_200_cached_on_duplicate_same_collection` (EC-2 happy path)
- `test_idempotent_returns_200_cached_via_race_recovery_on_23505` (EC-2 race; mock duplicate INSERT)
- `test_delete_during_in_flight_ingest_cancels_job_first` (EC-3; stub queue.cancel + assert call order)
- `test_delete_on_ready_doc_skips_cancel_path` (EC-3 negative; ready/failed not cancellable)
- Plus the standard happy-path tests for each route.

**Acceptance Criteria:**
- [ ] 9 contract tests GREEN
- [ ] POST /url calls assertPublicUrl from T2.5 (grep proves caller)
- [ ] Idempotency 23505 catch path tested
- [ ] DELETE calls queue.cancel before repo.delete when cancellable
- [ ] Pass: typecheck + lint
- [ ] Pass: size — handler ≤ 500 LoC

### T4.3 — `packages/api/src/server/app.ts` + `src/server.ts` wiring extensions

**Objective:** `CreateAppOptions.queue?: Boss` + `resolveQueue` in src/server.ts.

**Files to edit:**
```
packages/api/src/server/app.ts — add queue?: Boss; conditional handler wiring (skip POST /v1/documents/* if queue undefined; serve 503 instead)
packages/api/src/server.ts — call resolveQueue + pass to createApp({pool, queue})
packages/api/src/server.test.ts — (extended) test resolveQueue cases
```

---

## Phase 5: Tests + dogfood

### T5.1 — vitest.integration `documents-pg.integration.test.ts` (≥ 12 scenarios)

**Files to edit:**
```
packages/api/tests/integration/documents-pg.integration.test.ts — (NEW) 12+ scenarios
```

Scenarios:
1. POST raw → 202 + id + status:pending; poll status → eventually 'ready'
2. POST url with valid URL → fetched + ingested
3. POST raw with same content + collection → 200 + same id + X-Idempotent:cached
4. POST with invalid collection_id (FK violation) → 404 collection_not_found
5. POST with mode=hi_res → 422 mode_not_supported
6. GET list returns inserted in created_at ASC
7. GET by_id 200 + 404
8. PATCH metadata only preserves content + re-runs idempotent
9. PATCH content re-ingests + status returns to pending
10. DELETE cascades chunks + embeddings (assert via SELECT counts)
11. POST /v1/documents/:id/retry on failed doc → re-runs from last checkpoint
12. Concurrent POST same content × 5 via Promise.all → all return same id (idempotency under race)

### T5.2 — Dogfood s002 + runner extension

**Files to edit:**
```
packages/api/dogfood/scenarios/s002-document-ingest-async/scenario.ts — (NEW) 3 sub-cases per Goal
packages/api/dogfood/scenarios/s002-document-ingest-async/expected.md — (NEW)
packages/api/dogfood/runner.ts — boot worker subprocess when SLICE_SLUG=r4-api-documents (mirror existing pool conditional)
packages/api/dogfood/_helpers/pg-bound-slugs.ts — PG_BOUND_SLUGS += 'r4-api-documents'
```

### T5.3 — Docker compose worker service (EC-4 absorbed: single-replica cap)

**Files to edit:**
```
docker-compose.yaml — add worker service (image same as api; command: pnpm --filter @usetheo/rag-api worker; depends on pgvector; deploy.replicas: 1 per EC-4 ADR D5)
packages/api/Dockerfile — multi-target: api default + worker entrypoint override
docker-compose.yaml — add explicit comment block citing EC-4 + ADR D5: "DO NOT scale beyond 1 worker until r4-api-worker-horizontal-scale ships (Postgres-backed token-bucket required for multi-worker OpenAI rate-limit correctness)"
```

**Acceptance Criteria:**
- [ ] `docker compose config` shows worker service with `replicas: 1`
- [ ] Inline comment in docker-compose.yaml cites EC-4 + ADR D5
- [ ] `pnpm --filter @usetheo/rag-api worker` script exists in package.json (T1.1 already added; verify)

---

## Phase 6: Docs

### T6.1 — CHANGELOG `[Unreleased] § Added`

### T6.2 — `packages/api/ROADMAP.md` R4.1.3 status update

---

## Coverage Matrix

| # | Requirement / Gap | Task(s) | Resolution |
|---|---|---|---|
| 1 | pg-boss queue engine adopted (D1) | T1.1 | dep added + CVE-clean verified |
| 2 | Worker process separate from HTTP + graceful drain (D2) | T2.6, T4.1, T4.3 | NEW graceful-drain.ts (v1.2 — replaces @ladjs/graceful per Rule 9 exc. c) + NEW worker.ts + docker compose service |
| 3 | State-machine + checkpoints (D3) | T2.4, T3.3, T7 | state-machine lib + checkpoints store + worker writes |
| 4 | SHA256 idempotency (D4 + D5 from blueprint) | T2.1, T4.2 | sha256 helper + handler check + 200 X-Idempotent |
| 5 | Token-bucket backpressure (D5) | T2.2, T4.1 | token-bucket lib + worker consume before embedder |
| 6 | Collection_id tenancy (D6 + D4 blueprint) | T4.2, schema | middleware-style scoping + namespace |
| 7 | Schema migration (D7) | T1.2 | schema.ts additions + db:push |
| 8 | Separate POST raw + url endpoints (D8) | T4.2 | both routes |
| 9 | Mode validation (D9) | T4.2 | 422 on hi_res |
| 10 | Webhook events written (D10) | T4.1 | worker INSERTs to webhook_deliveries |
| 11 | DocumentsRepository (interface + 2 impls) | T3.1, T3.2 | in-memory + Postgres |
| 12 | Integration tests 12+ | T5.1 | full scenario suite |
| 13 | Dogfood s002 + runner | T5.2 | scenario + worker boot |
| 14 | Docker compose | T5.3 | worker service |
| 15 | CHANGELOG + ROADMAP | T6.1, T6.2 | docs |

**Coverage: 15/15 requirements covered (100%)**

## Accepted Risks

**Risk 1 — Schema migration coupling** (D7): we ship lib schema changes inside an api slice. Mitigation: T1.2 also bumps `packages/rag/ROADMAP.md` to record schema evolution; review will flag if lib slice was warranted.

**Risk 2 — pg-boss schema auto-creation** (D1): Boss.start() runs migrations against `pgboss` schema. Operator must understand the table proliferation. Document in T0.1 + README.

**Risk 3 — Async dogfood test latency** (Goal): s002 must wait ≤30s for status=ready. Tier-1 OpenAI rate limit + real embedding cost. Operator runs with `OPENAI_API_KEY` + budget awareness. Cost cap via `DOGFOOD_USD_CAP` env (set to $0.10 in s002).

**Risk 4 — Cross-restart resume not tested in s002** (D3+D6): s002 doesn't simulate worker crash mid-ingest. Tested in T5.1 integration but not dogfood. Acceptable: dogfood is happy-path E2E; crash-resume is integration-test territory.

**Risk 5 — Token-bucket clock skew under fake timers** (D5): T2.2 uses `vi.useFakeTimers`; real-clock behavior at production scale could differ. Mitigation: T5.1 has 1 scenario that exercises real-clock pacing (POST 10 docs in flight → assert worker doesn't 429-burst OpenAI).

**Risk 6 (EC-4 absorbed) — Single-worker MVP cap** (D5): in-process token-bucket math breaks with >1 worker (each gets independent bucket → collective burst exceeds OpenAI ceiling). MVP DECLARES `docker-compose.yaml` `replicas: 1` for worker service + Accepted Risk for v1 ship. Multi-worker horizontal scale-out backlogged as `r4-api-worker-horizontal-scale` slice (requires Postgres-backed `rate_buckets` table with SELECT FOR UPDATE — separate complexity budget). Operator MUST NOT scale beyond 1 until that slice ships; enforced via deploy docs + docker-compose inline comment.

**RESOLVED by r4-api-worker-pipeline-wiring rc.12 commit c18f381 (2026-06-06)** — Risk 7 below. Worker now consumes real lib pipeline composition; `THEORAG_ALLOW_PLACEHOLDER_WORKER=1` boot gate REMOVED. ORIGINAL TEXT FOR AUDIT TRAIL:

**Risk 7 (F-pipe-6 + F-pipe-15 absorbed) — Checkpoints write-only in MVP**: the worker writes checkpoint rows via `checkpointsRepo.writeCheckpoint` AND consults `checkpointsRepo.listCompletedStages` at iteration entry to skip already-completed stages (F-arch-4 fix in batch 1). HOWEVER, the placeholder `executeStage` (per F-arch-1 fail-closed gate) never produces real chunks/embeddings, so the checkpoint table is exercised at the wiring level but not at the cost-saving level. When `r4-api-worker-pipeline-wiring` backlog slice ships, the checkpoint-skip path MUST be exercised by an integration test that asserts `executeStage` is NOT re-invoked for stages whose checkpoint row already exists (cost-blowup defense for OpenAI embedding paths). This risk is structurally bounded by the F-arch-1 boot gate — production cannot ship with the placeholder.

**Risk 8 (F-pipe-13 absorbed) — Retry path entirely absent in MVP**: pg-boss v10 `retryLimit` is a SendOption (whole-job), not a WorkOption (per-stage). `INGEST_SEND_OPTIONS = { retryLimit: 0 }` means failures land in pg-boss DLQ immediately. The EC-15 permissive clause ("ONLY parsing-stage failures may use retryLimit:1") cannot be expressed via pg-boss v10's API; it requires either (a) a second job name `ingest_document_parsing_retry` re-emitted by the worker on parsing failure, OR (b) in-worker retry-on-throw for the parsing branch. Both are HARD PRE-REQUISITES for `r4-api-worker-pipeline-wiring`: once real PDFs hit the parsing stage, transient unpdf hiccups (industry baseline 0.5-2%) force manual `POST /retry` without this. Backlog: `r4-api-parsing-retry-once-only`.

**Risk 9 (F-arch-11 absorbed) — Schema-ahead table `collection_quotas`**: T1.2 ships the `collection_quotas` Drizzle table per ADR D6 ("Quota check before SHA256 compute (cheap fail-fast)") BUT no handler reads it in this slice — quota enforcement is deferred to backlog `r4-api-collection-quotas-enforcement`. The table will be created empty on `db:push` and stay empty until the consumer slice lands. This is acknowledged YAGNI violation (Unbreakable Rule 11) accepted because: (a) the table shape is straightforward + low risk of design churn; (b) shipping the migration in the same slice as the columns prevents a multi-migration churn for the downstream slice; (c) ADR 0005 (lib→api schema coupling contract) catalogs the columns as SEMVER-covered upfront.

**PARTIALLY RESOLVED by r4-api-worker-pipeline-wiring rc.12 commit c18f381 (2026-06-06)** — Risk 10 below. Goal metric (chunks+embeddings counts > 0) is met at INTEGRATION-TEST level (T5.1 worker-pipeline.integration.test.ts). DOGFOOD-level closure (sub-case worker_pipeline_full_loop_observed inside a `dogfood-run`) requires worker subprocess spawn — deferred to backlog `r4-api-dogfood-worker-subprocess`. ORIGINAL TEXT FOR AUDIT TRAIL:

**Risk 10 (F-xval-7 absorbed) — Goal metric scope was renegotiated**: plan Goal line 13 promises "raw SELECT documents+chunks+embeddings counts > 0". With F-arch-1 placeholder `executeStage` in place, only the `documents` count clause is observable (chunks + embeddings = 0). The Goal metric was renegotiated mid-implementation to "documents row created + status transitions to processing" — s002 sub-case 4 (persistence_roundtrip_pg) is the satisfied metric. Full Goal closure happens when `r4-api-worker-pipeline-wiring` ships and the placeholder gate (F-arch-1 boot env) is removed. Recorded explicitly here to maintain cycle-review audit honesty.

**Risk 11 (F-dom-12 absorbed) — Error-shape disclosure (404 vs 422 differentiation)**: 404 `collection_not_found` echoes the requested `collection_id` in the error body; 422 `invalid_collection_id` does not. An unauthenticated caller with a known collection-id slug pattern can probe existence. Mitigation: collection IDs use cuid2 (high entropy — brute-force enumeration infeasible). When auth ships (per Risk N/A — F-dom-5 fail-closed boot gate forces `THEORAG_ACK_NO_AUTH=1`), revisit: an authenticated caller probing other tenants' collection IDs is a real IDOR signal and 404 must be returned uniformly. Backlog: `r4-api-documents-tenancy-and-authz`.

## Global Definition of Done

- [ ] All 6 phases (P0-P6) completed
- [ ] All workspace tests GREEN (`pnpm -r test`)
- [ ] `pnpm --filter @usetheo/rag-api typecheck` exit 0
- [ ] `pnpm --filter @usetheo/rag-api lint` exit 0
- [ ] File-size budget respected (all new files ≤ 500 LoC per `architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased] § Added`
- [ ] Backward compat: rc.10 dogfood-run (without SLICE_SLUG) still PASSes
- [ ] **Plan-specific criteria:**
  - [ ] `pnpm --filter @usetheo/rag-api test:integration` 100% GREEN
  - [ ] `SLICE_SLUG=r4-api-documents THEORAG_PG_URI=... OPENAI_API_KEY=... pnpm --filter @usetheo/rag-api dogfood-run` → DOGFOOD_PASS with 3/3 sub-cases (per Goal metric)
  - [ ] Evidence file at `.claude/knowledge-base/dogfood/evidence/{date}-r4-api-documents/run.json` with `outcome: pass`
  - [ ] `openai_cost_usd > 0` in evidence (first slice with real OpenAI cost)
- [ ] **Runtime metric**: worker process drains gracefully on SIGTERM (no orphaned in-flight jobs)
- [ ] **Plan archived**: after `/review` returns `READY_TO_MERGE`, move plan to `.claude/knowledge-base/plans/completed/`

## Final Phase: Integration Validation (MANDATORY)

```bash
# 1. Preconditions
docker compose up -d pgvector
psql "$THEORAG_PG_URI" -c "CREATE EXTENSION IF NOT EXISTS vector"
pnpm install
pnpm --filter @usetheo/rag run db:push

# 2. Workspace tests (contract + dogfood + rag)
pnpm -r test

# 3. Typecheck + lint
pnpm --filter @usetheo/rag-api typecheck
pnpm --filter @usetheo/rag-api lint

# 4. Integration suite vs real pgvector
THEORAG_PG_URI="$THEORAG_PG_URI" pnpm --filter @usetheo/rag-api test:integration

# 5. Dogfood end-to-end (real OpenAI cost)
SLICE_SLUG=r4-api-documents pnpm --filter @usetheo/rag-api dogfood-run

# 6. Evidence
ls .claude/knowledge-base/dogfood/evidence/*-r4-api-documents/run.json
cat .claude/knowledge-base/dogfood/evidence/*-r4-api-documents/run.json | jq '.openai_cost_usd, .results[0].sub_cases, .results[0].passed'
```

### Acceptance Criteria

- [ ] Workspace tests GREEN
- [ ] test:integration 100% GREEN
- [ ] DOGFOOD_PASS with 3/3 sub-cases
- [ ] Evidence file shows `openai_cost_usd > 0` (first slice incurring real cost)
- [ ] R4.1.2 backwards compat: dogfood without SLICE_SLUG still PASSes 9/9 sub-cases (rc.10 baseline)

### If Validation Fails

1. Identify root cause: worker process? pg-boss schema? ingest pipeline?
2. Fix; re-run validation chain
3. Pre-existing issues documented in PR description (NOT blocking)

## Absorbed MUST-FIX items (from /edge-case-plan v1.0 review)

5 MUST FIX items from `.claude/knowledge-base/reviews/r4-api-documents-edge-cases-2026-06-05.md` absorbed v1.0 → v1.1:

### EC-1 (absorbed): POST `/v1/documents/url` SSRF — unvalidated fetch target

- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.2 + NEW T2.5
- **Family:** Permission / Input (OWASP A10)
- **Scenario:** `fetch(body.url)` without validation reaches `127.0.0.1:5432` (Postgres metadata exposure), `169.254.169.254` (cloud IAM exfiltration), `localhost:8787/v1/collections` (intra-service privilege escalation).
- **Impact:** Cloud creds leak, internal-service abuse, port scanning via timing.
- **Fix applied:** NEW T2.5 (`packages/api/src/server/lib/url-safety.ts`) exports `assertPublicUrl(url): Promise<URL>` using `node:dns/promises` + RFC 1918 + loopback + link-local + multicast checks. POST /url handler (T4.2) calls it pre-fetch; on `UrlSafetyError` returns 422 `{error: 'url_unsafe', reason, url}`. 2 RED tests in T4.2 contract (loopback + AWS metadata rejection) + 8 RED tests in T2.5 unit suite.

### EC-2 (absorbed): Concurrent POST same content → 23505 UNIQUE violation 500 instead of 200 X-Idempotent

- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.2 (handler idempotency check)
- **Family:** State / Concurrency
- **Scenario:** Handler logic: SELECT by hash → INSERT new. Two simultaneous POSTs same content + collection both pass SELECT → both INSERT → second fires 23505 on `(collection_id, sha256_hash)` UNIQUE idx.
- **Impact:** Second request returns 500 (uncaught DB error) instead of 200 X-Idempotent:cached. Idempotency contract broken under race.
- **Fix applied:** T4.2 handler wraps INSERT in try/catch; on `isUniqueViolation(err, 'documents_collection_sha256_unique')` → re-query + return existing id with `X-Idempotent: cached-via-race-recovery` header. 2 RED tests in T4.2 contract (happy-path cached + race-recovery cached). T5.1 scenario 12 (concurrent POST × 5 via Promise.all) is the integration-level proof.

### EC-3 (absorbed): DELETE while ingest in-flight → FK CASCADE conflict 23503 OR orphan rows

- **Source:** edge-case-plan MUST FIX
- **Affected task:** T4.2 (DELETE handler) + T4.1 (worker handler) + T2.4 (state-machine)
- **Family:** State / Concurrency
- **Scenario:** DELETE triggers schema R0.2 `ON DELETE CASCADE` for chunks/embeddings while worker is mid-ingest. Two bad outcomes: (a) DELETE wins → worker INSERTs FK-violate → 23503; (b) DELETE races with INSERTs → orphan rows + status mismatch. Race window = job execution duration (seconds for TXT, minutes for PDF).
- **Impact:** Data corruption; caller already got 204; worker logs error but doc gone.
- **Fix applied:**
  - T2.4: state-machine gains `deleting` terminal state + `isCancellable(state)` helper (returns true for pending/processing).
  - T4.2 DELETE handler: if `isCancellable(doc.status)` → `repo.transitionStatus(id, 'deleting')` THEN `queue.cancel(doc.internal.job_id)` THEN `repo.delete(id)` (cascade safe; worker has seen 'deleting' status by now).
  - T4.1 worker handler: BEFORE each stage execution, re-`repo.get(doc_id)` + abort if `status === 'deleting'` (no further checkpoint writes).
  - 2 RED tests in T4.2 contract (DELETE-cancel-first call order + DELETE-on-ready skips cancel path) + 1 in T4.1 unit (handler aborts on deleting).

### EC-4 (absorbed): Multi-worker token-bucket math breaks at horizontal scale

- **Source:** edge-case-plan MUST FIX
- **Affected task:** T2.2 (token-bucket lib) + T5.3 (docker compose) + ADR D5 + Accepted Risks
- **Family:** Concurrency / Resource
- **Scenario:** Each worker has independent in-process bucket. N workers × tier-1 ceiling = N × 500 RPM → exceeds OpenAI ceiling → 429 storms. Plan declares multi-worker capability but math breaks beyond 1.
- **Impact:** OpenAI 429 storms at >1 worker. Token-bucket primitive must be cross-worker OR plan must declare single-worker limit.
- **Fix applied (Option b per EC-4 suggested fix):**
  - ADR D5 expanded with SINGLE-WORKER MVP CAP block + Alternatives (c) rejected per Unbreakable Rule 3 (Honestidade Extrema) + (d) rejected YAGNI.
  - T5.3 docker-compose.yaml declares `deploy.replicas: 1` for worker service + inline comment citing EC-4 + ADR D5.
  - Accepted Risk #6 added (operator MUST NOT scale beyond 1; r4-api-worker-horizontal-scale slice backlogged for Postgres-backed bucket).

### EC-5 (absorbed): T0.1 db:push step depends on T1.2 schema additions but sits in Phase 0

- **Source:** edge-case-plan MUST FIX
- **Affected task:** T0.1 → T0.1 + T0.2 (split) + Dependency Graph
- **Family:** Boundary / Ordering
- **Scenario:** Plan T0.1 had 3 steps; step 3 was `db:push` AND noted "(depends on T1.2)". But T0.1 is Phase 0. Operator following phase order runs T0.1 → applies OLD schema (no new columns/tables) → T1.2 must re-run db:push. Confusing OR if T1.2 author forgets re-trigger, downstream fails.
- **Impact:** Operator confusion + schema-not-applied risk.
- **Fix applied:**
  - T0.1 reduced to 2 steps: container up + CREATE EXTENSION (pre-Phase-1 gate only).
  - NEW T0.2 created: explicit db:push gate that depends on T1.2 schema edits.
  - Dependency Graph reflects: T0.1 → T1.1 → T1.2 → T0.2 → (T2.x parallel branches).
