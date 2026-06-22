# Blueprint: API-layer observability (`r4-api-observability`)

> **Version 1.0** — Locks the design for API-boundary observability: Hono's native `requestId` middleware (zero new dep) for a per-request correlation id (`x-request-id` header + `c.get('requestId')`), a thin structured JSON logger emitting one request-completion record (`{request_id, method, path, status, duration_ms, workspace_id?, user_id?}`), and ONE OpenTelemetry span per HTTP request via the `@opentelemetry/api` facade (zero runtime cost when no SDK is registered), injected through the already-reserved `tracer?` slot. This is the API boundary span — the PARENT under which lib pipeline spans (R2.4) will nest later via context propagation. R2.4 is a LIB completeness gate (≥7 spans/pipeline invocation), NOT a correctness blocker for this slice (verified). Mirrors r2r's structured-logging + request-context-middleware pattern. Zero workarounds: the deferred lib-span nesting is the correct layering, documented.

**Slug:** `r4-api-observability`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-observability-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-22 via discover
**Confidence verdict:** SHIPPABLE_WITH_CAVEATS

## Context

`app.ts` has no request-id, no structured logging (only `console.*` + a pino-shaped injectable `logger` in graceful-drain/webhook-reconciler), and the `tracer?: never` slot is reserved-but-disabled (`app.ts:82-83`). The roadmap's "bloqueado por R2.4" is mis-scoped: R2.4 = LIB emitting ≥7 pipeline spans (a completeness gate); the API boundary span + request-id + logs are independent and self-contained.

## Objective

Lock the request-id propagation, the structured-log record, the OTel span middleware + attributes, the `tracer?` injection, and the explicit R2.4 deferred-boundary contract.

---

## Coverage Corner 1 — Integration Tests

### r2r (Q1)

r2r's `ProjectSchemaMiddleware.dispatch` sets a request-scoped context-local, calls next, and resets it in `finally` (`.claude/knowledge-base/references/r2r/py/core/main/middleware/project_schema.py:21-70`) — the set→call→reset lifecycle. The transferable test shape: drive a route, assert the per-request value (here: the `x-request-id` response header is present + a UUID, and a deterministic injected request-id propagates to the response). For the span: inject a stub/in-memory `Tracer` (via the `tracer?` slot) and assert one span started+ended per request with the expected attributes — testing OUR middleware, not the OTel SDK (testing.md §4).

---

## Coverage Corner 2 — Dependencies

### request-id + OTel facade (Q2)

| Dependency | Native / New | Why | Citation |
|---|---|---|---|
| `hono/request-id` (`requestId`) | **Native** (already in `hono@4.12.25`) | per-request id + `x-request-id` header + `c.get('requestId')` | `node_modules/.pnpm/hono@4.12.25/node_modules/hono/dist/middleware/request-id/index.js` |
| `@opentelemetry/api` | **NEW (+1)** | the tracing facade: `trace.getTracer`, `span.setAttribute`, `SpanStatusCode`; **zero runtime cost when no SDK is registered** (returns a no-op tracer) | industry standard (FAANG/OTel consensus); NOT a Rule-9 reinvention |
| structured logger | **in-house, zero dep** | a ~20-line JSON-line emitter conforming to the existing `logger.info({obj}, msg)` convention (graceful-drain/webhook-reconciler already use it) | `packages/api/src/server/queue/graceful-drain.ts` (pino-shaped interface) |

