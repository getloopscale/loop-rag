---
slug: v7-m5-fallback-observability
milestone_id: M5
created_at: 2026-07-12
goal: Make the auto-selecting router auditable — surface the retriever graph/global→vector fallback with a reason on the metered query_router_fallback, expose a per-response router-decision trace (class + strategy + fell_back + reason), and add three dashboard counters (per-class routing volume, fallback rate, auto-selected-global success rate) to the existing /v1/analytics aggregate — proven by integration tests asserting the fallback metric + decision trace fire on a forced fallback and the counters aggregate.
---

# Plan — ROADMAP-v7 M5: fallback observability + router-decision trace

## Goal

Make the M0/M2 router's behavior auditable in production: (a) the dispatcher's silent `graph`/`global` →
`vector` fallback becomes VISIBLE — an injected `onRetrieverFallback(from, reason)` observer surfaces
`query_router_fallback` with a reason on the analytics `QueryEvent` + a structured log; (b) every answer/
retrieval response carries a privacy-clean `router` decision trace (chosen class, chosen strategy, whether it
fell back + why); (c) the existing `/v1/analytics` `aggregate()` gains three dashboard counters — per-class
routing volume, fallback rate, auto-selected-global success rate — **proven by integration tests asserting the
fallback metric + the decision trace fire on a forced graph/global→vector fallback, and the counters
aggregate**, with fail-closed behavior unchanged and `LOOPKNOWLEDGE_ANALYTICS=off` byte-identical.

## Context

Implements ROADMAP-v7 M5 (`ROADMAP-v7.md` § M5). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m5-fallback-observability-blueprint.md`. Two distinct
fallbacks exist: the CLASSIFIER-error fallback (M0 — already visible via `query_router_fallback`) and the
RETRIEVER `graph`/`global` → `vector` fallback (`graphWithVectorFallback`, `retriever-selection.ts:36-49`) —
SILENT today. M5 makes the retriever fallback visible (with a reason), surfaces the full router-decision trace
on the response (not just internal analytics), and adds the three dashboard counters to the existing
`aggregate()`. This is the trust/observability half of "in production" and a pre-condition for M7's posture-
relax gate. Reuses the `AnalyticsSink`/`QueryEvent` rail, the `/v1/analytics` endpoint, and the `RouterDecision`
shape (Rule 9 — no new metrics pipeline). No fallback behavior change (Rule 9 — the fail-closed policy stays).

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/api/src/server/providers/retriever-selection.ts` | 108 | 2026-07 | The dispatcher: `graphWithVectorFallback` wraps graph+global to fail-closed to vector SILENTLY. M5 adds an optional `onRetrieverFallback(from, reason)` hook (default no-op) invoked on the fallback path. |
| `packages/api/src/server/providers/query-router.ts` | ~45 | 2026-07 | `RouterDecision { strategy?, routerClass?, fallback? }`. M5 extends the trace with `retrieverFallback?: { from, reason }` (set by the handler after retrieval) — the decision surfaced on the response. |
| `packages/api/src/server/store/analytics-sink.ts` | ~existing | 2026-07 | The `QueryEvent` type. M5 adds `query_router_fallback_reason?` (nullable) — the reason the fallback fired (`classifier_error`/`retriever_empty`/`retriever_error`). |
| `packages/api/src/server/store/analytics-sink-pg.ts` | ~existing | 2026-07 | The PG sink + `aggregate()`. M5 adds the reason column mapping + three counters to `aggregate()` (reuses the `count(*) filter (where …)` pattern at `:79-87`). |
| `packages/api/src/server/handlers/retrievals.ts` | ~existing | 2026-07 | `/v1/retrievals`. M5 wires the retriever-fallback recorder + adds the `router` trace to the response + the `query_router_fallback_reason` to the event. |
| `packages/api/src/server/handlers/answers.ts` (+ stream) | ~existing | 2026-07 | `/v1/answers` (+ stream). Same wiring as retrievals. |
| `packages/api/tests/integration/router-observability.test.ts` | 0 (NEW) | — | Proves the retriever fallback metric + reason + response trace fire on a forced graph/global→vector fallback; the counters aggregate; off → byte-identical. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M5 entry (Rule 6). |

