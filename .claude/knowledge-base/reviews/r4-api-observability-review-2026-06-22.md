# Review: r4-api-observability

**Date:** 2026-06-22
**Verdict:** READY_TO_MERGE
**Post-absorption status:** READY_TO_USE — every HIGH + MEDIUM + the two OTel-correctness LOWs were FIXED in commit `57a9fee` (not merely documented). See § Resolution.
**Reviewers (spawned agents):** 5 (review-r4-api-observability-architecture, cross-validation, review-r4-api-observability-domain-observability, review-r4-api-observability-tests, review-r4-api-observability-wiring)
**Total findings:** 22 (original) → 0 open above LOW after absorption

## Resolution (absorbed in commit 57a9fee — re-validated PASS)

The base verdict (0 BLOCKER, 1 HIGH, 3 MEDIUM) already qualified for READY_TO_MERGE.
Per the FAANG-level / no-workaround mandate, every actionable finding was FIXED, not deferred:

| Finding | Sev | Resolution |
|---|---|---|
| F-arch-1 / F-xval-1 | HIGH / MED | Removed unused `@opentelemetry/api` from `packages/core/package.json`. Empirically verified: `pnpm install` + `pnpm -r typecheck` both PASS without it — the earlier dual-instance drizzle regression does not reproduce with a clean lockfile. Dep stays only in `@usetheo/rag-api` (where it is actually imported). YAGNI honored. |
| F-dom-1 | MEDIUM | `http.route` now uses `c.req.routePath` (the matched route TEMPLATE, e.g. `/v1/collections/:id`), not the concrete path with ids. Bounds OTel span cardinality per HTTP semconv. Probed Hono behaviour empirically (template resolved correctly in the outer `*` middleware's `finally`). |
| F-tests-1 | MEDIUM | Added the plan's declared failure-scenario tests that were missing: throwing log sink does not crash the request, no-op default tracer, handler-throw still ends span + emits completion log. Also added route-template + 4xx-not-error assertions. Suite grew 6 → 11 integration tests. |
| F-arch-2 | MEDIUM | Replaced the duplicated `PrincipalLike` interface + stringly-typed `c.get('principal')` cast with a non-defaulting `peekPrincipal(c)` accessor exported from `auth.ts` (DRY + typed). |
| F-dom-2 | LOW | Boundary span is now `SpanKind.SERVER` (correct inbound-HTTP root-span classification for RED metrics / service graph). |
| F-dom-5 | LOW | Added a `route` (template) field alongside `path` (concrete) in the structured completion log for aggregation. |
| F-arch-3, F-tests-3, F-xval-2/3, F-dom-3, F-wire-1/2, F-tests-2 | LOW/INFO | Advisory / verified-correct / accepted as-is (typed-context refactor is broader scope; atomic test+impl commit ordering; semver-compatible `^1.9.1`; intentional custom attrs; check_wiring.py monorepo path artifact). |

**Re-validation after the fixes:** `run_validation.py r4-api-observability` exit 0 (4 PASS / 1 WARN dogfood / 2 SKIP / 0 FAIL); api suite 554 passed; observability integration 11 passed; `pnpm -r typecheck` Done; lint 0 errors.

**Original findings below (pre-absorption snapshot).**

**Total findings:** 22

## Findings summary by severity

| Severity | Count |
|---|---|
| BLOCKER | 0 |
| HIGH | 1 |
| MEDIUM | 3 |
| LOW | 5 |
| INFO | 13 |

## HIGH findings (1)

### F-arch-1: @opentelemetry/api added to packages/core but never imported anywhere in packages/core/src — out-of-scope orphan dependency.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/core/package.json` line 108
- **Plan reference:** ## Dependencies — declares ONE new dep `@opentelemetry/api` scoped to `@usetheo/rag-api` only
- **Evidence:**

  ```json
  // packages/core/package.json
  "dependencies": {
    "@opentelemetry/api": "^1.9.1",   // <-- added
    ...
  }
  ```
  ```
  $ grep -rn "@opentelemetry/api" packages/core/src
  (no matches)
  ```
  The plan's `## Dependencies` table declares `@opentelemetry/api` for workspace `@usetheo/rag-api` ONLY. core got the dep with zero src usage.

- **Recommended action:** Either (a) remove `@opentelemetry/api` from packages/core/package.json if it is unused (it is — no src import), or
(b) if it was added in anticipation of R2.4 lib spans, that is a YAGNI violation for THIS slice — defer the
add to the R2.4 slice that actually emits lib spans. Confirm with `pnpm why @opentelemetry/api` it is not a
required peer for the api package to resolve it.



## MEDIUM findings (3)

### F-arch-2: Local `PrincipalLike` interface + stringly-typed `c.get('principal')` duplicates the existing Principal type/accessor (DRY + stringly-typed coupling).

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/src/server/middleware/observability.ts` line 16
- **Plan reference:** Baseline Context § Current callers — `getPrincipal` / Principal convention in auth.ts
- **Evidence:**

  ```ts
  interface PrincipalLike {
    readonly workspaceId?: string;
    readonly userId?: string;
  }
  ...
  const principal = c.get('principal') as PrincipalLike | undefined;
  ```
  auth.ts already owns the contract:
  ```ts
  const PRINCIPAL_KEY = 'principal';
  export function getPrincipal(c: Context): Principal { ... }
  ```
  The literal `'principal'` is duplicated from `PRINCIPAL_KEY`; `PrincipalLike` re-declares fields of `Principal`.
  Note: observability cannot call `getPrincipal()` directly because it always returns a DEFAULT principal
  (never undefined), and the middleware deliberately needs to distinguish "no principal" (healthz/401). That
  part of the design is sound — but the raw string key + duplicated shape is still avoidable coupling.

- **Recommended action:** Export `PRINCIPAL_KEY` (or a `tryGetPrincipal(c): Principal | undefined` that does NOT default) from auth.ts
and consume it here, plus reuse a `Pick<Principal,'workspaceId'|'userId'>` instead of a hand-rolled
PrincipalLike. This keeps the principal context-key contract single-sourced in auth.ts.


### F-dom-1: `http.route` is set to `c.req.path` (the CONCRETE path, e.g. `/v1/collections/col_abc123`), not the route template (`/v1/collections/:id`). This is a real OTel anti-pattern: `http.route` is contractually the low-cardinality path template. Feeding concrete paths produces unbounded cardinality on any tracing/metrics backend that indexes `http.route` (one time-series per unique id), the exact problem route-templating exists to prevent. It also leaks resource identifiers into a span attribute that ops dashboards treat as a low-cardinality dimension. Every collection/document/element route in this API carries an id segment, so the blast radius is the whole `/v1/*` surface, not an edge.


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/middleware/observability.ts` line 45
- **Plan reference:** Objective bullet 2 + blueprint Coverage Corner 4 Technique 2 (attributes 'http.route')
- **Domain anchor:** OpenTelemetry HTTP semantic conventions — `http.route` is defined as the matched route TEMPLATE (low cardinality), explicitly NOT the concrete request URL
- **Evidence:**

  ```ts
  span.setAttribute('http.request.method', c.req.method);
  span.setAttribute('http.route', c.req.path);          // <-- concrete path, high-cardinality
  span.setAttribute('http.response.status_code', status);
  ```
  Hono exposes `c.req.routePath` (the registered template) for exactly this.
  Note: when this middleware runs on `*`, `c.req.routePath` may resolve to
  `/*` if read before routing settles — so the fix must read routePath
  AFTER `next()` (it is already in the `finally`, which is the right place),
  and the concrete URL, if still wanted, belongs in `url.path` /
  `http.target`, NOT `http.route`.

- **Recommended action:** In the `finally`, use the route template: `span.setAttribute('http.route', c.req.routePath ?? c.req.path)`. If the concrete path is still desired for debugging, record it under a distinct, cardinality-safe key (e.g. `url.path`) and keep `http.route` as the template. Same concern applies to the structured-log `path` field (see F-dom-5) — but the OTel-attribute violation is the higher-confidence one because `http.route` has a hard spec contract.


### F-tests-1: Declared failure scenario "throwing logger sink" is NOT exercised by any test, despite the implementation carrying an explicit guard for it.


- **Found by:** review-r4-api-observability-tests
- **File:** `packages/api/tests/integration/observability.integration.test.ts` line 61
- **Plan reference:** "Failure scenarios" table row 3 (logger sink throws → "middleware does not crash the request"); Final Phase Acceptance Criteria "Failure scenarios green — handler-throws + no-op-tracer + throwing-sink exercised"

- **Evidence:**

  grep -rnE "throw|reject" observability.integration.test.ts | grep -iE "sink|log" -> NONE
  observability.ts:52-67 wraps logger.info in try/catch with comment
    "A logging sink failure MUST NOT crash the request (observe-only)."
  The plan's Final-Phase AC literally lists "throwing-sink exercised" as a green gate,
  but no test injects a throwing sink. The guard is untested production behavior — a
  regression that removed the try/catch would pass the whole suite.

- **Recommended action:** Add integration test "test_request_succeeds_when_log_sink_throws": inject a logger whose info() throws, issue GET /v1/healthz, assert res.status === 200 (request not crashed). This is the regression test that protects observability.ts:65.



## LOW findings (5)

### F-arch-3: Two `c.get(...) as ...` casts bypass Hono's typed context variable map (ContextVariableMap) — soft `any`-shaped escape hatch.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/src/server/middleware/observability.ts` line 42
- **Plan reference:** Deep Dives — c.get('requestId') / c.get('principal') typed as string|undefined via cast
- **Evidence:**

  ```ts
  const requestId = (c.get('requestId') as string | undefined) ?? '';
  const principal = c.get('principal') as PrincipalLike | undefined;
  ```
  The agent contract forbids `any`; these casts are not literal `any` but achieve the same untyped access by
  asserting on an untyped `c.get`. Hono supports a typed `Variables` generic on the app so `c.get('requestId')`
  is statically `string`.

- **Recommended action:** Declare a `Variables` type on the OpenAPIHono instance (e.g. `{ requestId: string; principal: Principal }`)
so `c.get('requestId')` / `c.get('principal')` are statically typed and the `as` casts disappear. Lower
priority because the values are genuinely optional at the outermost layer (set by later middleware).


### F-dom-2: The boundary span is created with `tracer.startSpan(\`HTTP ${c.req.method}\`)` and no options object, so it defaults to `SpanKind.INTERNAL`. For an inbound HTTP request span (the parent under which R2.4 lib spans will nest) the correct kind is `SpanKind.SERVER`. SpanKind drives RED metrics, service-graph edges, and root-span detection in most backends (Jaeger, Tempo, Honeycomb); an INTERNAL root will be mis-classified as a non-entry span and excluded from server-latency / service-map computations once a real SDK is registered at deploy. Severity is LOW because it is invisible today (no-op tracer) and trivially correct to set, but it WILL matter the moment an exporter is wired — and this slice's stated purpose is to be the parent span for the future distributed trace.


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/middleware/observability.ts` line 34
- **Plan reference:** Blueprint Coverage Corner 4 Technique 2 (API boundary OTel span)
- **Domain anchor:** OpenTelemetry trace semantics — an inbound HTTP server span SHOULD have SpanKind.SERVER
- **Evidence:**

  ```ts
  const span = deps.tracer.startSpan(`HTTP ${c.req.method}`);
  ```
  No `{ kind: SpanKind.SERVER }` passed. The plan/blueprint never specify
  SpanKind, so this is a domain gap in the design itself, not a deviation
  from the plan.

- **Recommended action:** Pass the kind explicitly: `tracer.startSpan(\`HTTP ${c.req.method}\`, { kind: SpanKind.SERVER })` (import `SpanKind` from `@opentelemetry/api`). Optionally set the span name to `\`${method} ${routeTemplate}\`` once F-dom-1 is fixed, matching OTel's recommended span-name shape `{method} {http.route}`.


### F-dom-5: The structured completion log records `path: c.req.path` — the concrete path including resource ids. Unlike F-dom-1 this is NOT a spec violation (log records routinely carry the concrete URL), so severity is LOW. The note: a log analytics backend that facets on `path` will see unbounded distinct values, and the field doubles as a soft PII/identifier sink. The cleanest shape is to log BOTH a low-cardinality `route` (template) and the concrete `path`, so dashboards group on `route` and `path` stays for drill-down. Field names themselves (`request_id, method, path, status, duration_ms, workspace_id?, user_id?`) are consistent and snake_cased — good.


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/middleware/observability.ts` line 57
- **Plan reference:** Objective bullet 1 / Coverage Matrix #3 (structured request log fields)
- **Domain anchor:** Structured-logging cardinality / PII discipline (resource ids in a free-text indexed field)
- **Evidence:**

  ```ts
  deps.logger.info(
    { request_id: requestId, method: c.req.method, path: c.req.path,
      status, duration_ms: durationMs, ... },
    'request',
  );
  ```

- **Recommended action:** Optionally add a `route: c.req.routePath ?? c.req.path` field alongside `path` so log aggregation can group on the template. Not blocking.


### F-tests-2: The no-op default tracer path is only IMPLICITLY covered. createTestApp({}) (no injected tracer) is used by 2 tests, so the real trace.getTracer() no-op tracer runs and the requests succeed — but no test ASSERTS this as the no-op scenario, so the intent is not documented as executable behavior.


- **Found by:** review-r4-api-observability-tests
- **File:** `packages/api/tests/integration/observability.integration.test.ts` line 63
- **Plan reference:** "Failure scenarios" table row 2 (tracer no SDK → no-op tracer, "no crash"); Final Phase AC "no-op-tracer exercised"

- **Evidence:**

  app.ts:309  const tracer: Tracer = options.tracer ?? trace.getTracer('@usetheo/rag-api');
  observability.integration.test.ts:63,71  createTestApp({})  -> exercises the default no-op tracer
  No `it(...)` is named for / asserts the no-op-tracer-does-not-crash scenario.

- **Recommended action:** Either (a) add an explicit "test_noop_tracer_does_not_crash_request" asserting a request with no injected tracer returns 200, or (b) annotate one of the createTestApp({}) tests with a comment documenting it covers the no-op tracer scenario. Coverage exists in practice; the gap is documentation/intent, not behavior.


### F-tests-3: TDD RED/GREEN boundary is not visible in git history: each task shipped its test and implementation in one atomic commit (f03d953 for T0.1, 6d6e090 for T1.1), so the test-fails-first step cannot be verified from commit order.


- **Found by:** review-r4-api-observability-tests
- **File:** `packages/api/src/server/shared/logger.test.ts` line 1
- **Plan reference:** rules/cycle-implement.md Chain (RED → GREEN), plan TDD blocks
- **Evidence:**

  git show --stat f03d953 -> logger.test.ts + logger.ts in the SAME commit
  git show --stat 6d6e090 -> observability.integration.test.ts + middleware + app.ts in the SAME commit

- **Recommended action:** Process note only — tests exist, match prescribed names verbatim, and assert behavior. No action required for this slice; for future slices consider a RED commit (failing test) before the GREEN commit to make TDD auditable.



## INFO findings (13)

### F-arch-4: Default sink `console.log` in a production path — judged ACCEPTABLE: it is the intentional, injectable default sink documented in ADR D3, not stray debug logging.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/src/server/shared/logger.ts` line 33
- **Plan reference:** ADR D3 — in-house thin logger; T0.1 default sink console.log
- **Evidence:**

  ```ts
  export function createJsonLogger(sink: (line: string) => void = (l) => console.log(l)): Logger {
  ```
  This is the structured-logger's only stdout emission point and is fully injectable (createApp passes
  `options.logger ?? createJsonLogger()`; tests inject a capturing sink). It is NOT the forbidden
  "console.log in production path" anti-pattern (debug leftover) — it is the deliberate default JSON-line
  stdout sink per D3. SRP is clean (logger does one thing); DIP seam is correct (sink injected).

- **Recommended action:** None required. Optionally route the default sink through `process.stdout.write(line + '\n')` to avoid
console.log's implicit formatting overhead, but this is a micro-optimization, not an architectural defect.


### F-arch-5: DIP seam, ordering, and backward-compat all correct — tracer/logger injected at composition root, defaults are no-op/stdout, middleware registered OUTERMOST on `*` per ADR D2.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/src/server/app.ts` line 87
- **Plan reference:** T1.1 — activate tracer? slot from never to Tracer; register requestId + observability OUTERMOST
- **Evidence:**

  ```ts
  const tracer: Tracer = options.tracer ?? trace.getTracer('@usetheo/rag-api');
  app.use('*', requestId());
  app.use('*', observability({ logger: options.logger ?? createJsonLogger(), tracer }));
  ```
  tracer? widened from `never` to `Tracer` (backward compatible optional); both deps resolved at the
  composition root and passed down (architecture.md §1 composition-root rule, §2 DIP). Registration is
  before bearerAuth/rateLimit on `*` (D2). The `mapPgError` import move at line 51 is pure import-order
  churn (pre-existing at base 3731c1b:68) — not a defect.

- **Recommended action:** None. This is the correct DIP wiring. (Pre-existing `app.onError` console.warn/error from the
error-handling slice is out of this slice's scope and not flagged.)


### F-arch-6: Middleware design is sound: SRP (observe-only), span ends + log emitted in `finally` even when handler throws, logger sink failure guarded with try/catch so it never crashes the request.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/src/server/middleware/observability.ts` line 32
- **Plan reference:** T1.1 Deep Dives — observe-only finally block; failure scenarios (sink throws / no-op tracer)
- **Evidence:**

  ```ts
  try { await next(); }
  finally {
    ... span.end();
    try { deps.logger.info({...}, 'request'); }
    catch { /* sink failure MUST NOT crash the request */ }
  }
  ```
  Matches the plan's Failure scenarios table (handler-throws, no-op tracer, throwing-sink). MiddlewareHandler
  factory pattern mirrors rate-limit.ts. No coupling to response mutation (observe-only invariant honored).

- **Recommended action:** None. One nit: the swallowed sink error is silently dropped — acceptable for an observability sink (logging
the log failure risks recursion), but consider a single `console.error` of last resort if sink failures
should ever be diagnosable. Not a defect.


### F-arch-7: Unit tests well-shaped (one behavior each, AAA, injected sink, no I/O) — no architectural issues.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/src/server/shared/logger.test.ts` line 1
- **Plan reference:** T0.1 TDD — createJsonLogger unit tests
- **Evidence:**

  ```ts
  const log = createJsonLogger((l) => lines.push(l));
  ```
  Tests inject the sink (DIP), assert on parsed JSON shape, cover the unserializable edge case. INFO: no issues found.

