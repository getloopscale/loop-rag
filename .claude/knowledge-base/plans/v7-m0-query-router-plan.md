---
slug: v7-m0-query-router
milestone_id: M0
created_at: 2026-07-12
goal: Add a heuristic QueryClassifier port that auto-selects strategy:'global' for global-sensemaking queries behind THEORAG_QUERY_ROUTER, always fail-closing to vector, with the answer/retrieval path byte-identical when off.
---

# Plan — ROADMAP-v7 M0: query-class router walking skeleton (heuristic, fail-closed)

## Goal

Introduce a `QueryClassifier` port + a heuristic implementation that labels a query
`local_fact | global_sensemaking | multi_hop`, wired into the answer + retrieval handlers to auto-select
`strategy:'global'` when the caller omits a strategy — behind the opt-in `THEORAG_QUERY_ROUTER` flag,
always fail-closing to vector — **measured by an integration test proving a global-shaped query with
strategy omitted auto-selects `strategy:'global'` end-to-end AND a unit suite proving the classifier's
per-class labels + the off-by-default no-op**.

## Context

Implements ROADMAP-v7 M0 (`ROADMAP-v7.md` § M0). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m0-query-router-blueprint.md`: the strategy plumbing
already exists (M23 / #100 — strategy is selectable end-to-end and the dispatcher fail-closes global/graph
→ vector), so M0 adds only (a) a new `QueryClassifier` port + heuristic impl (following the shipped
`Grader` port pattern) and (b) an intercept that auto-sets `strategy` when omitted, never overriding an
explicit one. First runtime query classification in the codebase; the LLM classifier upgrade is M2.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/domain/query-classifier/types.ts` | 0 (NEW) | — | The `QueryClassifier` port (`classify(query): QueryClass | Promise<QueryClass>`) + `QueryClass` type + a domain error, mirroring `graders/types.ts`. |
| `packages/core/src/domain/query-classifier/heuristic-query-classifier.ts` | 0 (NEW) | — | The heuristic impl: keyword/shape signals label a query local_fact / global_sensemaking / multi_hop. |
| `packages/core/src/domain/query-classifier/index.ts` | 0 (NEW) | — | Re-exports the port + factory (barrel, mirrors `graders/index.ts`). |
| `packages/core/src/domain/query-classifier/heuristic-query-classifier.test.ts` | 0 (NEW) | — | Unit tests: per-class labels + boundary/negative cases. |
| `packages/api/src/server/providers/query-classifier-selection.ts` | 0 (NEW) | — | The selector (explicit > heuristic-default > undefined), mirroring `grader-selection.ts`. |
| `packages/api/src/server/handlers/answers.ts` | ~384 | 2026-07-11 | The `/v1/answers` handler — add the intercept: if `THEORAG_QUERY_ROUTER` on AND strategy omitted, classify + set `req.strategy` + emit the router metric. |
| `packages/api/src/server/handlers/retrievals.ts` | ~279 | 2026-07-11 | The `/v1/retrievals` handler — same intercept before dispatch. |
| `packages/api/src/server/app.ts` | ~625 | recent | Composition root: read the flag (`isEnvFlagTrue`), select the classifier, thread it into the answer/retrieval handler deps. |
| `packages/api/src/server/store/analytics-sink.ts` | ~94 | recent | Add `query_router_class` / `query_router_fallback` optional fields to `QueryEvent`. |
| `packages/api/src/server/handlers/query-router.test.ts` | 0 (NEW) | — | The boundary test: omitted-strategy global-shaped query auto-selects global; off-by-default is a no-op; classifier error degrades to default; streaming parity. **Note:** shipped as a co-located handler-boundary test (deterministic stubs, no PG) rather than the originally-planned `tests/integration/…` path — routing is an HTTP-boundary concern, not a DB concern, so the real intercept + wiring is exercised without real Postgres. |

### Current callers / dependents

- `createDispatchingRetriever` (`packages/api/src/server/providers/retriever-selection.ts:70-108`) dispatches `byStrategy[params.strategy ?? 'vector']` and already fail-closes global/graph → vector (`:36-51`, `:92-93`). M0 feeds it a chosen strategy; it is NOT modified.
- `answers.ts` intercept point: after validation (`:179`), before `pipeline.answer` (`:323-327`). `retrievals.ts`: strategy at `:157`, before `retriever.retrieve` (`:227`).
- The `Grader` port (`packages/core/src/domain/graders/types.ts:17-37`) + `grader-selection.ts:25-29` + its `CreateAppOptions` slot (`app.ts:181-185`, `:367-369`, `:394`) is the exact DIP template the new classifier copies.
- `isEnvFlagTrue` (`packages/api/src/graph-token-cap.ts:14-16`) is the flag reader; `recordAnalyticsSafe` (`analytics-sink.ts:84-94`) the metric emitter.

