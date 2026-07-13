---
slug: v7-m2-classifier-upgrade
milestone_id: M2
created_at: 2026-07-12
goal: Upgrade the query classifier to a bounded LLM classifier and expand the router policy to route each class to its best retriever, measuring the per-stratum recall gain over the M1 baseline on the real corpus.
---

# Plan — ROADMAP-v7 M2: classifier upgrade + routing-policy expansion

## Goal

Add a bounded LLM query classifier (one metered call/query, sha-cached, cost-ceilinged, heuristic fallback)
that discriminates all 3 query classes, expand the router policy to route each class to its best retriever
(global_sensemaking→global, multi_hop→graph, local_fact→hybrid) in BOTH the production router and the eval
retriever, and fix the baseline seed to embed chunks — **measured by a unit suite proving the LLM
classifier's accuracy beats the heuristic 0.7143 (esp. multi_hop 0.00) and a live run recording the upgraded
router's per-stratum recall vs the M1 baseline, with no regression**.

## Context

Implements ROADMAP-v7 M2 (`ROADMAP-v7.md` § M2). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m2-classifier-upgrade-blueprint.md`. The M1 discover found:
(1) multi_hop is SEMANTIC (the heuristic can't discriminate it without overfitting → the LLM classifier is
justified, parsimony rung 6); (2) the accuracy gain only pays off if the policy routes multi_hop somewhere
better than the default (→ expand the policy); (3) the M1/M2 seed doesn't embed chunks (→ vector=0 artifact,
fix the seed). GATED (ADR-M2-4): a null recall gain is a valid, reported outcome (Rule 3).

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/domain/query-classifier/llm-query-classifier.ts` | 0 (NEW) | — | The LLM classifier: 1 metered LLM call/query returns one of the 3 classes; optional sha-cache (via the `Cache` port) + a fail-closed token ceiling; falls back to the heuristic on error/ceiling. |
| `packages/core/src/domain/query-classifier/llm-query-classifier.test.ts` | 0 (NEW) | — | Unit tests: parses each class, fail-soft to heuristic on a bad/failed LLM reply, cache hit → zero LLM. |
| `packages/core/src/domain/query-classifier/index.ts` | ~existing | recent | Re-export `createLlmQueryClassifier` (barrel). |
| `packages/core/src/domain/query-classifier/router-policy.ts` | 0 (NEW) | — | The single source of truth for the class→strategy map (global_sensemaking→global, multi_hop→graph, local_fact→hybrid), consumed by both routers (DRY). |
| `packages/core/src/domain/query-classifier/router-policy.test.ts` | 0 (NEW) | — | Unit test for the policy map. |
| `packages/api/src/server/providers/query-router.ts` | ~existing | recent | `routeStrategy` uses the shared policy map (was global-only). |
| `packages/api/src/server/providers/query-classifier-selection.ts` | ~existing | recent | Select the LLM classifier when a provider is present (heuristic fallback), mirroring `grader-selection`. |
| `packages/core/eval/router-retriever.ts` | ~existing | recent | Expand to route by the policy map (was global-else-vector) — accept a `graph` + `hybrid` sub-retriever. |
| `packages/core/tests/unit/eval/router-accuracy.test.ts` | ~existing | recent | Re-run the accuracy over the LLM classifier (records the M2 accuracy). |
| `packages/core/tests/integration/eval/v7-m2-router-upgrade.integration.test.ts` | 0 (NEW) | — | The live baseline: seed with the LLM extractor **+ embed chunks**, run the upgraded router vs M1, write evidence. |
| `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md` | 0 (NEW, written by the run) | — | The M2 result: LLM accuracy + upgraded-router per-stratum recall vs M1 + regression. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M2 entry (Rule 6). |

### Current callers / dependents

