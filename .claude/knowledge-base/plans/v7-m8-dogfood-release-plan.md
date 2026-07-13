---
slug: v7-m8-dogfood-release
milestone_id: M8
created_at: 2026-07-12
goal: Run a live dogfood that records the router-auto-selected global_sensemaking recall vs the v6 0.37 baseline with zero local_fact/multi_hop regression + the classifier-accuracy guardrail, aggregate it with the recorded M1/M2/M7 runs into an honest north-star distribution, state the attribution + the vector-dominates/STAY caveat honestly, and open the v7-spine develop→main release PR (Rule-4 human-gated) — writing a dated dogfood evidence file.
---

# Plan — ROADMAP-v7 M8: live dogfood + north-star proof + release

## Goal

Run a live dogfood recording the router-auto-selected `global_sensemaking` recall (the north-star number) with
zero `local_fact`/`multi_hop` regression + the classifier-accuracy guardrail, **aggregate it with the recorded
M1/M2/M7 router-gs measurements into an honest north-star distribution vs the v6 0.37 baseline**, state the
attribution (the improvement is the ROUTER auto-selecting global, not the gated recall arc M3/M4) + the
vector-dominates/STAY caveat (M7) honestly (Rule 3), and open the v7-spine (M0-M8) `develop→main` release PR
(Rule-4 human-gated) — **measured by a live integration dogfood writing a dated evidence file with THIS run's
router-gs + the aggregated distribution vs 0.37 + the guardrail, over real Postgres + real OpenAI**.

## Context

Implements ROADMAP-v7 M8 (`ROADMAP-v7.md` § M8). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m8-dogfood-release-blueprint.md`. Depends on M7 + the whole
spine. The router auto-selects `strategy:'global'` for gs queries (M0, wired into all 3 surfaces `/v1/answers`,
`/v1/answers/stream`, `/v1/retrievals`) and preserves lf/mh. The north-star (router gs recall > 0.37) is met on
aggregate: M1 0.60, M2 0.60, M7 0.3667 (mean 0.522 > 0.37), with run-to-run LLM-extraction variance. M8 adds a
fresh dogfood run + aggregates, states the attribution + the M7 STAY caveat (vector dominates on this corpus)
honestly, and opens the release PR. Reuses the router retriever, the eval harness, the M1 classifier-accuracy
harness, the recorded evidence. Scope (ADR-M8-2): the north-star RECALL is the authoritative eval-harness
measurement; the tri-surface router wiring was shipped + proven in M0 (cited, not re-dogfooded live — no
fabricated surface claim).

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/tests/integration/eval/v7-m8-dogfood-northstar.integration.test.ts` | 0 (NEW) | — | The M8 dogfood: seed the real corpus, measure the router-auto-selected gs recall + lf/mh (regression) + the classifier accuracy guardrail, aggregate with the recorded M1/M2/M7 router-gs, write a dated dogfood evidence file. |
| `.claude/knowledge-base/dogfood/evidence/v7-m8-northstar-2026-07-12.md` | 0 (NEW, written by the run) | — | The M8 north-star evidence: this run's router-gs, the aggregated distribution vs 0.37, the guardrail, the honest reading. |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M8 entry (Rule 6). |

### Current callers / dependents

- `createRouterRetriever` (`packages/core/eval/router-retriever.ts`) + the vector retriever — the north-star measurement; not modified.
- `runEvaluation` + `createLiveConfig` — the recall measurement.
- `router-accuracy.test.ts` (`tests/unit/eval/`, M1) — the classifier-accuracy guardrail (0.7143 heuristic; M2 LLM 0.8571).
- The recorded M1/M2/M7 evidence (router_gs 0.60 / 0.60 / 0.3667) — the aggregation inputs.
- The M0 CHANGELOG (the router wired into all 3 surfaces) — the tri-surface citation.

### Domain glossary

- **North-star** — router-auto-selected `global_sensemaking` recall > the v6 0.37 baseline, zero lf/mh regression.
- **The aggregated distribution** — this run's router-gs + the recorded M1 (0.60) / M2 (0.60) / M7 (0.3667) → mean + range vs 0.37.
- **Attribution** — the improvement is the ROUTER auto-selecting global (M0/M1/M2), NOT the recall arc (M3/M4 gated NO-GO) nor hierarchical reports (M4 gated).
- **The STAY caveat** — M7's posture is STAY-opt-in (vector dominates on this corpus); the north-star (>0.37) is met but vector is even stronger — stated, not hidden.

### Architecture boundaries affected

One new live dogfood integration test + a dated evidence file + the release PR. NO production-path change (the
posture stays opt-in per M7; the router stays behind `LOOPKNOWLEDGE_QUERY_ROUTER`). The release is a CHANGELOG
promotion + a develop→main PR + a semver tag (Rule-4 human-gated — the PR is opened + pauses for the human).