The OTel **SDK + exporter** (`@opentelemetry/sdk-trace-node`, OTLP/Jaeger exporters) are env-gated at DEPLOY, NOT app dependencies — the facade no-ops without them, so dev/test pay nothing. Per Unbreakable Rule 9: reuse Hono-native request-id + the OTel facade; do not reinvent. The in-house structured logger is a thin helper (Rule 9's "a 10-line helper does not need a lib"), matching the project's existing injectable-logger convention rather than pulling pino's transitive tree — ADR D3 records the pino alternative.

---

## Coverage Corner 3 — Tools

### Middleware ordering (Q3)

The project registers middleware as `app.use('/v1/*', ...)` (`packages/api/src/server/app.ts:328,332` — bearerAuth then rateLimit). r2r's middleware wraps the request around `call_next` (`project_schema.py:21-70`). For this slice the ordering MUST be: **requestId → request-logging+span (outermost wrapper) → bearerAuth → rateLimit**, and applied on `*` (not just `/v1/*`) OR at least before auth, so even a 401/healthz gets a request-id + a span. Decision: register `requestId()` + the observability middleware at the very top of `createApp` (before `bearerAuth`), scoped to `*` so healthz + openapi.json + 401s are all traced/correlated.

---

## Coverage Corner 4 — Techniques

### Technique 1 — Structured request log + per-request context (Q4)

| Project | Approach | Citation |
|---|---|---|
| r2r | `logging_config.py` dictConfig + `HTTPStatusFilter` reformats access logs; `context.py` ContextVar holds per-request state set/reset by middleware | `.claude/knowledge-base/references/r2r/py/core/utils/logging_config.py:9-99`, `.../utils/context.py:1-15` |
| this project (target) | a structured logger emitting one JSON record on response: `{level, msg:'request', request_id, method, path, status, duration_ms, workspace_id?, user_id?}`; per-request state lives on the Hono `Context` (`c.get('requestId')`, `getPrincipal(c)`) — no ContextVar needed (Hono passes `c` explicitly) | new — mirrors r2r's structured record |

**Record schema (the slice's contract):** one completion log per request with `request_id`, `method`, `path`, `status`, `duration_ms`, and `workspace_id`/`user_id` when a Principal is resolved. Logger interface = `{info(obj, msg), warn(obj, msg), error(obj, msg)}` (matches graceful-drain) defaulting to a JSON-line emitter; injectable for tests + composition with the existing per-feature loggers.

### Technique 2 — API boundary OTel span + the R2.4 deferred boundary (Q5)

The middleware starts ONE span per request: `tracer.startSpan('HTTP {method} {route}')`, attributes `{ 'http.request.method', 'http.route', 'http.response.status_code', 'request.id', 'workspace.id'? }`, status `SpanStatusCode.ERROR` on 5xx, ended in `finally`. The tracer comes from the now-activated `tracer?: Tracer` slot (`app.ts:82-83` changes from `never` to `Tracer`), defaulting to `trace.getTracer('@usetheo/rag-api')` (a no-op tracer until an SDK is registered at deploy).

**R2.4 boundary (the explicit no-workaround contract):** this slice owns the **API boundary span** (the parent). The LIB pipeline spans (R2.4: ≥7 per `pipeline.ingest`/`answer`) are a SEPARATE lib slice; when R2.4 ships, lib spans created within `context.with(activeSpan, …)` automatically nest under this API span via OTel context propagation. Until then the API span is a complete, valuable standalone parent. The opaque `trace_id` payload (`packages/core/.../pipeline/answer.ts`, `retrievals.ts`) stays as the response-body correlation field — orthogonal to the OTel span (it predates OTel; not removed).

---

## Cross-cutting Comparison

| Dimension | r2r | this project (target) |
|---|---|---|
| Request-id | request.id + access-log filter | Hono-native `requestId` + `x-request-id` header |
| Per-request state | ContextVar (`context.py`) | Hono `Context` (explicit `c`) |
| Structured logs | dictConfig + filter (`logging_config.py`) | in-house JSON-line logger (pino-shaped interface) |
| Tracing | (n/a in the read scope) | `@opentelemetry/api` boundary span (facade, env-gated SDK) |
| Deps | stdlib logging | Hono-native request-id + `@opentelemetry/api` (+1) |

## ADRs

### D1 — Ship the API boundary observability now; defer lib pipeline spans (R2.4) as the documented nesting boundary

**Decision:** Implement request-id (Hono-native) + structured request logs + one `@opentelemetry/api` span per request at the API boundary, injected via the activated `tracer?` slot. Lib pipeline spans (R2.4) nest under this parent later via OTel context propagation — documented, not built here.

**Rationale:** R2.4 is a LIB completeness gate (≥7 spans/invocation), not an API correctness blocker (Q5); the API boundary span is a valid standalone parent. r2r proves the request-context-middleware pattern (`project_schema.py:21-70`). Shipping the API layer now delivers request correlation + structured logs + boundary tracing immediately (Unbreakable Rule 8 observability), with the deeper trace as a clean future extension — NOT a workaround (correct layering).

**Alternatives considered:** (a) block on R2.4 — REJECTED (the API layer is independent; blocking ships nothing). (b) build lib spans here too — REJECTED (scope creep into `@usetheo/rag`; R2.4 is its own slice).

**Consequences:** end-to-end debugging via request-id + boundary span today; full distributed trace assembly arrives with R2.4 (the API span is already the parent).

### D2 — Middleware ordering: requestId + observability OUTERMOST (before auth), on `*`

**Decision:** register `requestId()` then the observability (log+span) middleware before `bearerAuth`/`rateLimit`, scoped to `*` so healthz, openapi.json, 401s, and 429s all get a request-id + span.

**Rationale:** an error/401 without a correlation id is undebuggable; the span must wrap the entire request including auth rejection. Ordering matches r2r's outermost dispatch wrapper.

**Alternatives considered:** scope to `/v1/*` only — REJECTED (healthz + auth-failures lose correlation).

**Consequences:** every response carries `x-request-id`; every request produces one span + one completion log.

### D3 — In-house thin structured logger (not pino) matching the existing injectable convention

**Decision:** a ~20-line JSON-line logger (`{info,warn,error}(obj,msg)`) defaulting to stdout, injectable; conforms to the existing `graceful-drain`/`webhook-reconciler` logger interface.

**Rationale:** the project already uses this pino-shaped injectable interface; a thin JSON emitter avoids pino's transitive tree + worker-transport complexity for an API that needs structured request lines (KISS + Rule 9's thin-helper exception). It composes with the existing per-feature loggers.

**Alternatives considered:** adopt `pino` — viable + battle-tested, but adds a dependency tree for what is a thin need; recorded as the alternative if log volume/perf later demands it.

**Consequences:** structured JSON logs with zero new dep; swap to pino later behind the same interface if needed.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Use Hono-native `requestId()` (zero dep) + `x-request-id` header; expose `getRequestId(c)` | Q2, Q3, D2 | HIGH |
| 2 | Add a thin structured JSON logger (`logger.ts`) conforming to the existing `{info,warn,error}(obj,msg)` interface | Q4, D3, architecture.md | HIGH |
| 3 | Add `@opentelemetry/api` (+1 dep); observability middleware starts one boundary span per request with `http.*` + `request.id` attributes | Q2, Q5, D1, Rule 9 | HIGH |
| 4 | Activate the `tracer?: Tracer` slot (from `never`) in `CreateAppOptions`, default `trace.getTracer('@usetheo/rag-api')` | Q5, D1, D2 | HIGH |
| 5 | Register requestId + observability middleware OUTERMOST on `*` (before auth) | Q3, D2 | HIGH |
| 6 | Tests: x-request-id present + propagated; structured log record fields; one span/request with attributes + ERROR status on 5xx (in-memory tracer stub) | Q1, testing.md | HIGH |
| 7 | DEFER lib pipeline spans (R2.4) — document the API span as the parent; lib spans nest later | Q5, D1 | LOW (other slice) |

## Blocked questions (if any)

(none — Q1–Q5 answered with citations.)

## Halt-loop progress (audit trail)

- Iterations used: 1 (single-pass; references pre-verified)
- Questions answered: 5 / 5
- Coverage corners populated: 4 / 4
- Citations verified: r2r logging_config.py:9-99, context.py:1-15, middleware/project_schema.py:21-70, app.py; project app.ts:82-83,328-332; hono request-id native

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-api-observability-plan.md`
- Existing: `packages/api/src/server/app.ts` (tracer slot + middleware registration), `packages/api/src/server/middleware/{auth,rate-limit}.ts`, `packages/api/src/server/queue/graceful-drain.ts` (logger convention)
- Reference: `.claude/knowledge-base/references/r2r/py/core/utils/{logging_config,context}.py`, `.../main/middleware/project_schema.py`
- Project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`
- Deferred (other slice): R2.4 lib pipeline spans (≥7/invocation)