### Domain glossary

- **QueryClass** — `local_fact | global_sensemaking | multi_hop` (mirrors `EvalStratum`, `eval/types.ts:17`) — the runtime label the classifier assigns.
- **Router intercept** — the handler step that auto-sets `strategy` from the class ONLY when the caller omitted it; explicit strategy always wins.
- **Fail-closed** — a global pick returning no `community_id` report falls back to vector (already built in the dispatcher); a classifier error degrades to the default strategy.
- **Dispatching retriever** — `createDispatchingRetriever`, the strategy→retriever map M0 feeds.

### Architecture boundaries affected

A new domain port (`QueryClassifier`) + heuristic impl in `packages/core` (pure, no I/O), and API wiring
(selector + intercept + flag + metric field) in `packages/api`. No new retriever, no dispatcher change, no
schema change. DIP preserved (the classifier is injected at the composition root behind an interface). The
router is a default-filler on the interface path, not a change to the retrieval strategies themselves.

## Prior Art & Related Work

- Blueprint (above) + the shipped `Grader` port (the DIP template) + M23/#100 strategy selection (`strategy.ts`,
  the answer/retrieval strategy plumbing) + the v6 `isEnvFlagTrue` flag pattern + the `EvalStratum` strata
  (the class labels). SOTA: `langgraph` (query-class routing / conditional-edge classifier shape) + `lightrag`
  (local/global dual-level routing signals) — consulted for the heuristic's signal design, NOT to become an orchestrator.

## ADRs

- **ADR-M0-1 — new `QueryClassifier` port + heuristic impl (LSP-clean), following the `Grader` pattern.**
  *Rejected:* an LLM classifier now (that is M2 — walking-skeleton is heuristic first, YAGNI); classification
  hard-coded in the handler (untestable, violates DIP). Cites `rules/architecture.md` (DIP) + the Grader precedent.