### Current callers / dependents

- `graphWithVectorFallback(graph, vector)` (`retriever-selection.ts:36`) — called at `:89` (graph) + `:93` (global); M5 threads the optional `onRetrieverFallback` through both, tagging `from: 'graph' | 'global'`.
- `createDispatchingRetriever` (`retriever-selection.ts:~54`) — accepts an optional `onRetrieverFallback` in its deps, passes it to both wrappers.
- `routeStrategy` → `RouterDecision` (`query-router.ts:19-41`) — consumed by both handlers (`retrievals.ts:175`, `answers.ts:197`); `effectiveStrategy = routerDecision.strategy ?? req.strategy`.
- The handlers emit `query_router_class` + `query_router_fallback` on the `QueryEvent` (`retrievals.ts:286-287`, `answers.ts:393-394`) — M5 adds `query_router_fallback_reason`.
- `aggregate()` + `AnalyticsSummary` (`analytics-sink-pg.ts:75-96`) — the count-filter aggregation M5 extends; exposed by `/v1/analytics` (`handlers/analytics.ts:70-82`).

### Domain glossary

- **Retriever fallback** — `graphWithVectorFallback` returning `vector.retrieve` when the graph/global retrieval is empty (`retriever_empty`) or throws `RetrieverError` (`retriever_error`); silent today.
- **Classifier-error fallback** — the M0 fallback: the classifier errored → the request proceeds on the default strategy (`classifier_error`); already visible.
- **Router-decision trace** — a privacy-clean `router` block on the response: `{ class, strategy, fell_back, reason }` — no raw query text.
- **`onRetrieverFallback(from, reason)`** — an injected observer callback (`from: 'graph'|'global'`, `reason: 'retriever_empty'|'retriever_error'`) invoked exactly on the fallback path; default no-op (DIP, request-scoped).
- **The three counters** — per-class routing volume (count by `query_router_class`), fallback rate (`query_router_fallback` true / total), auto-selected-global success rate (auto-selected global answers that did NOT fall back / auto-selected global).

### Architecture boundaries affected

`retriever-selection.ts` gains an optional observer param (DIP — the domain `Retriever` port is unchanged; the
observer is injected at the composition root). `RouterDecision` gains an optional field. The `QueryEvent` gains
a nullable reason field. `aggregate()` gains three counters. The handlers wire the recorder + response trace.
No new port, no schema migration beyond the nullable event column + the additive aggregate. Per
`architecture.md § DIP`: the observer is injected, not a global.

## Prior Art & Related Work

- Blueprint (above) + the in-repo precedents: `query_router_fallback`/`query_router_class` (M0), `web_fallback_used`
  (CRAG), the `onUsage` observer on the extractor/classifier, the `aggregate()` count-filter pattern. The
  `r2r` reference (`.claude/knowledge-base/references/`) is the retrieval-observability peer per the ROADMAP.

## ADRs

