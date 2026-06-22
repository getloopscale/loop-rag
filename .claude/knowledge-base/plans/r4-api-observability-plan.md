---
slug: r4-api-observability
created_at: 2026-06-22
goal: Ship API-boundary observability — per-request id (x-request-id) + structured request log + one OpenTelemetry span per request — measured by an integration suite asserting all three, with lib pipeline spans (R2.4) deferred as the documented nesting boundary.
---

# Plan: API-layer observability (`r4-api-observability`)

> **Version 1.0** — Adds API-boundary observability to `packages/api`: Hono's native `requestId` middleware (zero new dep — `x-request-id` header + `c.get('requestId')`), a thin structured JSON logger emitting one request-completion record (`{request_id, method, path, status, duration_ms, workspace_id?, user_id?}`), and ONE OpenTelemetry span per HTTP request via the `@opentelemetry/api` facade (zero runtime cost when no SDK is registered), injected through the now-activated `tracer?` slot. Registered OUTERMOST (before auth) on `*` so healthz/401/429 are all correlated + traced. The API span is the PARENT under which lib pipeline spans (R2.4) nest later via OTel context propagation — R2.4 is a LIB completeness gate, NOT a correctness blocker (verified in discovery). Grounded in `knowledge-base/discoveries/blueprints/r4-api-observability-blueprint.md` (SHIPPABLE_WITH_CAVEATS) — ADRs D1 (API span now / lib spans deferred), D2 (outermost ordering), D3 (thin in-house logger). One new dep: `@opentelemetry/api` (the OTel facade; SDK/exporter env-gated at deploy; Unbreakable Rule 9 — standard, not reinvented).

## Goal

> Enable per-request correlation + tracing at the API boundary (an `x-request-id` header, one structured completion log, and one OTel span per request with `http.*` + `request.id` attributes), so that any request is debuggable end-to-end, measured by `observability.integration.test.ts` asserting: x-request-id present + propagated, the structured log record fields, and one span per request (ERROR status on 5xx) via an injected in-memory tracer.

## Context

`packages/api/ROADMAP.md:149` marks `r4-api-observability` PENDENTE "(bloqueador: R2.4 lib spans)". The 2026-06-22 discovery established R2.4 is a LIB completeness gate (≥7 spans per pipeline invocation, per the dogfood gate), NOT an API correctness blocker: the API boundary span is a valid standalone parent under which lib spans nest later. `app.ts` has no request-id/structured-logging/tracing; the `tracer?: never` slot is reserved (`app.ts:82-83`); Hono ships a native `requestId` middleware; the project already uses a pino-shaped injectable `logger.info({obj}, msg)` convention (`graceful-drain.ts:19-20`). r2r's request-context middleware (`references/r2r/py/core/main/middleware/project_schema.py:21-70`) is the set→call→reset precedent.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/shared/logger.ts` (NEW) | 0 | — | (NEW) thin structured JSON logger `{info,warn,error}(obj,msg)` | — |
| `packages/api/src/server/shared/logger.test.ts` (NEW) | 0 | — | (NEW) unit tests | — |
| `packages/api/src/server/middleware/observability.ts` (NEW) | 0 | — | (NEW) request-log + OTel boundary-span middleware | — |
| `packages/api/src/server/middleware/rate-limit.ts` | ~110 | `71a8f59` (2026-06-12) | middleware-factory + `MiddlewareHandler` pattern reference | read-only reference (pattern to mirror) |
| `packages/api/src/server/app.ts` | ~390 | `5ab67a2` (2026-06-21) | composition root: `tracer?: never` slot (:82-83); middleware `app.use` (:328,332) | activate `tracer?: Tracer`; register requestId + observability OUTERMOST; additive — no existing behavior change |
| `packages/api/tests/integration/observability.integration.test.ts` (NEW) | 0 | — | (NEW) integration tests | — |
| `packages/api/package.json` | — | — | api manifest | add `@opentelemetry/api` (the only new dep) |
| `CHANGELOG.md` | — | — | public contract | add `[Unreleased] § Added` entry |
| `packages/api/ROADMAP.md` | — | — | roadmap | post-merge: note API-layer observability DONE; R2.4 lib spans still pending |