- **ADR-M0-2 — the intercept auto-sets strategy ONLY when the caller omitted it; explicit strategy always wins.**
  *Rejected:* overriding an explicit caller strategy (breaks the #100 contract, surprising). The router fills a
  default, it does not override.
- **ADR-M0-3 — reuse the existing global→vector fail-closed wrapper (no new fallback code).** *Rejected:* a
  second fallback layer in the router (redundant — the dispatcher already fails a global pick closed to vector,
  `retriever-selection.ts:92-93`; Rule 9).
- **ADR-M0-4 — opt-in `THEORAG_QUERY_ROUTER` via `isEnvFlagTrue`, off by default → answer/retrieval
  byte-identical when off.** *Rejected:* on-by-default (silently changes behavior for all callers — Rule 3/safety).

## Dependency Graph

```
Phase 0 (QueryClassifier port + heuristic impl + unit tests) ─→ Phase 1 (API selector + intercept + flag + metric + integration test) ─→ Final (validation)
```

## Phase 0 — the QueryClassifier port + heuristic impl

### Task T0.1 — `QueryClassifier` port + heuristic classifier + unit tests

#### Why this step
Action: create the `QueryClassifier` domain port (`classify(query): QueryClass | Promise<QueryClass>`) + a
heuristic implementation that labels a query by keyword/shape signals (aggregative/thematic phrasing →
global_sensemaking; entity-linking/"how does X relate to Y" → multi_hop; else local_fact), plus a barrel
export and unit tests. Reasoning: this is the pure, testable core the API layer injects (DIP, mirroring the
shipped `Grader` port); a heuristic first keeps M0 a walking skeleton (the LLM upgrade is M2, YAGNI).

#### Files to edit
- `packages/core/src/domain/query-classifier/types.ts` (NEW)
- `packages/core/src/domain/query-classifier/heuristic-query-classifier.ts` (NEW)
- `packages/core/src/domain/query-classifier/index.ts` (NEW)
- `packages/core/src/domain/query-classifier/heuristic-query-classifier.test.ts` (NEW)

#### TDD
- RED: `test_classifies_aggregative_query_as_global_sensemaking` — a query like "what are the overarching themes across the documents" classifies as `global_sensemaking`.
- RED: `test_classifies_factual_query_as_local_fact` — "when was ENIAC built" classifies as `local_fact`.
- RED: `test_classifies_relational_query_as_multi_hop` — "how did von Neumann influence UNIVAC through EDVAC" classifies as `multi_hop`.
- RED: `test_empty_or_whitespace_query_defaults_to_local_fact` (negative case — no crash, a safe default).
- GREEN: implement the port + heuristic.
- REFACTOR: extract the signal lists to named constants.

#### Concurrency tests
(none — the classifier is a pure per-call function with no shared mutable state)

#### Acceptance criteria
- `test_classifies_aggregative_query_as_global_sensemaking` asserts `classify(q)` returns `'global_sensemaking'` for ≥2 aggregative phrasings.
- `test_classifies_factual_query_as_local_fact` asserts `'local_fact'` for ≥2 factual phrasings.
- `test_classifies_relational_query_as_multi_hop` asserts `'multi_hop'` for ≥2 relational phrasings.
- `test_empty_or_whitespace_query_defaults_to_local_fact` asserts `classify('')` and `classify('   ')` return `'local_fact'` (a safe default, never throws).
- The `QueryClass` type is exactly `'local_fact' | 'global_sensemaking' | 'multi_hop'` (aligned with `EvalStratum`).

#### DoD
- `pnpm --filter @usetheo/rag test` green (the classifier unit suite); typecheck exit 0.

## Phase 1 — API wiring: selector + intercept + flag + metric

### Task T1.1 — selector + answer/retrieval intercept + flag + metric + integration test

#### Why this step
Action: add the API selector (`selectQueryClassifier`, explicit > heuristic-default > undefined, mirroring
`grader-selection.ts`), read `THEORAG_QUERY_ROUTER` via `isEnvFlagTrue` at the composition root, thread the
classifier into the answer + retrieval handler deps, and add the intercept: when the flag is on AND the
caller omitted `strategy`, classify the query, set `strategy` (global for `global_sensemaking`, else the
default), and emit `query_router_class` / `query_router_fallback` via `recordAnalyticsSafe`. Reasoning: this
is the wiring triad — the caller (composition root), the boundary (the handler intercept over the real
answer/retrieval path), and the runtime metric — that makes the router a real, observable production path,
not an orphan module.

#### Files to edit
- `packages/api/src/server/providers/query-classifier-selection.ts` (NEW)
- `packages/api/src/server/handlers/answers.ts`
- `packages/api/src/server/handlers/retrievals.ts`
- `packages/api/src/server/app.ts`
- `packages/api/src/server/store/analytics-sink.ts`
- `packages/api/tests/integration/query-router.integration.test.ts` (NEW)

#### TDD
- RED (integration, real path): `test_omitted_strategy_global_query_auto_selects_global` — with `THEORAG_QUERY_ROUTER=1`, a `POST /v1/answers` with a global-shaped question and NO `strategy` field routes through `strategy:'global'` (asserted via the recorded `query_router_class === 'global_sensemaking'` and a global answer path).
- RED: `test_router_off_is_byte_identical` — with the flag unset, an omitted-strategy request behaves exactly as today (defaults to `'vector'`, no router metric emitted).
- RED: `test_explicit_strategy_is_not_overridden` — with the flag on, an explicit `strategy:'hybrid'` is honored (the router does not override).
- GREEN: implement the selector + intercept + flag + metric.
- REFACTOR: share the intercept logic between answers + retrievals (one helper, DRY).

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — the intercept is per-request; the classifier holds no shared mutable state)

#### Acceptance criteria
- `test_omitted_strategy_global_query_auto_selects_global` asserts the recorded `QueryEvent.query_router_class === 'global_sensemaking'` AND the answer is produced via the global path (non-empty, or a `community_id`-tagged retrieval when asserted at the retrieval layer).
- `test_router_off_is_byte_identical` asserts that with the flag unset, the effective strategy is `'vector'` and NO `query_router_class` is recorded.
- `test_explicit_strategy_is_not_overridden` asserts an explicit `strategy:'hybrid'` request keeps `hybrid` (the intercept only fills an omitted strategy).
- `selectQueryClassifier` returns the explicit injected classifier when given, else the heuristic when the flag is on, else `undefined` (mirrors `grader-selection.ts`).
- A classifier error inside the intercept is caught → the request proceeds with the default strategy (asserted by a throwing stub classifier).

#### DoD
- `pnpm --filter @usetheo/rag-api test` green (incl. the integration test); typecheck + lint exit 0; the router metric is observed non-zero in the integration run (wiring triad pillar c).

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG

#### Why this step
Action: run the core + api suites, confirm the wiring triad (caller + integration test + metric), and add
the CHANGELOG entry. Reasoning: M0 is the walking skeleton that validates the router pattern before the
other 8 milestones invest in it — it is not done until the auto-selection is proven wired + observable end-to-end.

#### Files to edit
- `CHANGELOG.md`