- **ADR-M5-1 — observe the retriever fallback via an injected `onRetrieverFallback(from, reason)` observer, not a return-type flag.** *Rejected:* changing `Retriever.retrieve`'s return type (breaks the port for every retriever — ISP/Rule 9); a global mutable counter (breaks request-scoping + testability — `architecture.md § DIP`).
- **ADR-M5-2 — reuse `query_router_fallback` + add a `query_router_fallback_reason`; reuse the `aggregate()` + `/v1/analytics` rail (no new sink/endpoint).** *Rejected:* a new metrics pipeline OR a new fallback boolean per source (Rule 9 — the field exists; a reason string is the minimal extension).
- **ADR-M5-3 — zero change to WHEN any fallback fires (observability only).** *Rejected:* altering the fallback trigger (out-of-scope; that is M6/M7's data-driven call).
- **ADR-M5-4 — privacy-clean trace (class + strategy + fell_back + reason; never the raw query).** *Rejected:* logging the query text (privacy regression vs the M0 `query_router_class` precedent).
- **ADR-M5-5 — surface the decision trace on the response as an opt-in `router` block behind the existing router flag, defaulting present-when-router-ran.** *Rejected:* a new response envelope version (breaks API compat); always-on even when the router is off (byte-identity regression).

## Dependency Graph

```
Phase 1 (retriever-fallback observability: hook + reason on the event/log) ─→ Phase 2 (router-decision trace on the response) ─→ Phase 3 (three dashboard counters in aggregate()) ─→ Final (integration proof + CHANGELOG)
```

## Phase 1 — retriever-fallback observability

### Task T1.1 — `onRetrieverFallback` hook + `query_router_fallback_reason`

#### Why this step
Action: add an optional `onRetrieverFallback?: (from: 'graph'|'global', reason: 'retriever_empty'|'retriever_error') => void`
to `graphWithVectorFallback` (invoked exactly on the fallback path — after an empty result with `retriever_empty`
OR a caught `RetrieverError` with `retriever_error`, before `vector.retrieve`), thread it through
`createDispatchingRetriever` to both wrappers, add a nullable `query_router_fallback_reason` to `QueryEvent` +
the PG sink, and in the handlers record the reason + set `query_router_fallback: true` + emit a structured log
line when the retriever falls back. Reasoning: the DoD's "every global→vector fallback emits a structured log/
metric with a reason" (ADR-M5-1/2); the retriever fallback is the SILENT one M0 never covered.

#### Files to edit
- `packages/api/src/server/providers/retriever-selection.ts`
- `packages/api/src/server/store/analytics-sink.ts`
- `packages/api/src/server/store/analytics-sink-pg.ts`
- `packages/api/src/server/handlers/retrievals.ts`, `packages/api/src/server/handlers/answers.ts`
- `packages/api/tests/unit/retriever-selection-fallback.test.ts` (NEW)

#### TDD
- RED: `test_onRetrieverFallback_fires_graph_empty` — a graph stub returning `[]` → `onRetrieverFallback('graph','retriever_empty')` called once; vector result returned.
- RED: `test_onRetrieverFallback_fires_graph_error` — a graph stub throwing `RetrieverError` → `onRetrieverFallback('graph','retriever_error')` called once.
- RED: `test_onRetrieverFallback_not_called_on_success` — a graph stub returning `[hit]` → NOT called.
- RED: `test_onRetrieverFallback_fires_global` — the global wrapper reports `from:'global'`.
- RED: `test_non_RetrieverError_propagates_without_observer` — a generic `Error` rethrows, observer NOT called.
- GREEN: implement the optional hook + thread it + add the event field + wire the handlers.
- REFACTOR: extract the request-scoped recorder if the 3 handlers duplicate it (DRY).

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — the recorder is request-scoped, not shared across requests)

#### Acceptance criteria
- `graphWithVectorFallback(graph, vector, onRetrieverFallback?)` invokes the observer EXACTLY once with `(from, 'retriever_empty')` on the empty path and `(from, 'retriever_error')` on the `RetrieverError` path, and NOT on the success path (spy count asserted).
- A generic (non-`RetrieverError`) error still propagates AND does not call the observer (the `#100` contract holds).
- The graph wrapper reports `from:'graph'`, the global wrapper `from:'global'` (asserted).
- When the observer is omitted, behavior is byte-identical (the existing dispatcher tests pass unchanged).
- The `QueryEvent` carries `query_router_fallback_reason` (nullable); the PG sink persists it (nullable column, additive).

#### DoD
- Unit tests green; typecheck 0; the retriever fallback is metered with a reason; no behavior change when unobserved.

## Phase 2 — router-decision trace on the response

### Task T2.1 — surface the `router` decision block on `/v1/answers` + `/v1/retrievals`

#### Why this step
Action: extend `RouterDecision` with `retrieverFallback?: { from, reason }` (set by the handler after retrieval),
and add a privacy-clean `router` block — `{ class, strategy, fell_back, reason }` — to the answer/retrieval
RESPONSE when the router ran (behind the existing `LOOPKNOWLEDGE_QUERY_ROUTER` flag; absent when off → byte-identical).
Reasoning: the DoD's "every answer carries a router-decision trace surfaced where callers/ops can read it"
(ADR-M5-4/5) — today the class/strategy live only on the internal analytics event; ops + callers need it on the
response.

