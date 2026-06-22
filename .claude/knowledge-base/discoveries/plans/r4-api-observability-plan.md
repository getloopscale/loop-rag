# Discovery Plan: API-layer observability — request-id + structured logs + OTel span (`r4-api-observability`)

> **Version 1.0** — Investigate how to add API-boundary observability (a request-id middleware, structured per-request logs, and one OpenTelemetry span per HTTP request) to `packages/api`, INDEPENDENT of the lib-layer pipeline spans (R2.4). The roadmap marks the slice "bloqueado por R2.4", but R2.4 is a LIB completeness gate (≥7 spans per pipeline invocation), NOT a correctness blocker for API-layer observability — the API span is the PARENT under which lib spans nest later. References: r2r's structured logging + request-context middleware; Hono's native `request-id` middleware; the `@opentelemetry/api` facade. Output: a blueprint locking the request-id propagation, the structured log record, the OTel span middleware, the `tracer?` injection slot, and the explicit R2.4 boundary.

**Slug:** `r4-api-observability`
**Owner:** paulohenriquevn
**Created:** 2026-06-22
**Time budget:** 3h (per-project breakdown in ADR D1)

## Context

`packages/api/ROADMAP.md:149` lists `r4-api-observability` ("OTel tracing per request + structured logs + request id") as PENDENTE "(bloqueador: R2.4 lib spans)". A 2026-06-22 investigation established the blocker is mis-scoped: R2.4 requires the LIB (`@usetheo/rag`) to emit ≥7 spans per pipeline invocation (per the dogfood gate in CHANGELOG); the API-layer concerns (request-id, structured logs, a per-request span) are self-contained and independent. `CreateAppOptions` already reserves `tracer?: never` (`app.ts:82-83`) for exactly this. No OTel dep exists yet; logging is `console.*` except a pino-shaped injectable `logger.info({obj}, msg)` convention in `graceful-drain`/`webhook-reconciler`. Hono ships a native `request-id` middleware (`node_modules/.../hono/dist/middleware/request-id`). Per Unbreakable Rule 9, OTel must NOT be reimplemented — the `@opentelemetry/api` facade is the industry standard (zero runtime cost when no SDK is registered); the SDK/exporter are env-gated at deploy, not app deps.

Cited project rules: `architecture.md` (middleware at the interface layer; tracer injected at the composition root via the reserved slot — DIP); `testing.md` (request-id propagation + structured-log shape + span lifecycle get integration tests); Unbreakable Rule 8 (structured, contextual logs); Unbreakable Rule 9 (use OTel + Hono-native request-id, do not reinvent).

## Objective

Let `/to-plan` write an implementable plan delivering API-boundary observability without workarounds, deciding: the request-id source + propagation, the structured-log record fields, the OTel span middleware + attributes, the `tracer?` injection, and the documented R2.4 boundary (pipeline-stage spans deferred).

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison populated for r2r (structured logging + request-context middleware)
- [ ] Recommendations: ≥ 1 concrete decision per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/utils/logging_config.py`, `py/core/utils/context.py`, `py/core/main/middleware/project_schema.py`, `py/core/main/app.py` | Structured logging config + per-request context-local + the middleware set-context→call-next→reset pattern to mirror in Hono |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/{anythingllm,bullmq,inngest-js,pg-boss,llama-index}/` | Not the API-observability domain |
| Lib-layer pipeline spans (R2.4) | Separate slice in `@usetheo/rag`; this slice is the API boundary span only (the parent) |
| OTel SDK bootstrap / exporter wiring | Env-gated deploy concern, not app code (documented) |
| Worker→request trace linkage | Requires R2.4 + worker observer (future backlog) |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r: 2h (logging + context-middleware pattern); project-source + Hono/OTel API cross-read: 1h (the reserved tracer slot + middleware registration + the native request-id + the OTel facade shape — already investigated).

**Rationale:** the API-layer pattern is small and the baseline is mapped; the open questions are the structured-log record + the OTel span attributes + the request-id propagation, answerable from r2r + the Hono/OTel APIs.

