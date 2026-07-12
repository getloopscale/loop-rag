# Review: v7-m0-query-router

**Date:** 2026-07-12
**Reviewers (spawned agents):** 1 fresh-eyes (architecture/wiring/cross-validation/fail-closed, `a70e339ebf6642ea8`, two rounds)
**Findings:** READY_TO_MERGE (1 MEDIUM + 1 LOW) — MEDIUM closed, LOW reconciled
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v7 M0 — query-class router walking skeleton. Plan `.claude/knowledge-base/plans/v7-m0-query-router-plan.md`
(SHIPPABLE 100.0), blueprint `.claude/knowledge-base/discoveries/blueprints/v7-m0-query-router-blueprint.md`.
Commits `52b0b95` (discover) → `ed872ac` (plan) → `f21e709` (T0.1 core port + heuristic) → `5098f4e` (T1.1 API
wiring) → `81b87a4` (review fix: streaming parity).

## What shipped

A new `QueryClassifier` DIP port (`looprag/query-classifier`) + a heuristic impl labels a query
`local_fact | global_sensemaking | multi_hop`. The `/v1/answers`, `/v1/answers/stream`, and `/v1/retrievals`
handlers auto-select `strategy:'global'` for a `global_sensemaking` query **when the caller omits `strategy`**,
behind the opt-in `LOOPKNOWLEDGE_QUERY_ROUTER` flag (off by default → byte-identical). Fail-closed throughout:
explicit strategy never overridden (#100 holds); a router-selected global reuses the dispatcher's global→vector
fallback; a classifier error degrades to the default (no 500). The routed strategy discriminates the cache key
and is metered (`query_router_class`/`query_router_fallback` on `QueryEvent`, privacy-clean).

## Cross-validation — clean

All plan tasks (T0.1, T1.1, TF.1) + all 7 Coverage Matrix rows implemented (verified file:line). DIP clean
(port in core, injected at the API composition root, mirroring the `Grader` pattern; core does not import api;
the heuristic is pure). The shared `routeStrategy` intercept is a single seam consumed identically by all three
handlers (DRY).

## Findings → resolutions

| Sev | Finding | Resolution |
|---|---|---|
| MEDIUM | `/v1/answers/stream` was not router-wired → the two answer endpoints diverged (an omitted-strategy global query auto-routed on `/v1/answers` but not on the stream) | `81b87a4` — the stream route handler runs the same shared `routeStrategy` intercept (`effectiveStrategy` → the pump request), threads `routerClass`/`fallback` through `StreamAnalyticsContext` for metric parity, and `app.ts` passes `queryClassifier` into `registerAnswersStreamRoute` (only when defined → off-by-default preserved). New `test_stream_endpoint_has_router_parity` proves the pump receives `strategy:'global'`. **Re-verified CLOSED.** |
| LOW | plan named the boundary test `tests/integration/query-router.integration.test.ts`; shipped as `src/server/handlers/query-router.test.ts` | The shipped location is better (routing is an HTTP-boundary concern, deterministic stubs, no PG); the plan's Baseline Context was reconciled with a note. |

## Load-bearing invariants (verified against code, both rounds)

- **Explicit strategy never overridden** — omission read from the RAW body before the schema default; an explicit `strategy:'vector'` is `!== undefined` → router no-op (no #100 regression). Independently re-checked against the real Zod schema.
- **Cache-key correctness** — every `strategy:` site in both non-streaming handlers uses `effectiveStrategy` (no stray `req.strategy`); a missed site would serve a global answer from a vector key. Exhaustively grepped.
- **Classifier error fails soft** — `routeStrategy` try/catch → default strategy + `fallback:true`, never a 500.
- **Off-by-default byte-identical** — `selectQueryClassifier` returns undefined when off; the composition root spreads `queryClassifier` only when defined; the intercept no-ops on undefined.
- **Privacy** — only the fixed class label + a boolean enter `QueryEvent`; the raw query goes to `classify()` but never into analytics (re-grepped).

## Wiring triad

(a) caller: the classifier is invoked from all three production handler paths via the composition root.
(b) boundary test: `query-router.test.ts` (5 tests) exercises the real intercept + dep wiring with a capturing
retriever/pipeline. (c) runtime metric: `query_router_class`/`query_router_fallback` emitted + observed in the tests.

## Evidence (100% functional)

- Core: `heuristic-query-classifier.test.ts` 5/5 (per-class + empty/whitespace negative + order-precedence).
- API: `query-router.test.ts` 5/5 (omitted-global auto-selects; off byte-identical; explicit not overridden; classifier error fail-soft; stream parity).
- Full suites: core 838/838 (0 type errors); api 1347 passed + 3 todo; typecheck 0 both packages; lint 0 errors.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER, no HIGH, no open MEDIUM. Delivered on `develop`. The develop→main release is
the Rule-4 human-gated step (batched with later v7 milestones or cut per the owner's cadence). Next: **M1 —
router accuracy harness + auto-selected baseline** (per the milestone-by-milestone cadence).

## Spawned agents (audit trail)

- `a70e339ebf6642ea8` — M0 architecture/wiring/cross-validation/fail-closed review + streaming-parity re-verification (READY_TO_MERGE).