- **Recommended action:** None.

### F-arch-8: Integration tests inject a fake Tracer + capturing logger (test seam used correctly) — they test OUR middleware, not the OTel SDK, per testing.md §4. No architectural issues.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/tests/integration/observability.integration.test.ts` line 1
- **Plan reference:** T1.1 TDD — integration suite with injected in-memory tracer + capturing logger
- **Evidence:**

  ```ts
  const { tracer, spans } = recordingTracer();
  const app = createTestApp({ tracer });
  ```
  The recordingTracer/capturingLogger fakes exercise the injection seam end-to-end (request-id header,
  span attributes, ERROR on 5xx, structured log). The `as unknown as Tracer` casts are confined to test
  fakes (acceptable — fakes only implement the used surface), not production code.

- **Recommended action:** None.

### F-arch-9: @opentelemetry/api added to the api package as planned (^1.9.1 ≥ planned ^1.9.0) and is actually imported (app.ts, observability.ts) — correct, in-scope dep add.

- **Found by:** review-r4-api-observability-architecture
- **File:** `packages/api/package.json` line 25
- **Plan reference:** ## Dependencies — @opentelemetry/api ^1.9.0 for @usetheo/rag-api
- **Evidence:**

  ```json
  "@opentelemetry/api": "^1.9.1",
  ```
  Imported by app.ts (`trace, Tracer`) and observability.ts (`SpanStatusCode, Tracer`). Industry-standard
  facade per Unbreakable Rule 9. Contrast with F-arch-1 (core got it with no usage).