**Stop condition — per question:** 3 query-variant retries on empty Fase A → BLOCKED, continue. **Per project:** budget exhausted → remaining BLOCKED; all blocked → `BLUEPRINT_BLOCKED`.

**Anti-pattern:** never fabricate a Fase B answer for an exhausted question (Unbreakable Rule 3).

### D2 — Investigation depth

**Decision:** Read r2r logging_config + context + the middleware dispatch end-to-end; targeted read of the project's middleware registration + the reserved `tracer?` slot.

**Consequences:** deeper spend on the request-context + structured-log shape (Q4/Q5), the decisions `/to-plan` most needs.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad) | Fase B (deep) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does r2r integration-test request-scoped behavior / log correlation (the test shape we mirror for request-id + span)? | tests | `.claude/knowledge-base/references/r2r/py/core/main/middleware/project_schema.py` | grep the middleware + any test exercising the request context | Read the dispatch set→call→reset; capture what is asserted | Test shape: request-id header present + propagated; span lifecycle |
| Q2 | What deps does API-observability need (Hono-native request-id + `@opentelemetry/api` facade) vs external? | deps | (project + ecosystem) `node_modules/.../hono/dist/middleware/request-id`, `@opentelemetry/api` | grep hono request-id export; confirm OTel facade is the standard (zero-cost without SDK) | Confirm Hono request-id native (zero new dep) + `@opentelemetry/api` is the only required new dep | Dep verdict: +1 (@opentelemetry/api); request-id native |
| Q3 | How is the middleware registered + ordered (request-id BEFORE auth so even 401s get an id; span wraps the request)? | tools | `.claude/knowledge-base/references/r2r/py/core/main/app.py`, project `app.ts:328-332` | grep `app.use`/middleware registration order | Read the ordering; decide request-id → span → auth → rate-limit | Middleware ordering rule for createApp |
| Q4 | What structured-log record + per-request context does r2r emit (fields to mirror: request_id, method, path, status, duration, user/workspace)? | techniques | `.claude/knowledge-base/references/r2r/py/core/utils/logging_config.py`, `.../utils/context.py` | grep `logging`/`Filter`/`contextvar` | Read the log config + context-local; map fields to our `{request_id, method, path, status, duration_ms, workspace_id?, user_id?}` | Structured-log record schema + logger interface |
| Q5 | What is the R2.4 boundary — exactly which spans are API-layer (this slice) vs lib pipeline (deferred), and how do they nest? | techniques | (project) `packages/api/src/server/app.ts:82-83` (tracer slot), `packages/core/.../pipeline/answer.ts` (trace_id) | grep `tracer`, `span`, `trace_id`, `traced_spans_per_pipeline` | Read the reserved slot + the opaque trace_id; define the API span as parent, lib spans (R2.4) as children via context propagation | The explicit deferred-boundary contract (no workaround) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered |
| Dependencies | Q2 | Covered |
| Tools | Q3 | Covered |
| Techniques | Q4, Q5 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | every cited `references/{...}` path exists | mark Qx BLOCKED "path not found", continue |
| Per-question Fase A | ≥ 1 hotspot OR 3 retries | after 3 retries empty, BLOCKED "Fase A exhausted" |
| After answering Qx | blueprint section has ≥ 1 citation | re-iterate (1 retry) |
| Before promising complete | 4 corners populated AND Q5 yields the explicit R2.4 deferred-boundary contract | refuse promise, continue |

## Acceptance Criteria

- [ ] All research questions answered OR BLOCKED with reason
- [ ] 4 coverage corners populated
- [ ] Every references citation resolves
- [ ] ≥ 1 ADR synthesizing the observability design + the R2.4 boundary
- [ ] Q5 produces the API-span-as-parent / lib-spans-deferred contract
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint at `.claude/knowledge-base/discoveries/blueprints/r4-api-observability-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100%
- [ ] ADRs reference a project principle (Unbreakable Rule 8/9 / architecture.md / testing.md)
