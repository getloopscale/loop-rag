# Blueprint: Privacy-first RAG query analytics (aggregate event store + retention)

> Discovery output for ROADMAP M5. Verdict (filled by `/discover-confidence`): pending.
> Sources: r2r (`request_log`), anythingllm (`EventLogs` + telemetry). Every citation resolves under `.claude/knowledge-base/references/`.

## Context

M5 adds an **aggregate, privacy-first** analytics layer (NO raw query text) so the live system surfaces query volume, latency, empty-retrieval rate, and the `confidence`/faithfulness distribution — the operational half of the M2 measure→improve loop. Today only HTTP-level OTel spans exist (`packages/api/src/server/middleware/observability.ts:48-71`). This blueprint studies how r2r and anythingllm shape a per-request event store without storing PII, fail soft, opt out, and (don't) handle retention.

## Objective

Recommend a privacy-clean `query_events` schema (workspace-scoped), a fail-soft `AnalyticsSink` contract, an opt-out toggle that gates BOTH the sink and the DB write, and a retention/rollup design — so the M5 implementation plan adopts a proven approach.

## Coverage Corner 1 — Integration Tests

### r2r

r2r's `request_log` (rate-limit event store) has **no dedicated test** — searched `r2r/py/tests` for `request_log`/`log_request`: the write path (`limits.py:212-219`) is exercised only indirectly via rate-limit integration tests, not asserted as an analytics record. Negative finding: r2r does not test the event-write in isolation.

### anythingllm

`EventLogs.logEvent` (`anythingllm/server/models/eventLogs.js:4-23`) has **no unit test** — anythingllm's analytics writes are not covered by an isolated test (searched `server/__tests__`/`*.test.js` for `eventLogs`/`logEvent`: none). Negative finding.

**Lesson for M5 (designed, not borrowed):** neither reference tests its analytics write — we will do better. Mirror our store-triad test convention: a unit test for the in-memory `AnalyticsSink` (records events; no-op when disabled) + a real-pgvector integration test asserting an event row is written with NO raw-text column populated + a handler test asserting the write is fail-soft (a throwing sink does not fail the retrieval/answer response).

## Coverage Corner 2 — Dependencies

### r2r

`request_log` is written with **raw parameterized SQL** via the existing connection manager (`r2r/py/core/providers/database/limits.py:212-219`) — **no analytics-specific dependency**.

### anythingllm

`EventLogs` uses **Prisma** (`anythingllm/server/models/eventLogs.js:6` `prisma.event_logs.create(...)`) — the project's existing ORM, **no new dependency** for analytics.

**Lesson for M5:** zero new runtime dependency — write `query_events` via the existing Drizzle layer (`looprag/vectorstore`), exactly as the other stores do. Parity with both references.

## Coverage Corner 3 — Tools

### r2r + anythingllm — retention / rollup

**Proven NEGATIVE finding (ADR D3):** neither implements age-based pruning or a raw→rollup aggregate tier.
- r2r: `request_log` grows unbounded; aggregation is computed LIVE via `COUNT(*) WHERE time >= ...` (`limits.py` `_count_requests`), never rolled up; no prune (searched `prune|DELETE FROM.*request_log|retention`: none).
- anythingllm: only a **manual bulk** `DELETE` endpoint (`server/endpoints/system.js:1093-1110` → `EventLogs.delete()`); no scheduled/age-based prune, no rollup table.

**Lesson for M5 (greenfield):** adopt r2r's **live-aggregation** model (the `GET /v1/analytics` endpoint computes counts/percentiles on read with a time-window `WHERE`) — NO separate rollup table (YAGNI until volume proven). Document a retention story: a bounded raw-event table pruned by age (a documented `DELETE FROM query_events WHERE occurred_at < now() - interval 'N days'`, run operationally — not a new scheduler in this slice).

## Coverage Corner 4 — Techniques

### Privacy-clean event schema — r2r `request_log`

`r2r/py/core/providers/database/limits.py:34-43`:
```sql
CREATE TABLE request_log (
  time TIMESTAMPTZ NOT NULL,
  user_id UUID NOT NULL,
  route TEXT NOT NULL
);
```
Three columns only — **no query text, no payload, no answer**. The privacy invariant is enforced by SHAPE: there is simply no column to hold PII. Write is a plain parameterized INSERT (`:212-219`).

### Event + metadata-JSON shape — anythingllm `EventLogs`

`anythingllm/server/prisma/schema.prisma:270-278`: `event String` (indexed) + `metadata String?` (JSON-stringified) + `userId Int?` + `occurredAt DateTime`. Chat events store metadata `{ workspaceName, chatModel }` only (`server/endpoints/api/workspace/index.js:714-717`) — **confirmed no raw query text**. The `metadata` JSON is the escape hatch for structured non-PII fields (model, k, confidence).

### Fail-soft write wrapper — anythingllm

`anythingllm/server/models/eventLogs.js:4-23`: the entire write is in `try { ... return {eventLog, message:null} } catch (error) { console.error(...); return {eventLog:null, message} }` — **never throws**. A logging failure cannot break the request. This is the model to copy (safer than r2r's `finally`-only `await` which is not individually wrapped, `base_router.py:143-148`).

### Opt-out toggle + the GAP to avoid — anythingllm

anythingllm has `DISABLE_TELEMETRY=true` (`server/models/telemetry.js:50`, `server/utils/telemetry/index.js:9-14`) — but it gates ONLY the PostHog client; the DB `EventLogs.create` write has **no disable flag** (always persists locally). **Lesson: our `LOOPKNOWLEDGE_ANALYTICS=off` MUST gate the DB write too** (resolve to a no-op sink), avoiding anythingllm's gap.

### Where the event is emitted — adapted to our handlers

r2r logs in a route `finally` for POST/DELETE only (`base_router.py:140-148`). Adapted: emit after the retrieval/answer response is computed (`packages/api/src/server/handlers/retrievals.ts:161-180`, `answers.ts:132-141`), measuring latency in-handler (the boundary OTel `duration_ms` is HTTP-level), fail-soft so the response is never blocked.

## Cross-cutting Comparison

| Aspect | r2r `request_log` | anythingllm `EventLogs` | Recommendation for M5 |
|---|---|---|---|
| Identity column | `user_id UUID` | `userId Int?` | **`workspace_id` (mandatory, tenancy)** + optional `user_id` (ADR D4) |
| Raw query text | never (no column) | never (config-only metadata) | never — enforced by schema shape (no text column) |
| Structured fields | fixed columns | `metadata JSON` | typed columns (strategy, top_k, result_count, empty_retrieval, latency_ms, confidence) — typed > JSON for query-ability |
| Write | raw param SQL | Prisma (existing ORM) | Drizzle (existing) — **zero new dep** |
| Fail-soft | `finally`, not wrapped | `try/catch`→null, never throws | copy anythingllm's wrapper (never throws) |
| Opt-out | none | `DISABLE_TELEMETRY` (gates client only) | `LOOPKNOWLEDGE_ANALYTICS=off` gating the DB write too (no-op sink) |
| Retention | none (unbounded) | manual bulk DELETE | live-aggregation read + documented age-prune (greenfield) |
| Rollup tier | none (live COUNT) | none | none (live aggregation; YAGNI) |

## ADRs

### D1 — Schema shape: typed columns, workspace-scoped, no text column

**Decision:** A `query_events` table with TYPED columns (not r2r's 3-col minimalism nor anythingllm's opaque JSON): `id, occurred_at, workspace_id, collection_id, operation('retrieval'|'answer'), strategy, top_k, rerank, self_check, corrective, result_count, empty_retrieval, latency_ms, confidence`. **No column can hold raw query text.**

**Rationale:** typed columns are query-able for aggregates (`GROUP BY strategy`, `avg(latency_ms)`, confidence distribution) where anythingllm's JSON blob would need parsing; r2r's 3-col shape is too thin for quality metrics. The no-text invariant is enforced structurally (r2r's lesson).

**Alternatives considered:** (a) anythingllm `metadata JSON` blob — rejected: not query-able for percentiles/distributions without app-side parsing. (b) r2r 3-col — rejected: cannot express result_count/confidence/latency.

**Consequences:** a new Drizzle table + migration; workspace-scoped FK (cascade).

### D2 — Fail-soft sink + opt-out gates the DB write

**Decision:** An injectable `AnalyticsSink` port (DIP) whose `record(event)` NEVER throws (copy anythingllm `eventLogs.js:4-23`). `LOOPKNOWLEDGE_ANALYTICS=off` resolves to a no-op sink (gating the DB write — closing anythingllm's gap), via a `resolveAnalyticsSink`/selection-helper mirroring `reranker-selection.ts`.

**Rationale:** analytics is observability, never a request-breaker (same discipline as the dogfood-run WARN-only invariant). The opt-out must gate persistence, not just an external client.

**Alternatives considered:** throw-on-error (rejected — breaks the request); env-gates-client-only (rejected — anythingllm's documented gap).

**Consequences:** handler emits fail-soft after response; no-op sink in tests + when disabled.

### D3 — Live aggregation + documented retention, no rollup table

**Decision:** `GET /v1/analytics` computes aggregates LIVE over a time window (r2r model); retention is a documented age-based prune; NO rollup table.

**Rationale:** neither reference has a rollup tier; live COUNT is proven (r2r); a rollup table is premature optimization until volume is measured (YAGNI). Retention keeps the raw table bounded.

**Alternatives considered:** raw→daily rollup tier (rejected — YAGNI, no prior art, adds a scheduler).

**Consequences:** the read endpoint is a few aggregate SQL queries; a documented prune query; revisit rollup if `query_events` volume grows.

## Recommendations for the project

1. **`query_events` table** (D1): typed, workspace-scoped, no text column. New Drizzle table + migration in `packages/core`.
2. **`AnalyticsSink` port** (D2): interface + no-op (in-memory/disabled) + pg impl; `record()` never throws; `resolveAnalyticsSink` with `LOOPKNOWLEDGE_ANALYTICS=off` → no-op (gates the DB write).
3. **Emit fail-soft** in `retrievals.ts` + `answers.ts` (+ stream end) after the response is computed; measure latency in-handler.
4. **`GET /v1/analytics`** (D3): `requireRole('admin')`-gated, workspace-scoped, returns windowed aggregates (counts, p50/p95 latency, empty-retrieval rate, confidence distribution) computed live.
5. **Retention** (D3): document an age-based prune; no rollup table (YAGNI).
6. **Token/cost** (per discovery ADR D5 — DEFERRED to `/to-plan`): the schema MAY include optional token columns, but whether to plumb `LlmResponse.usage` through `packages/core` onto `Answer` is an implementation decision, out of discovery scope.
7. **Zero new runtime dependency** — reuse Drizzle + the store-triad + selection-helper patterns.

## Blocked questions (if any)

None — all 6 questions answered. Q4 (tests) and Q6 (retention/rollup) returned proven-NEGATIVE findings (neither reference tests its write nor implements retention/rollup), which are valid answers and directly shape the "designed, not borrowed" recommendations.

## Halt-loop progress (audit trail)

Produced from verified source reads (r2r limits.py + base_router.py; anythingllm eventLogs.js + schema.prisma + telemetry.js) — every citation line was opened and confirmed during the discover phase. No fabricated citations.

## Related

- Plan: `.claude/knowledge-base/discoveries/plans/rag-analytics-plan.md`
- Edge cases: `.claude/knowledge-base/reviews/rag-analytics-edge-cases-2026-06-23.md`
- Target code: `packages/api/src/server/handlers/{retrievals,answers}.ts`, `packages/core/src/infrastructure/db/schema.ts`, `packages/api/src/server/app.ts`
- Upstream: M2 eval harness (`looprag/eval`) — analytics is its live, always-on complement
- ROADMAP: M5