- **Recommended action:** None.

### F-dom-3: `request.id` and `workspace.id` are not part of the OTel standard attribute registry (only `http.request.method`, `http.route`, `http.response.status_code` are). This is acceptable — custom attributes are allowed — but flagging for consistency: the dotted-namespace shape is good; just confirming these are intentional project-local conventions (they are, per plan Unresolved Question Q1). No change required; recorded so it is not silently assumed to be a standard semconv attribute.


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/middleware/observability.ts` line 47
- **Plan reference:** Objective bullet 2 (attribute 'request.id', 'workspace.id')
- **Domain anchor:** OpenTelemetry attribute-naming conventions (custom attributes outside the standard registry)
- **Evidence:**

  ```ts
  if (requestId !== '') span.setAttribute('request.id', requestId);
  if (principal?.workspaceId !== undefined) span.setAttribute('workspace.id', principal.workspaceId);
  ```

- **Recommended action:** None required. If aligning to emerging conventions later, OTel uses `enduser.id` for the authenticated principal; `workspace.id` / `request.id` are fine as documented project-local attributes.


### F-dom-4: VERIFIED CORRECT (positive finding). The code sets `SpanStatusCode.ERROR` only when `status >= 500`; 4xx responses (401/404/409/422/429) correctly leave the span status UNSET. This matches the OTel SERVER-span convention exactly (a 4xx is a client error, not a server-side span error). Span lifecycle is also correct: started before `next()`, ended in `finally`, so the span ends even when an inner handler throws (no span leak). No 5xx-vs-4xx misclassification.


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/middleware/observability.ts` line 49
- **Plan reference:** Objective bullet 2 + Coverage Matrix #5 (ERROR status on 5xx)
- **Domain anchor:** OTel SERVER-span status rule — 4xx is NOT an error for SERVER spans; only 5xx sets ERROR
- **Evidence:**

  ```ts
  try {
    await next();
  } finally {
    ...
    if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
    ...
  }
  ```