### Current callers / dependents

- **Symbol:** `createApp` (`app.ts`) — callers: server entrypoint + every test via `createApp(...)`. Adding requestId + observability middleware is additive; activating `tracer?` from `never` to `Tracer` is backward-compatible (optional, defaults to a no-op tracer).
- **Symbol:** existing middleware `bearerAuth`/`rateLimitMiddleware` (`app.ts:328,332`) — NOT changed; the new middleware registers BEFORE them.
- **Symbol:** the `DrainLogger`-style `{info,error}(obj,msg)` convention (`graceful-drain.ts:19-20`) — the new logger conforms so injected loggers compose.

### Domain glossary

- **request-id** — a per-request correlation id (Hono `requestId()` → `x-request-id` header + `c.get('requestId')`).
- **boundary span** — one OTel span wrapping the whole HTTP request (the parent for any nested lib spans).
- **structured log** — a JSON record (one per request completion) with stable fields for machine parsing.
- **no-op tracer** — `@opentelemetry/api`'s default tracer when no SDK is registered (zero cost; dev/test pay nothing).
- **R2.4** — the separate LIB slice emitting ≥7 pipeline spans; nests under the boundary span when it ships.

### Architecture boundaries affected

- `shared/logger.ts` + `middleware/observability.ts` live at the interface layer (`packages/api/src/server`). The tracer is injected at the composition root via the reserved slot (DIP, `rules/architecture.md § 1-2`). No core/domain change. The OTel SDK/exporter are deploy-time concerns, never imported by app code.

## Prior Art & Related Work

- **Blueprint:** `knowledge-base/discoveries/blueprints/r4-api-observability-blueprint.md` — Q2 (deps), Q4 (log record), Q5 (R2.4 boundary), ADRs D1/D2/D3.
- **Reference (r2r):** `knowledge-base/references/r2r/py/core/main/middleware/project_schema.py:21-70` (set→call→reset dispatch); `.../core/utils/logging_config.py:9-99` (structured access-log record).
- **Internal:** `packages/api/src/server/queue/graceful-drain.ts:19-20` (the `{info,error}(obj,msg)` logger convention); `packages/api/src/server/middleware/rate-limit.ts:88-93` (middleware-factory pattern); `packages/api/src/server/app.ts:82-83` (the `tracer?` slot to activate).
- **External:** `@opentelemetry/api` (the tracing facade) + `hono/request-id` (native).

## Objective