- `routeStrategy` (`packages/api/src/server/providers/query-router.ts`) — M0's intercept; M2 replaces its inline global-only mapping with the shared `router-policy.ts` map. The 3 answer/retrieval handlers consume it unchanged.
- `createRouterRetriever` (`packages/core/eval/router-retriever.ts`, M1) — extended to route by the policy map with graph + hybrid sub-retrievers.
- The `LlmGrader` (`packages/core/src/domain/graders/llm-grader.ts`) + `grader-selection.ts` — the DIP template the LLM classifier + its selector copy.
- The v6 extractor bounding (`llm-graph-extractor.ts` + `graph-token-cap.ts` `parseTokenCap`) — the sha-cache + ceiling discipline.
- `embedStage` (`packages/core/src/domain/pipeline/`) — added to the M2 seed for a fair vector/hybrid baseline.
- `classifierMetrics` + the M1 accuracy test + the M1 evidence (0.7143 accuracy, preservation delta 0.00) — the references M2 beats/holds.

### Domain glossary

- **LLM query classifier** — `createLlmQueryClassifier`: 1 metered LLM call classifies a query into a `QueryClass`; sha-cached + ceilinged; heuristic fallback.
- **Router policy** — the class→strategy map (global_sensemaking→global, multi_hop→graph, local_fact→hybrid), shared by the production + eval routers.
- **Seed embed fix** — running `embedStage` in the M2 baseline seed so the vector/hybrid retrievers have chunk embeddings (M1's seed skipped it → vector=0 artifact).
- **Gated (ADR-M2-4)** — a null per-stratum recall gain over M1 is a valid, honestly-reported outcome.

### Architecture boundaries affected

A new LLM classifier + a shared policy module in `packages/core` (domain), an extended eval router-retriever,
a production `routeStrategy` policy swap (packages/api), the classifier selector, and a live baseline that adds
the embed stage to its seed. No schema change (the classifier cache reuses the `Cache` port; no new table). DIP
preserved (classifier + policy injected). The policy is the single source of truth consumed by both routers.

## Prior Art & Related Work

- Blueprint (above) + the `LlmGrader` port (the LLM-classifier template) + the v6 extractor bounding
  (cache/ceiling) + the M0 heuristic classifier (the fallback) + the M1 `classifierMetrics` + `createRouterRetriever`
  + the M1 baseline evidence. `langgraph`/`lightrag` query-routing signals informed the class taxonomy.

## ADRs

- **ADR-M2-1 — an LLM query classifier (rung 6), NOT more heuristic keywords (rung 5 overfits the 2 semantic multi_hop cases).**
  *Rejected:* keyword tuning (overfits + false-positives on local facts). Cites `rules/parsimony-ladder.md`.
- **ADR-M2-2 — the class→strategy policy is a SHARED module consumed by BOTH the production router and the eval retriever.**
  *Rejected:* diverging policies (the M0 stream-parity lesson — two routers must agree). Cites Rule 9 (DRY).
- **ADR-M2-3 — fix the M2 baseline seed to embed chunks (fair vector/hybrid).** *Rejected:* measuring against the vector=0 artifact (dishonest, Rule 3).
- **ADR-M2-4 — GATED: report the measured recall gain honestly; a null gain is a valid outcome.** *Rejected:* tuning the corpus/policy to manufacture a gain (Rule 3).
- **ADR-M2-5 — the LLM classifier is bounded like the v6 extractor: opt-in (the existing `THEORAG_QUERY_ROUTER` gate), 1 call/query, sha-cached via the `Cache` port, fail-closed ceiling, heuristic fallback.** *Rejected:* an unbounded per-query LLM call (the v6 cost discipline).

## Dependency Graph

```
Phase 0 (LLM classifier + shared policy + accuracy re-measure) ─→ Phase 1 (policy swap in both routers + seed embed fix + live baseline) ─→ Final (validation)
```

## Phase 0 — the LLM classifier + the shared policy

### Task T0.1 — `createLlmQueryClassifier` (bounded) + the shared policy + accuracy re-measure

#### Why this step
Action: author `createLlmQueryClassifier(llmProvider, opts)` — one metered LLM call classifies a query into a
`QueryClass` (a small deterministic prompt, temp 0), with an optional sha-cache (via the `Cache` port) and a
fail-closed token ceiling, falling back to the heuristic classifier on a bad/failed reply or a ceiling hit;
plus a shared `router-policy.ts` (the class→strategy map); then re-run the accuracy test over the LLM
classifier. Reasoning: multi_hop is semantic (the M1 discover proved the heuristic can't discriminate it
without overfitting), so the LLM classifier is the justified rung; bounding it like the v6 extractor keeps the
cost discipline; the shared policy is the single source of truth both routers consume (DRY).

#### Files to edit
- `packages/core/src/domain/query-classifier/llm-query-classifier.ts` (NEW)
- `packages/core/src/domain/query-classifier/llm-query-classifier.test.ts` (NEW)
- `packages/core/src/domain/query-classifier/router-policy.ts` (NEW)
- `packages/core/src/domain/query-classifier/router-policy.test.ts` (NEW)
- `packages/core/src/domain/query-classifier/index.ts`
- `packages/core/tests/unit/eval/router-accuracy.test.ts`

#### TDD
- RED: `test_llm_classifier_parses_each_class` — a stub LLM returning `global_sensemaking`/`multi_hop`/`local_fact` yields the matching `QueryClass`.
- RED: `test_llm_classifier_falls_back_to_heuristic_on_bad_reply` — a stub LLM returning garbage (or throwing) → the classifier returns the heuristic's class, never throws.
- RED: `test_llm_classifier_cache_hit_skips_llm` — a second classify of the same query with a recording cache makes ZERO new LLM calls.
- RED: `test_router_policy_maps_each_class_to_its_strategy` — the policy maps global_sensemaking→'global', multi_hop→'graph', local_fact→'hybrid'.
- RED: `test_llm_router_accuracy_beats_heuristic` (accuracy re-measure) — over the 7 gold strata, the LLM classifier's overall accuracy + multi_hop recall are recorded (and, with a deterministic stub returning the gold class, accuracy 1.00 to prove the harness; the LIVE accuracy is recorded in Phase 1).
- GREEN: implement the classifier + policy.
- REFACTOR: extract the classification prompt to a named constant.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — per-query classification, no shared mutable state beyond the injected cache which is the Cache port's concern)

#### Acceptance criteria
- `test_llm_classifier_parses_each_class` asserts each stub reply maps to the correct `QueryClass`.
- `test_llm_classifier_falls_back_to_heuristic_on_bad_reply` asserts a throwing/garbage stub → the heuristic's class, no throw.
- `test_llm_classifier_cache_hit_skips_llm` asserts the LLM provider's call count is 1 after two classifies of the same query (the 2nd is a cache hit).
- `test_router_policy_maps_each_class_to_its_strategy` asserts `routerPolicy('global_sensemaking') === 'global'`, `routerPolicy('multi_hop') === 'graph'`, `routerPolicy('local_fact') === 'hybrid'`.
- The accuracy re-measure records the LLM classifier's overall accuracy + per-class recall (a value ≥ the heuristic 0.7143 with a gold-returning stub, proving the harness).

#### DoD
- `pnpm --filter @usetheo/rag test` green (the classifier + policy suites); typecheck exit 0.

## Phase 1 — policy swap (both routers) + seed embed fix + live baseline

### Task T1.1 — swap the shared policy into both routers + extend the eval retriever + the live baseline

#### Why this step
Action: (a) replace the inline global-only map in the production `routeStrategy` with the shared
`router-policy.ts`; (b) extend `createRouterRetriever` to route by the policy with graph + hybrid
sub-retrievers; (c) select the LLM classifier in `query-classifier-selection.ts` when a provider is present
(heuristic fallback); (d) author a live baseline that seeds the real corpus with the LLM extractor **AND runs
the embed stage** (fair vector/hybrid), then runs the upgraded router (LLM classifier + expanded policy)
alongside the M1 heuristic-global-only baseline, writing an evidence file with the per-stratum recall delta.
Reasoning: the policy expansion is where the classifier's discrimination pays off; the shared policy keeps the
production + eval routers in agreement; the embed-stage seed fix makes the vector/hybrid baseline fair; the
live run is the honest gated measurement (a null gain is reported, not hidden).

#### Files to edit
- `packages/api/src/server/providers/query-router.ts`
- `packages/api/src/server/providers/query-classifier-selection.ts`
- `packages/core/eval/router-retriever.ts`
- `packages/core/tests/integration/eval/v7-m2-router-upgrade.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md` (NEW — written by the run)

#### TDD
- RED (unit): `test_production_router_uses_shared_policy` — a stub classifier returning `multi_hop` makes `routeStrategy` select `strategy:'graph'` (the policy), not the old global-only behavior; explicit strategy still wins; classifier error still fails soft.
- RED (unit): `test_router_retriever_routes_by_policy` — `createRouterRetriever` dispatches multi_hop→graph, local_fact→hybrid, global_sensemaking→global.
- RED (live integration): `test_v7_m2_router_upgrade_records_gain` — after seeding the real corpus with the LLM extractor + embed stage, the upgraded router (LLM classifier + expanded policy) is scored vs the M1 heuristic-global-only baseline; the evidence records both per-stratum recalls + the delta.
- GREEN: implement the policy swap + retriever extension + selector + live harness.
- REFACTOR: share the seed helper with the M1 harness where clean.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- `test_production_router_uses_shared_policy` asserts a `multi_hop` classification (stub) makes `routeStrategy` return `strategy:'graph'`; an explicit strategy is not overridden; a classifier error → default (no throw).
- `test_router_retriever_routes_by_policy` asserts the capturing global/graph/hybrid sub-retrievers are each hit for their class.
- `test_v7_m2_router_upgrade_records_gain` asserts `report.configs['router_v2']?.by_stratum` exists for all 3 strata, and the evidence file exists + `.includes('multi_hop')` + records both the M2 router and the M1-style heuristic-global recalls.
- The seed runs `embedStage` (asserted: `embeddings` count > 0 after seeding, so vector/hybrid are fair).
- The LLM classifier is the real `createLlmQueryClassifier` (not a rigged stub) in the live run.
- Gated on `THEORAG_PG_URI` + `OPENAI_API_KEY`.

#### DoD
- Both routers use the shared policy; the eval retriever routes by class; the live run writes the evidence with the per-stratum recall delta; the seed embeds chunks. Typecheck + lint exit 0.

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG + result recorded

#### Why this step
Action: run the unit suites + the live baseline, confirm the evidence recorded the accuracy + recall gain (or
null), add the CHANGELOG entry citing the measured result honestly, and confirm typecheck/lint/suites green.
Reasoning: M2's deliverable is the honest measured result — did the LLM classifier + policy expansion move
per-stratum recall over M1? A null gain is reported (ADR-M2-4).

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md` (written by T1.1)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist; no CHANGELOG M2 entry.
- GREEN: run the suites + the live baseline; the evidence records the LLM accuracy + the per-stratum recall delta; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence records the LLM classifier accuracy (vs heuristic 0.7143) + the upgraded-router per-stratum recall vs the M1 baseline + the regression check.
- `pnpm --filter @usetheo/rag typecheck` + `pnpm --filter @usetheo/rag-api typecheck` exit 0; both contract suites green.
- `CHANGELOG.md [Unreleased] § Added` has an M2 entry citing the measured accuracy + recall result honestly (gain OR null).

#### DoD
- Typecheck/lint/suites green; the live run records the evidence; CHANGELOG updated.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M2 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | The upgraded classifier raises router accuracy to the target on the labeled strata (or NOT-NEEDED with evidence) | T0.1, TF.1 | `createLlmQueryClassifier` + the accuracy re-measure over the gold strata |
| 2 | If LLM-based: one metered call/query, sha-cached (repeat → zero LLM), cost-ceilinged fail-closed; heuristic stays the fallback | T0.1 | the bounded LLM classifier (cache + ceiling + heuristic fallback), unit-tested |
| 3 | No regression: the upgraded router holds the M1 local_fact/multi_hop floor | T1.1, TF.1 | the live baseline measures the upgraded router vs M1 per-stratum + the regression check |
| 4 | Wiring triad: caller + integration test + the accuracy/recall metrics observed | T0.1, T1.1 | the selector wires the classifier into the production router; the live test + the recorded metrics |
| 5 | The policy routes each class to its best retriever (the payoff for the classifier upgrade) | T0.1, T1.1 | the shared `router-policy.ts` consumed by both routers (global→global, multi_hop→graph, local_fact→hybrid) |
| 6 | The baseline is fair (the seed embeds chunks — no vector=0 artifact) | T1.1 | the M2 seed runs `embedStage`; asserted `embeddings > 0` |

**Coverage: 6/6 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | The per-class routing shows NO recall gain over M1 (global dominates on this corpus) | MEDIUM | A valid gated outcome (ADR-M2-4) reported honestly; the classifier + policy are retained for corpora where global does not dominate; the audit states the reopen condition | T1.1, TF.1 |
| 2 | Local real-OpenAI throttle on the seed (+ now the embed stage + per-query classification calls) | HIGH | Reports once at end; embed stage is one batch; classification is cached; 60-min timeout; the M1 sha-cache makes re-runs cheap | T1.1 |
| 3 | The LLM classifier adds per-query latency/cost in production | HIGH | Opt-in (the existing router flag); sha-cached (repeat queries → zero LLM); cost-ceilinged fail-closed; heuristic fallback on error/ceiling — the v6 discipline | T0.1 |
| 4 | The production policy swap (multi_hop→graph) regresses a real user query class | HIGH | graph + global already fail-close to vector; the shared policy is unit-tested; explicit strategy always wins; off-by-default (the router flag) | T1.1 |
| 5 | Routing multi_hop→graph is worse than global on this corpus (probe: graph 0.50 < global 0.75) | MEDIUM | The policy reflects each retriever's DESIGN strength (graph = entity-linking); the live measurement reports the actual per-class winner; the policy is data-revisable | T1.1 |

## Unresolved Questions

- Whether multi_hop should route to graph or global (the probe shows global 0.75 > graph 0.50 on this corpus, but graph is the principled entity-linking choice) — resolved at T1.1 by the measured per-class winner; the policy starts principled (multi_hop→graph) and the evidence reports whether it beats the alternative. Not a blocker.
- Whether local_fact→hybrid beats local_fact→vector once chunks are embedded — measured at T1.1 with the fixed seed. Not a blocker.

## Failure scenarios

External I/O = OpenAI (extraction + reports + embeddings + per-query classification) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| The LLM classifier's reply is unparseable / the call throws | a garbage/throwing stub (unit) | the classifier falls back to the heuristic class, never throws (fail-soft, ADR-M2-5) |
| The classification token ceiling is hit | a ceiling of 0 (unit) | the classifier fails closed to the heuristic (no unbounded cost) |
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` on the live baseline | the live run is skipped (not a false pass); the pure unit suites still run |
| Postgres unreachable | `describeIntegration` on the live baseline | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The upgraded policy routes a class worse than M1 | the live run | the per-stratum recall drop is recorded honestly as a regression → the policy is revised or the audit reports the null/negative result |
| The seed's embed stage fails on a chunk | `embedStage` best-effort | that chunk lacks an embedding; vector recall is lower but the run completes; recorded |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` + `pnpm --filter @usetheo/rag-api typecheck` exit 0; both contract suites green; lint clean.
- The LLM classifier is bounded (1 call/query, sha-cached, ceilinged, heuristic fallback) + unit-proven.
- The shared policy is consumed by BOTH routers; the eval retriever routes by class; the seed embeds chunks.
- The live run records the LLM accuracy + the upgraded-router per-stratum recall vs M1 + the regression check — honestly (gain OR null, ADR-M2-4).
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured result honestly.