- **Recommended action:** None — this is correct; documented as a verified-good behavior.

### F-dom-6: VERIFIED CORRECT (positive finding). No-op safety holds on both axes: (1) the tracer defaults to `trace.getTracer('@usetheo/rag-api')` in app.ts, which is a no-op tracer when no SDK is registered — span methods are safe no-ops, zero cost in dev/test; (2) the `logger.info(...)` call is wrapped in try/catch that swallows a throwing sink, so a logging failure cannot crash the request. The span `end()` happens BEFORE the log try/catch, so a log failure also cannot leave a span unended. This satisfies the plan's three failure scenarios (handler-throws / no-op-tracer / throwing-sink).


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/middleware/observability.ts` line 65
- **Plan reference:** Failure scenarios table (logger sink throws → must not crash request) + Drawbacks (no-op tracer)
- **Domain anchor:** Observability-never-crashes-the-request invariant
- **Evidence:**

  ```ts
  try {
    deps.logger.info({ ... }, 'request');
  } catch {
    // A logging sink failure MUST NOT crash the request (observe-only).
  }
  ```
  app.ts: `const tracer = options.tracer ?? trace.getTracer('@usetheo/rag-api');`

- **Recommended action:** None — correct.

### F-dom-7: VERIFIED CORRECT (positive finding). `requestId()` is registered on `*` BEFORE `observability(...)`, both outermost before `bearerAuth` — so healthz / openapi.json / 401 / 429 all get a correlation id + a span (D2 satisfied). Hono's native requestId honors an inbound `X-Request-Id` (validated against `/[^\w\-=]/` + length<=255), echoes it on the response, and generates `crypto.randomUUID()` when absent or malformed. The integration test asserts both the echo (`caller-123`) and the present-when-absent cases. Ordering and propagation are correct.


- **Found by:** review-r4-api-observability-domain-observability
- **File:** `packages/api/src/server/app.ts` line 308
- **Plan reference:** ADR D2 (requestId + observability OUTERMOST, on `*`) + Coverage Matrix #2/#7
- **Domain anchor:** Request-id propagation (Hono native requestId): inbound x-request-id honored + echoed; generated UUID when absent/invalid
- **Evidence:**

  ```ts
  const tracer: Tracer = options.tracer ?? trace.getTracer('@usetheo/rag-api');
  app.use('*', requestId());
  app.use('*', observability({ logger: options.logger ?? createJsonLogger(), tracer }));
  ```
  hono request-id.js: `if (!reqId || reqId.length > limitLength || /[^\w\-=]/.test(reqId)) reqId = generator(c);`

- **Recommended action:** None — correct; D2 ordering honored.

### F-tests-4: duration_ms is asserted by TYPE only (typeof === 'number'), which is the correct deterministic choice (no wall-clock value assertion). Noted as a positive: avoids the time-dependent-assertion anti-pattern (testing.md §6).


- **Found by:** review-r4-api-observability-tests
- **File:** `packages/api/tests/integration/observability.integration.test.ts` line 91
- **Plan reference:** T1.1 Deep Dives — duration_ms field
- **Evidence:**

  observability.integration.test.ts:91  expect(typeof reqLog!.obj['duration_ms']).toBe('number');

- **Recommended action:** none — this is the right pattern.

### F-wire-1: @opentelemetry/api added to packages/core purely to align drizzle's optional peer; core has zero source usage. Sound (verified via lockfile single-drizzle-variant), but the peer-only intent is implicit.

- **Found by:** review-r4-api-observability-wiring
- **File:** `packages/core/package.json` line 108
- **Plan reference:** Dependencies — @opentelemetry/api facade; ADR D3 / Rule 9 (thin, standard)
- **Evidence:**

  grep '@opentelemetry/api' packages/core/src/ -> (no usage in core src)
  pnpm-lock.yaml: drizzle-orm now 0.45.2(@opentelemetry/api@1.9.1)(...) in both importers.

- **Recommended action:** OPTIONAL — add a trailing comment / ADR note documenting that core carries @opentelemetry/api only to pin drizzle's optional peer and MUST NOT import it directly, so a future reader does not mistake it for a core tracing capability. Not blocking.

### F-wire-2: check_wiring.py false-negatives pillar (b) for this slice because it scans repo-root tests/integration/ only; this monorepo's integration tests live under packages/api/tests/integration/. Wiring is actually complete (6 integration tests green).

- **Found by:** review-r4-api-observability-wiring
- **File:** `.claude/skills/implement/scripts/check_wiring.py`
- **Plan reference:** rules/cycle-implement.md § Wiring triad (pillar b)
- **Evidence:**

  check_wiring.py --symbol observability -> b_integration_test FAIL
  reason: "No tests/integration/ directory found in project"
  Actual: packages/api/tests/integration/observability.integration.test.ts (6 tests pass).

- **Recommended action:** Tooling follow-up (out of scope for this slice): make check_wiring.py monorepo-aware (glob packages/*/tests/integration). Do NOT block this slice on a script path bug.


## Handoff decision

Implementation passes all gates. Ready for merge.

## Audit trail

Spawned agents (their findings files live alongside this report):

- `.claude/agents/review-r4-api-observability-2026-06-22/review-r4-api-observability-architecture.md`
- `.claude/agents/review-r4-api-observability-2026-06-22/cross-validation.md`
- `.claude/agents/review-r4-api-observability-2026-06-22/review-r4-api-observability-domain-observability.md`
- `.claude/agents/review-r4-api-observability-2026-06-22/review-r4-api-observability-tests.md`
- `.claude/agents/review-r4-api-observability-2026-06-22/review-r4-api-observability-wiring.md`