#### Files to edit
- `packages/api/src/server/providers/query-router.ts`
- `packages/api/src/server/handlers/retrievals.ts`, `packages/api/src/server/handlers/answers.ts` (+ stream)
- the response schema(s) for answers/retrievals (add the optional `router` block)

#### TDD
- RED (integration): `test_answer_response_carries_router_trace` — an auto-selected `global_sensemaking` answer (router on, strategy omitted) returns a `router: { class:'global_sensemaking', strategy:'global', fell_back:false }` block.
- RED (integration): `test_response_router_trace_shows_retriever_fallback` — a forced graph/global→vector fallback → `router.fell_back === true` with `reason` set.
- RED (integration): `test_router_off_no_trace_byte_identical` — router off → no `router` block; response byte-identical to today.
- RED: `test_router_trace_has_no_raw_query` — the `router` block never contains the raw query text.
- GREEN: add the response field + populate from `RouterDecision` + the retriever-fallback recorder.
- REFACTOR: share the trace-builder across handlers (DRY).

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- An auto-selected global answer returns `router.class`, `router.strategy`, `router.fell_back` (all present); a forced retriever fallback sets `router.fell_back === true` + `router.reason`.
- Router off → the response has NO `router` block AND is byte-identical to the pre-M5 response (asserted).
- The `router` block NEVER contains the raw query (asserted).
- The streaming answer endpoint carries the trace with parity to the non-stream endpoint.

#### DoD
- Integration tests green; typecheck 0; the decision trace is on the response, privacy-clean, off is byte-identical.

## Phase 3 — dashboard counters

### Task T3.1 — three counters in `aggregate()` + `/v1/analytics`

#### Why this step
Action: extend the PG sink `aggregate()` (`analytics-sink-pg.ts:75-96`) + `AnalyticsSummary` with three
counters — per-class routing volume (`count(*) filter (where query_router_class = …)` per class), fallback rate
(`count(*) filter (where query_router_fallback)` / total), auto-selected-global success rate (auto-selected
global that did NOT fall back / auto-selected global) — surfaced on `/v1/analytics`. Reasoning: the DoD's
"dashboard-ready counter set" (ADR-M5-2) — reuses the existing count-filter aggregation (Rule 9).

#### Files to edit
- `packages/api/src/server/store/analytics-sink.ts` (the `AnalyticsSummary` type)
- `packages/api/src/server/store/analytics-sink-pg.ts` (the `aggregate()` SQL)
- `packages/api/src/server/store/analytics-sink-memory.ts` (if a memory sink mirrors aggregate — keep parity)

#### TDD
- RED (integration): `test_aggregate_reports_per_class_volume` — seed events with mixed classes → `aggregate()` returns per-class counts.
- RED (integration): `test_aggregate_reports_fallback_rate` — seed events with some `query_router_fallback=true` → the fallback rate is `fallbacks/total`.
- RED (integration): `test_aggregate_reports_auto_global_success_rate` — seed auto-selected global events (some fell back) → the success rate is `non-fallback / total auto-global`.
- GREEN: add the three counters to the SQL + the summary type.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- `aggregate()` returns `router_class_volume` (per-class counts), `router_fallback_rate` (0..1), `auto_global_success_rate` (0..1), computed via `count(*) filter (where …)` over the window.
- `/v1/analytics` surfaces the three counters; the `rag:read` scope guard is unchanged.
- Zero events → the counters are `0` / empty, not a divide-by-zero (safe ratio).

#### DoD
- Integration tests green; typecheck 0; the three counters aggregate + surface on `/v1/analytics`.

## Final Phase — Integration Validation

### Task TF.1 — full-chain validation + CHANGELOG

#### Why this step
Action: run the api contract + integration suites, confirm the retriever fallback + reason + response trace +
counters fire end-to-end on a forced fallback, add the CHANGELOG entry, confirm typecheck/lint green.
Reasoning: M5's deliverable is a SHIPPED, wired, observable router — the wiring-triad pillar (c) (the metric
fires) is the whole point.

#### Files to edit
- `CHANGELOG.md`