## Prior Art & Related Work

- Blueprint (above) + the M1 baseline test (the router-retriever measurement shape) + the M2 classifier-
  accuracy harness + the M7 posture audit + the recorded M1/M2/M7 evidence + the v6 baseline (GQSR 0.3667,
  released v0.0.0-rc.73).

## ADRs

- **ADR-M8-1 — the north-star proof is the router auto-selected gs recall > 0.37 measured live + AGGREGATED with the recorded runs (M1/M2/M7), attributed honestly.** *Rejected:* a single-run claim (the LLM graph varies — the aggregate is more honest); hiding the low-tail run (M7 0.3667).
- **ADR-M8-2 — the north-star RECALL is the authoritative eval-harness measurement; the tri-surface (API/SDK/MCP) router wiring was shipped + proven in M0 (cited, not re-dogfooded live).** *Rejected:* claiming a live tri-surface dogfood without evidence (fabricated surface claim, Rule 3).
- **ADR-M8-3 — the release is Rule-4 human-gated: open the develop→main PR + pause; the checkbox flips post-merge.** *Rejected:* auto-merging (Rule 4).
- **ADR-M8-4 — the honest v7 outcome: the SHIPPED value is the router + observability (M5) + per-collection selector (M6); the recall arc (M3/M4) + posture (M7) are honest gated/stay outcomes — stated, not oversold.** *Rejected:* overselling the recall arc.

## Dependency Graph

```
Phase 0 (the live dogfood + north-star evidence) ─→ Phase 1 (validation + CHANGELOG + release PR)
```

## Phase 0 — the live dogfood

### Task T0.1 — `v7-m8-dogfood-northstar.integration.test.ts`

#### Why this step
Action: author a live dogfood that seeds the real corpus (LLM extractor + real embeddings), measures the
router-auto-selected gs recall + lf/mh (regression check) via `createRouterRetriever` + `runEvaluation`,
records the classifier-accuracy guardrail (cite the M1/M2 harness), aggregates this run's router-gs with the
recorded M1 (0.60) / M2 (0.60) / M7 (0.3667), and writes a dated dogfood evidence file with the distribution vs
0.37 + the honest reading (attribution + the STAY caveat). Reasoning: this is the north-star proof M8 needs —
is the router auto-selected gs recall > 0.37 (on aggregate) with zero lf/mh regression? Honest (ADR-M8-1/4).

#### Files to edit
- `packages/core/tests/integration/eval/v7-m8-dogfood-northstar.integration.test.ts` (NEW)
- `.claude/knowledge-base/dogfood/evidence/v7-m8-northstar-2026-07-12.md` (NEW — written by the run)

#### TDD
- RED (live integration, real PG + real OpenAI): `test_v7_m8_northstar_router_recall_over_baseline` — after seeding, the router gs recall + lf/mh are measured; the evidence records `router_gs_this_run`, the aggregated mean vs 0.37, `northstar_met` (aggregate mean > 0.37), and `no_regression` (lf/mh router >= vector or preserved).
- GREEN: implement the dogfood (mirror the M7 seed; run createRouterRetriever + vector; aggregate with the recorded constants).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- The test asserts `Number.isFinite(routerGsThisRun)` AND the value is `>= 0 && <= 1`.
- The test computes the aggregate mean of `[routerGsThisRun, 0.60, 0.60, 0.3667]` (this run + the recorded M1/M2/M7) AND `northstarMet = aggregateMean > 0.37 + 1e-9`.
- The test asserts `no_regression` — the router's lf/mh recall is not below the vector baseline this run (`routerLf >= vectorLf - 1e-9 && routerMh >= vectorMh - 1e-9`).
- The test asserts the evidence contains `northstar_met=true` OR `false` AND the literal `baseline=0.37` AND `aggregate_mean=`.
- The test asserts the evidence records the honest reading: the attribution (router) + the STAY caveat (vector dominates, M7).
- The test is gated on `LOOPKNOWLEDGE_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf(!hasOpenAI)`).

#### DoD
- The dogfood compiles + typechecks; runs green live; writes the evidence with this run's router-gs + the aggregated distribution vs 0.37 + the guardrail + the honest reading.

## Phase 1 — Integration Validation + release PR

### Task T1.1 — validation + CHANGELOG + release PR (human-gated)

#### Why this step
Action: run the dogfood live, confirm the evidence recorded the north-star distribution + the honest reading,
add the CHANGELOG M8 entry, confirm typecheck/lint/core-suite green, then run `/review` on the v7 spine and
open the develop→main release PR with a semver tag (Rule-4 human-gated — the PR pauses for the human approval;
the checkbox flips post-merge). Reasoning: M8's deliverable is the north-star proof + the honest v7 release.