- [ ] Thin structured JSON logger (`{info,warn,error}(obj,msg)`) — `shared/logger.ts`.
- [ ] Observability middleware: per-request structured completion log + one OTel boundary span (attributes `http.request.method`, `http.route`, `http.response.status_code`, `request.id`, `workspace.id?`; ERROR status on 5xx).
- [ ] Hono-native `requestId()` wired + `x-request-id` on every response; `tracer?: Tracer` slot activated (default `trace.getTracer('@usetheo/rag-api')`).
- [ ] Middleware registered OUTERMOST (before auth) on `*`.
- [ ] Integration tests: x-request-id present + propagated; structured log fields; one span/request + ERROR on 5xx (injected in-memory tracer) — `pnpm --filter @usetheo/rag-api test:integration -t observability` exits 0.
- [ ] CHANGELOG updated; `@opentelemetry/api` added; full suite + typecheck + lint green — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint`.

## ADRs

### D1 — Ship the API boundary span now; defer lib pipeline spans (R2.4) as the documented nesting boundary

**Decision:** Implement request-id + structured logs + one `@opentelemetry/api` span per request at the API boundary, injected via the activated `tracer?` slot. Lib pipeline spans (R2.4) nest under this parent later via OTel context propagation — documented, not built here.

**Rationale:** R2.4 is a LIB completeness gate (≥7 spans/invocation), not an API correctness blocker (discovery Q5); the boundary span is a valid standalone parent. Shipping the API layer now delivers correlation + structured logs + boundary tracing immediately (Unbreakable Rule 8), with the deeper trace a clean future extension — NOT a workaround (correct layering).

**Alternatives considered:** (a) block on R2.4 — REJECTED (API layer is independent; ships nothing). (b) build lib spans here — REJECTED (scope creep into `@usetheo/rag`).

**Consequences:** end-to-end debugging via request-id + boundary span today; full distributed trace arrives with R2.4 (the API span is already the parent).

### D2 — Middleware ordering: requestId + observability OUTERMOST (before auth), on `*`

**Decision:** register `requestId()` then the observability middleware before `bearerAuth`/`rateLimit`, scoped to `*` so healthz, openapi.json, 401s, 429s all get a request-id + span.

**Rationale:** an error/401 without a correlation id is undebuggable; the span must wrap the entire request including auth rejection (r2r outermost dispatch).

**Alternatives considered:** scope to `/v1/*` — REJECTED (healthz + auth-failures lose correlation).

**Consequences:** every response carries `x-request-id`; every request produces one span + one completion log.

### D3 — In-house thin structured logger (not pino), matching the existing injectable convention

**Decision:** a ~25-line JSON-line logger (`{info,warn,error}(obj,msg)`) defaulting to stdout, injectable; conforms to the existing `graceful-drain` logger interface.

**Rationale:** the project already uses this pino-shaped injectable interface; a thin emitter avoids pino's transitive tree + worker-transport for an API that needs structured request lines (KISS + Rule 9's thin-helper exception).

**Alternatives considered:** adopt `pino` — viable; recorded as the alternative if log volume/perf later demands it.

**Consequences:** structured JSON logs, zero new logging dep; swap to pino later behind the same interface.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| OTel facade with no SDK registered does nothing visible (no exported spans in dev) | Low | By design — zero cost without SDK; the span IS created (asserted via injected in-memory tracer); SDK/exporter env-gated at deploy | implementer |
| API span without lib spans is a shallow trace until R2.4 | Medium | Documented boundary (D1); the boundary span + request-id already enable correlation; R2.4 nests later | implementer |
| Middleware on `*` adds per-request overhead (span + log) to healthz | Low | Span start/end + one log line is microseconds; healthz correlation is worth it | implementer |
| Structured-log volume in production | Low | One line per request (completion only); level-gated; injectable logger can be swapped/sampled | implementer |
| `@opentelemetry/api` new dep | Low | Industry-standard facade, ~50KB, zero transitive runtime cost without SDK; `pnpm audit` clean (verify) | implementer |

## Unresolved Questions

- Q1 — Should the boundary span also record `workspace.id`/`user.id`? → Resolved: yes WHEN a Principal is resolved (after auth runs) — set as a span attribute + log field if `getPrincipal(c)` succeeds; absent for healthz/401 (no principal). The span is started before auth, attributes enriched after `next()` when available.
- Q2 — Healthz noise? → Resolved at plan time: healthz IS traced/logged (correlation > noise); log level `info`; ops can filter by path if needed (mirrors r2r's HTTPStatusFilter precedent, deferred).

## Dependencies

**One new dependency: `@opentelemetry/api`** — the OpenTelemetry tracing facade (industry standard; Unbreakable Rule 9 — do NOT reimplement tracing). It is a zero-runtime-cost facade when no SDK is registered (returns a no-op tracer). The OTel **SDK + exporter** (`@opentelemetry/sdk-trace-node`, OTLP/Jaeger) are env-gated at DEPLOY, NOT app dependencies. `hono/request-id` is NATIVE (already in `hono@4.12.25`). The structured logger is in-house (zero dep, D3).

| Package | Version | Workspace | Used for |
|---|---|---|---|
| `@opentelemetry/api` | `^1.9.0` | `@usetheo/rag-api` | tracing facade: `trace.getTracer`, `Span`, `SpanStatusCode` |
| `hono` (`hono/request-id`) | `^4.12.25` (existing) | `@usetheo/rag-api` | native per-request id middleware (no new dep) |

`/deps-audit` runs after the add; `@opentelemetry/api` has no known CVE.

## Dependency Graph

```
Phase 0 (structured logger) ──▶ Phase 1 (observability middleware + requestId + tracer slot + wiring) ──▶ Phase 2 (Integration Validation)
```

---

## Phase 0: Structured logger

**Objective:** the thin injectable JSON logger, unit-tested.

### T0.1 — `createJsonLogger`

#### Objective
Add `shared/logger.ts` exporting `createJsonLogger(sink?)` → `{info,warn,error}(obj, msg)` emitting one JSON line per call (`{level, msg, ...obj}`), defaulting to stdout.

#### Why this step (action + reasoning)
1. **What this step does** — a structured logger conforming to the existing `{info,error}(obj,msg)` convention.
2. **Why it is necessary now** — the observability middleware (Phase 1) emits the request-completion record through it; keeping it a pure, sink-injectable unit makes it testable without capturing real stdout (testing.md).

#### Evidence
`graceful-drain.ts:19-20` (the interface to match); blueprint D3 + Q4; r2r `logging_config.py:9-99`.

#### Files to edit
```
packages/api/src/server/shared/logger.ts (NEW) — createJsonLogger + Logger type
packages/api/src/server/shared/logger.test.ts (NEW) — RED unit tests
```

#### Deep file dependency analysis
- No imports beyond a `sink: (line: string) => void` (default `console.log`). The middleware (Phase 1) imports `createJsonLogger`.

#### Deep Dives
- `Logger = { info, warn, error: (obj: object, msg: string) => void }`. Each emits `sink(JSON.stringify({ level, msg, ...obj }))`.
- Edge cases: non-serializable obj (circular) → guard with a try/catch falling back to `{level,msg,_logError:'unserializable'}`; empty obj `{}` → `{level,msg}`.

#### Pseudo-code / Signatures
```pseudocode
createJsonLogger(sink = (l)=>console.log(l)):
  emit(level, obj, msg) = sink(safeStringify({ level, msg, ...obj }))
  return { info:(o,m)=>emit('info',o,m), warn:..., error:... }
# Example: logger.info({request_id:'r1', status:200}, 'request')
#   → sink('{"level":"info","msg":"request","request_id":"r1","status":200}')
```

#### Tasks
1. Implement createJsonLogger + Logger type + safe stringify.

#### TDD
```
RED:     test_logger_info_emits_json_line_with_fields() — info({a:1},'m') → parsed line {level:'info',msg:'m',a:1}
RED:     test_logger_levels_set_correct_level() — warn/error set level
RED:     test_logger_handles_unserializable_obj() — circular obj → fallback line, no throw
GREEN:   implement createJsonLogger
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t "createJsonLogger"
```

#### Concurrency tests
(none — single-threaded) synchronous emit.

#### Acceptance Criteria
- [ ] info/warn/error emit one parseable JSON line with `{level,msg,...obj}`; unserializable obj does not throw — `pnpm --filter @usetheo/rag-api test -t "createJsonLogger"` exits 0.
- [ ] Pass: coverage ≥ 90%; size ≤ 500; lint clean — `pnpm --filter @usetheo/rag-api lint` exits 0.

#### DoD
- [ ] unit tests green; typecheck clean — `pnpm -r typecheck`.

---

## Phase 1: Observability middleware + wiring

**Objective:** request-id + structured log + boundary span, registered outermost; tracer slot activated.

### T1.1 — observability middleware + requestId + tracer slot + createApp wiring

#### Objective
Add `middleware/observability.ts` (`observability({logger, tracer})` → MiddlewareHandler) that, per request: starts an OTel span, runs `next()`, records status/duration, enriches `request.id` + `workspace.id` (when principal resolved), sets ERROR span status on 5xx, ends the span, and emits one structured completion log. Wire `requestId()` + `observability(...)` OUTERMOST in `createApp`; activate `tracer?: Tracer` (default `trace.getTracer('@usetheo/rag-api')`).

#### Why this step (action + reasoning)
1. **What this step does** — the user-visible deliverable (the Goal metric): correlation + structured logs + boundary tracing.
2. **Why it is necessary now** — it is the slice; ordering it outermost (D2) ensures even 401/healthz are correlated; the tracer slot makes the span injectable/testable (DIP).

#### Evidence
`rate-limit.ts:88-93` (middleware-factory pattern); `app.ts:82-83,328-332` (slot + registration); blueprint Q3/Q5 + D1/D2; `@opentelemetry/api` facade; `hono/request-id`.

#### Files to edit
```
packages/api/src/server/middleware/observability.ts (NEW) — middleware factory
packages/api/src/server/app.ts — activate tracer?: Tracer; register requestId() + observability() outermost
packages/api/package.json — add @opentelemetry/api
packages/api/tests/integration/observability.integration.test.ts (NEW) — RED integration
```

#### Deep file dependency analysis
- `observability.ts` imports `@opentelemetry/api` (`trace`, `SpanStatusCode`, `Tracer`), `createJsonLogger`, `getRequestId` (hono request-id helper or `c.get('requestId')`), `getPrincipal`.
- `app.ts`: `tracer?: never` → `tracer?: Tracer`; import `requestId` from `hono/request-id` + `observability`; register `app.use('*', requestId()); app.use('*', observability({ logger, tracer }))` BEFORE bearerAuth. Backward compatible (optional tracer; default no-op tracer).

#### Deep Dives
- Middleware: `const span = tracer.startSpan(\`HTTP \${c.req.method}\`); const t0 = performance.now(); try { await next(); } finally { const ms = performance.now()-t0; const status = c.res.status; span.setAttribute('http.response.status_code', status); span.setAttribute('http.request.method', c.req.method); span.setAttribute('http.route', c.req.path); span.setAttribute('request.id', getRequestId(c)); const p = tryGetPrincipal(c); if (p) span.setAttribute('workspace.id', p.workspaceId); if (status>=500) span.setStatus({code:SpanStatusCode.ERROR}); span.end(); logger.info({request_id, method, path, status, duration_ms: ms, workspace_id?, user_id?}, 'request'); }`.
- Invariant: the middleware NEVER changes the response (observe-only); errors from inner handlers propagate to onError (the span still ends + logs in `finally`).
- Edge cases: principal not resolved (healthz/401) → omit workspace/user; tracer is the no-op default → span methods are safe no-ops.

#### Pseudo-code / Signatures
```pseudocode
observability({logger, tracer}): MiddlewareHandler = async (c, next) =>
  span = tracer.startSpan('HTTP ' + c.req.method)
  t0 = performance.now()
  try: await next()
  finally:
    ms = performance.now() - t0; status = c.res.status
    set span attrs (method, route, status, request.id, workspace.id?)
    if status >= 500: span.setStatus(ERROR)
    span.end()
    logger.info({request_id, method, path:c.req.path, status, duration_ms:ms, workspace_id?, user_id?}, 'request')
```

#### Tasks
1. Add @opentelemetry/api. 2. Implement observability middleware. 3. Activate tracer slot + wire requestId + observability outermost in createApp.

#### TDD
```
RED:     test_response_has_x_request_id_header() — any request → x-request-id present (uuid)
RED:     test_request_id_is_propagated_from_inbound_header() — inbound x-request-id echoed
RED:     test_one_span_per_request_with_http_attributes() — injected in-memory tracer records 1 span with method/route/status/request.id
RED:     test_span_status_error_on_5xx() — a route that 500s → span status ERROR
RED:     test_structured_log_emitted_with_fields() — injected logger sink captures {request_id,method,path,status,duration_ms}
RED:     test_healthz_is_traced_and_correlated() — GET /v1/healthz → x-request-id + 1 span (outermost on *)
GREEN:   implement middleware + wiring
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t "observability"
```

#### Concurrency tests
(none — single-threaded) per-request span/log; no shared mutable state (each request gets its own span + log record).

#### Acceptance Criteria
- [ ] x-request-id present + propagated; one span/request with http.* + request.id; ERROR on 5xx; structured log per request — `pnpm --filter @usetheo/rag-api test:integration -t "observability"` exits 0.
- [ ] Existing suites unaffected (observe-only middleware) — `pnpm --filter @usetheo/rag-api test` exits 0.
- [ ] Pass: each new file ≤ 500; lint clean; coverage ≥ 90% on changed files — `pnpm --filter @usetheo/rag-api lint` exits 0.

#### DoD
- [ ] integration + contract green; typecheck clean — `pnpm -r typecheck`; CHANGELOG updated.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Structured JSON logger | T0.1 | createJsonLogger (thin, injectable) |
| 2 | Per-request id + x-request-id header | T1.1 | hono-native requestId() outermost |
| 3 | Structured request-completion log | T1.1 | observability middleware logs {request_id,method,path,status,duration_ms,workspace_id?,user_id?} |
| 4 | One OTel boundary span per request | T1.1 | observability middleware span via @opentelemetry/api |
| 5 | Span ERROR status on 5xx | T1.1 | setStatus(ERROR) when status>=500 |
| 6 | Tracer injectable (DIP, test seam) | T1.1 | tracer?: Tracer slot activated; default no-op tracer |
| 7 | Outermost ordering (healthz/401 correlated) | T1.1 | registered before auth on `*` |
| 8 | R2.4 lib spans deferred (documented boundary) | T1.1 | API span (built in T1.1) is the parent; lib spans nest later (D1) |
| 9 | Minimal deps (Rule 9) | T0.1, T1.1 | hono-native request-id + @opentelemetry/api facade + in-house logger |

**Coverage: 9/9 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `THEORAG_PG_URI=... pnpm -r test && pnpm --filter @usetheo/rag-api test:integration` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint`
- [ ] File-size budget respected; new files ≤ 500 — `wc -l packages/api/src/server/middleware/observability.ts` < 500
- [ ] CHANGELOG.md updated under `[Unreleased] § Added`
- [ ] Backward compatibility preserved — existing contract/integration suites green; observe-only middleware changes no responses — `pnpm --filter @usetheo/rag-api test` exits 0
- [ ] `@opentelemetry/api` added; `pnpm audit` clean
- [ ] **Runtime-metric proof** — the structured request log + span are observed in an integration run (injected sink/tracer capture them)
- [ ] R2.4 boundary documented (lib pipeline spans deferred; API span is the parent) — `grep -q R2.4 packages/api/ROADMAP.md`
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merge

## Failure scenarios (when I/O external)

The slice is observe-only middleware (no new external I/O); it wraps existing handlers. Failure modes it must tolerate:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| inner handler | handler throws (reaches onError) | a route that throws | span still ends + log emitted in `finally`; error propagates to onError (status from the error response) |
| tracer (no SDK) | no exporter registered | default no-op tracer | span methods are safe no-ops; no crash; log still emitted |
| logger sink | sink throws | injected throwing sink | middleware does not crash the request (log failure is swallowed/guarded) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate request-id + structured log + boundary span end-to-end.

### Execution
```
THEORAG_PG_URI="postgresql://therag:therag@localhost:5433/therag" pnpm -r test
THEORAG_PG_URI="postgresql://therag:therag@localhost:5433/therag" pnpm --filter @usetheo/rag-api test:integration
pnpm -r typecheck
pnpm --filter @usetheo/rag lint && pnpm --filter @usetheo/rag-api lint
```

### Acceptance Criteria
- [ ] All suites green (unit + contract + integration) — `pnpm -r test && pnpm --filter @usetheo/rag-api test:integration` exits 0
- [ ] Coverage ≥ 90% on changed files — `pnpm -r coverage` ≥ 90
- [ ] Zero type errors / lint warnings — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint`
- [ ] x-request-id present + propagated; one span/request (ERROR on 5xx); structured log per request — `pnpm --filter @usetheo/rag-api test:integration -t observability` exits 0
- [ ] Failure scenarios green — handler-throws + no-op-tracer + throwing-sink exercised — `pnpm --filter @usetheo/rag-api test:integration -t observability` exits 0

### If Validation Fails
1. Separate plan-caused from pre-existing. 2. Fix plan-caused. 3. Re-run. 4. Log pre-existing in the PR.