#### TDD
- RED: no CHANGELOG M5 entry; the observability integration test is the RED→GREEN of Phases 1–3.
- GREEN: run the suites green; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- `pnpm --filter looprag-api typecheck` exits `0`; the api contract + integration suites report `0` failures; lint clean.
- `CHANGELOG.md [Unreleased] § Added` contains a line matching `ROADMAP-v7 M5` describing the retriever-fallback metric + reason, the response decision trace, and the three counters + the `LOOPKNOWLEDGE_ANALYTICS`/`LOOPKNOWLEDGE_QUERY_ROUTER`-off byte-identity.

#### DoD
- Typecheck + lint + suites green; the router is observable end-to-end; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M5 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Every global→vector fallback emits a structured log/metric with a reason | T1.1 | `onRetrieverFallback(from, reason)` → `query_router_fallback` + `query_router_fallback_reason` + log |
| 2 | Every answer carries a router-decision trace (class, strategy, fell_back) surfaced where callers/ops read it | T2.1 | the `router` block on the answer/retrieval response |
| 3 | Dashboard counter set: per-class routing volume, fallback rate, auto-selected-global success rate | T3.1 | three counters added to `aggregate()` + `/v1/analytics` |
| 4 | Fail-closed still holds + is VISIBLE; wiring triad (integration test asserts fallback metric + trace fire) | T1.1, T2.1, TF.1 | behavior unchanged (ADR-M5-3); integration test asserts the metric + trace + counters fire on a forced fallback |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Threading `onRetrieverFallback` through the dispatcher adds a param to a hot path | LOW | Optional last param, default no-op → zero cost + byte-identical when unused; matches the existing `onUsage` pattern | T1.1 |
| 2 | The new `router` response block breaks API compatibility | MEDIUM | Additive + optional + present only when the router ran (behind the flag); off → byte-identical (asserted) | T2.1 |
| 3 | The reason string / decision trace leaks query content | MEDIUM | Privacy-clean by construction (class + strategy + reason enum only, never the raw query — asserted, ADR-M5-4) | T1.1, T2.1 |
| 4 | Counter cardinality blowup (per-class volume) | LOW | The class label set is bounded to the 3 known classes; the counters are `count(*) filter` over a fixed label set | T3.1 |
| 5 | The nullable event column / additive aggregate breaks the fail-soft sink | MEDIUM | Nullable + additive (mirrors `web_fallback_used`); the sink is fail-soft (a metering error never 500s a query) | T1.1, T3.1 |

## Unresolved Questions

- Whether the `router` response block should be gated behind a `?debug=1` query param instead of always-present-when-router-ran — deferred; present-when-router-ran is simplest + the flag already gates the router. Not a blocker.
- (none else — every decision is resolved at plan time.)

## Failure scenarios

External I/O = Postgres (the analytics sink + the retrievers). Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| The graph/global retrieval is empty | a stub retriever returning `[]` | `onRetrieverFallback(from,'retriever_empty')` fires; `query_router_fallback=true`, reason recorded; `router.fell_back=true` on the response; vector result returned |
| The graph/global retrieval throws `RetrieverError` | a stub throwing `RetrieverError` | `onRetrieverFallback(from,'retriever_error')` fires; recorded + traced; fallback to vector |
| The graph/global retrieval throws a generic error | a stub throwing `new Error('x')` | the error PROPAGATES (`#100` contract); observer NOT called; no false fallback signal/trace |
| The analytics sink is down / `LOOPKNOWLEDGE_ANALYTICS=off` | `resolveAnalyticsSink` → no-op | no event emitted; the query still succeeds (fail-soft); response body byte-identical |
| Zero events in the window | `aggregate()` over an empty window | the counters are `0` / empty (safe ratio, no divide-by-zero) |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter looprag-api typecheck` exit 0; the api contract + integration suites green; lint clean.
- The retriever graph/global→vector fallback is observable end-to-end (metered `query_router_fallback` + reason + structured log), the per-response `router` decision trace is present + privacy-clean, and the three dashboard counters aggregate on `/v1/analytics`.
- Fail-closed behavior unchanged (ADR-M5-3); `LOOPKNOWLEDGE_ANALYTICS`/`LOOPKNOWLEDGE_QUERY_ROUTER` off → byte-identical.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated.