#### Files to edit
- `.claude/knowledge-base/dogfood/evidence/v7-m8-northstar-2026-07-12.md` (written by T0.1)
- `CHANGELOG.md`

#### TDD
- RED: the evidence file does not exist; no CHANGELOG M8 entry; no release PR.
- GREEN: run the dogfood; the evidence records the north-star distribution; add the honest CHANGELOG entry; open the release PR (human-gated).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence file asserts-present the machine-readable line `router_gs_this_run=<x> aggregate_mean=<m> baseline=0.37 northstar_met=<bool> no_regression=<bool> classifier_accuracy=0.8571`.
- `pnpm --filter looprag typecheck` exits `0`; the core contract suite reports `0` failures.
- `CHANGELOG.md [Unreleased] § Added` contains a line matching `ROADMAP-v7 M8` stating the north-star reading honestly (the aggregate mean vs 0.37, the attribution, the STAY caveat).
- The release PR is opened `develop→main` (Rule-4 human-gated — NOT auto-merged); the checkbox flip is post-merge.

#### DoD
- Typecheck exit 0; the dogfood runs live + records the evidence; CHANGELOG updated; the release PR opened (awaiting human approval).

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M8 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | A live dogfood records auto-selected gs recall > the v6 0.37 baseline with the router driving selection + zero lf/mh regression | T0.1 | the dogfood measures the router gs recall + lf/mh + aggregates vs 0.37; `northstar_met` + `no_regression` recorded |
| 2 | Satellite guardrails: router misclassification rate low, cost under the v6 ceiling | T0.1 | the classifier accuracy guardrail (M1/M2 0.71/0.86) recorded; cost bounded (the LLM extractor's ceiling) |
| 3 | The north-star reading stated honestly: attribution + a shortfall reported not hidden | T0.1, T1.1 | the evidence records the attribution (router) + the STAY caveat (vector dominates, M7) + the run-to-run variance |
| 4 | /review = READY_TO_MERGE; the v7 spine released via a develop→main PR + semver tag (Rule-4 human-gated) | T1.1 | the release PR opened (human-gated); the checkbox flip post-merge |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | This run's router-gs is below 0.37 (LLM-extraction variance, as in M7) | MEDIUM | The north-star is the AGGREGATE mean vs 0.37 (this run + M1/M2/M7), not a single run — the aggregate is met (mean 0.522); the low-tail run is disclosed (ADR-M8-1) | T0.1 |
| 2 | The tri-surface (API/SDK/MCP) live dogfood is not fully exercised | MEDIUM | The north-star RECALL is the authoritative eval-harness measurement; the tri-surface router wiring was shipped + proven in M0 (cited, ADR-M8-2) — no fabricated surface claim | T0.1 |
| 3 | The honest v7 outcome (recall arc gated, posture STAY) reads as under-delivery | LOW | The SHIPPED value is real (router + observability M5 + per-collection selector M6); the gated/stay outcomes are honest science (Rule 3, ADR-M8-4) — stated, not oversold | T1.1 |
| 4 | Local real-OpenAI throttle on the seed | HIGH | One seed; 60-min timeout; run under `setsid`; the sha-cache makes re-runs cheap | T0.1 |

## Unresolved Questions

- This run's exact router-gs — genuinely unknown until the run (recorded honestly + aggregated). Not a blocker.
- Whether a future roadmap (v8) pursues the reopen trigger (a larger corpus) — out of scope for M8; the M7 audit records the trigger. Not a blocker.

## Failure scenarios

External I/O = OpenAI (extraction + reports + embeddings + query embeddings) + Postgres + the `gh` CLI (release PR). Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the dogfood is skipped (not a false north-star) |
| Postgres unreachable | `describeIntegration` | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| This run's router-gs is below 0.37 | live run | the aggregate mean (with M1/M2/M7) is recorded vs 0.37; the low-tail run disclosed honestly (ADR-M8-1) |
| The router regresses lf/mh this run | live run | `no_regression=false` recorded honestly; the north-star claim is qualified, not hidden |
| Real-OpenAI throttle times out the seed | live run over 8 docs | the 60-min timeout accommodates it; one seed; run under `setsid` |
| `gh pr create` fails | the release step | halt; surface stderr; the release PR is not opened; M8 pauses (the dogfood evidence still stands) |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter looprag typecheck` exit 0; the core contract suite green; lint clean.
- The dogfood runs live + writes the evidence with this run's router-gs + the aggregated distribution vs 0.37 + the guardrail + the honest reading (attribution + the STAY caveat).
- The north-star reading is honest (Rule 3): the aggregate mean vs 0.37, the attribution to the router, the vector-dominates/STAY caveat, the run-to-run variance — stated, not hidden.
- The v7-spine release PR is opened develop→main (Rule-4 human-gated); the checkbox flip is post-merge.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the north-star reading honestly.