#### TDD
- RED: no CHANGELOG entry for M0.
- GREEN: add the `[Unreleased] § Added` M0 entry.
- REFACTOR: none.

#### Concurrency tests
(none)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test` AND `pnpm --filter @usetheo/rag-api test` green.
- `pnpm --filter @usetheo/rag typecheck` AND `pnpm --filter @usetheo/rag-api typecheck` exit 0; lint clean.
- The `query_router_class` metric is observed non-zero in the integration run (wiring triad pillar c).
- `CHANGELOG.md [Unreleased] § Added` has an M0 entry.

#### DoD
- Full suites green; typecheck/lint clean; router auto-selection proven wired + observable; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M0 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | A `QueryClassifier` port + heuristic impl (LSP-clean), existing strategies untouched | T0.1 | new port + heuristic, Grader pattern; no dispatcher change |
| 2 | Behind `THEORAG_QUERY_ROUTER`, off by default → answer/retrieval byte-identical when off | T1.1 | `isEnvFlagTrue` at composition root; `test_router_off_is_byte_identical` |
| 3 | On: `global_sensemaking` selects `strategy:'global'`, else the current default | T1.1 | the intercept; `test_omitted_strategy_global_query_auto_selects_global` |
| 4 | Fail-closed: global pick with no report → vector; classifier error → default, no crash | T1.1 | inherited dispatcher fallback + intercept try/catch; throwing-stub AC |
| 5 | Metered: `query_router_class` + `query_router_fallback` | T1.1 | new `QueryEvent` fields via `recordAnalyticsSafe` |
| 6 | Wiring triad: caller + integration test + runtime metric | T1.1, TF.1 | composition-root inject + integration test + metric observed |
| 7 | Explicit strategy is not overridden (the #100 contract holds) | T1.1 | `test_explicit_strategy_is_not_overridden` |

**Coverage: 7/7 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | A heuristic classifier is too crude → mislabels queries | MEDIUM | M0 only needs the WIRED skeleton; M1 measures accuracy, M2 upgrades the classifier; the fail-closed invariant bounds a wrong global pick (degrades to vector) | T0.1, T1.1 |
| 2 | The intercept regresses the existing answer/retrieval path when the flag is OFF | HIGH | Off-by-default via `isEnvFlagTrue`; `test_router_off_is_byte_identical` asserts identical behavior; the intercept is a no-op when the classifier is undefined | T1.1 |
| 3 | Overriding an explicit caller strategy breaks #100 | HIGH | The intercept fills ONLY an omitted strategy; `test_explicit_strategy_is_not_overridden` guards it | T1.1 |
| 4 | The router metric leaks raw query text | LOW | Record the CLASS (`local_fact`/…) + a fallback boolean only — never the raw query (the `QueryEvent` is already privacy-clean) | T1.1 |

## Unresolved Questions

- The exact heuristic signal lists (which keywords/shapes map to which class) — resolved at T0.1 from the aggregative/factual/relational phrasings in the gold `graphrag-v6-real.json` cases + the langgraph/lightrag routing signals; tuned to pass the unit cases. Not a blocker (M1 measures accuracy, M2 upgrades).
- Whether the intercept lives in each handler or a shared helper — resolved at T1.1 REFACTOR: a shared helper (DRY) consumed by both handlers. Not a blocker.

## Failure scenarios

External I/O = the answer/retrieval path the intercept sits on (Postgres + OpenAI downstream). The heuristic
classifier itself is pure (no I/O). Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| The classifier throws (bad input, future LLM impl) | a throwing-stub classifier injected in the integration test | the intercept catches it → the request proceeds with the default strategy, never a 500 (fail-soft) |
| A global auto-pick returns no community report | a global-shaped query on a corpus with no communities | the dispatcher's existing global→vector fallback returns vector results; `query_router_fallback` records it (visible, not silent) |
| The flag is malformed (`THEORAG_QUERY_ROUTER=yes`) | `isEnvFlagTrue('yes') === false` | the router stays OFF (only `1`/`true` enable it) — no ambiguous half-on state |
| Postgres/OpenAI unreachable in the integration test | `describeIntegration` / `it.skipIf` gates | the integration test skips (not a false pass); the unit suite (pure classifier) still runs |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag test` + `pnpm --filter @usetheo/rag-api test` green.
- `pnpm --filter @usetheo/rag typecheck` + `pnpm --filter @usetheo/rag-api typecheck` exit 0; lint clean.
- Router auto-selection proven wired (integration test) + observable (metric non-zero); off-by-default byte-identical.
- Explicit strategy never overridden; fail-closed on classifier error + global miss.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated.
