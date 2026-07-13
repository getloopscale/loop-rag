---
slug: v7-m7-posture-gate
milestone_id: M7
created_at: 2026-07-12
goal: Run a live same-run gate that measures the auto-selected router vs always-vector per stratum (global_sensemaking / local_fact / multi_hop) on the real corpus and computes an evidence-backed posture verdict — RELAX (only if the router beats vector on global_sensemaking WITH no local_fact/multi_hop regression) or STAY-opt-in (otherwise, recording the next reopen trigger) — writing a dated audit, WITHOUT flipping the production default.
---

# Plan — ROADMAP-v7 M7: reopened default-posture gate (evidence-gated relax)

## Goal

Run a live gate that RE-MEASURES (same-run, fair embeddings) the auto-selected router (M2 policy) vs
always-vector per stratum on the real corpus, and computes the posture verdict — **RELAX** iff `router_gs >
vector_gs` AND no `local_fact`/`multi_hop` regression (`router >= vector` on both), else **STAY-opt-in** —
**measured by a live integration run writing a dated audit + evidence with the per-stratum router-vs-vector
recalls + the verdict + (on STAY) the next reopen trigger, over real Postgres + real OpenAI**, and does NOT
flip the production `strategy:'global'` default (ROADMAP-v7 out-of-scope #4).

## Context

Implements ROADMAP-v7 M7 (`ROADMAP-v7.md` § M7). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m7-posture-gate-blueprint.md`. Depends on M2 (the router
policy), M4 (recall), M6 (per-collection selection). The accumulated evidence is decisive: M2 measured that
with fair embeddings always-vector (gs 0.7167 / mh 1.00) BEATS the auto-selected router (gs 0.60 / mh 0.50) on
this corpus — so the RELAX pre-condition (auto-selected global beats always-vector without regression) is NOT
met, and the honest expected verdict is STAY-opt-in (ADR-M7-2/3). M7 re-measures same-run (not cross-run — the
M1 lesson) + records the verdict in a dated audit; a STAY is a valid evidence-backed outcome, not a failure
(Rule 3). Reuses `createRouterRetriever` (M1), the vector retriever, the eval harness, the M3 corpus/gold.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/tests/integration/eval/v7-m7-posture-gate.integration.test.ts` | 0 (NEW) | — | The M7 gate: seed the real corpus, measure the auto-selected router vs always-vector per stratum, compute the RELAX/STAY verdict, write a dated audit + evidence. |
| `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md` | 0 (NEW, written by the run) | — | The dated posture audit: per-stratum router-vs-vector recalls, the verdict (RELAX/STAY), and (on STAY) the next reopen trigger. |
| `.claude/knowledge-base/dogfood/evidence/v7-m7-posture-gate-2026-07-12.md` | 0 (NEW, written by the run) | — | The machine-readable evidence line (router/vector per stratum + verdict). |
| `CHANGELOG.md` | ~existing | 2026-07-12 | `[Unreleased] § Added` M7 entry (Rule 6). |

### Current callers / dependents

- `createRouterRetriever` (`packages/core/eval/router-retriever.ts`, M1/M2) — the auto-selecting router retriever the gate measures; not modified.
- `createVectorRetriever` (`@usetheo/rag/retrievers`) — the always-vector baseline; not modified.
- `runEvaluation` + `createLiveConfig` (the eval harness) — the per-stratum recall measurement.
- The M3 corpus + `graphrag-v6-real.json` gold (gs/lf/mh strata) — the gate's ground truth.
- The M1/M2/M6 evidence — the accumulated inputs the audit cites.

### Domain glossary

- **Auto-selected router** — `createRouterRetriever` dispatching per class via the M2 `routerPolicy` (gs→global, mh→graph, lf→hybrid), fail-closing to vector.
- **Always-vector** — the current production default: `strategy:'vector'` for every query.
- **RELAX** — surface global more (relax the opt-in) — ONLY if the router beats vector on gs with no lf/mh regression.
- **STAY-opt-in** — the posture ceiling holds; the default is NOT flipped; the audit records the next reopen trigger.
- **Reopen trigger** — a larger corpus where community reports beat vector for corpus-level questions, OR a per-collection signal (M6) identifying collections where global beats vector.

### Architecture boundaries affected

One new live integration gate + a dated audit + an evidence file. NO production-path change (the posture
default is NOT flipped — ADR-M7-3; ROADMAP-v7 out-of-scope #4). Reuses the router retriever + vector retriever
+ eval harness. Per `architecture.md`: the gate is a read-only measurement, no schema/port change.

## Prior Art & Related Work

- Blueprint (above) + the M1 baseline test (`v7-m1-router-baseline.integration.test.ts`, the router-retriever
  measurement shape M7 extends: router vs vector instead of router vs explicit-global) + the M2/M6 evidence.

## ADRs

- **ADR-M7-1 — a live same-run router-vs-always-vector gate (not cross-run).** *Rejected:* relying on M2's cross-run numbers (the LLM graph varies run-to-run — measure fresh same-run, the M1 lesson).
- **ADR-M7-2 — RELAX only if router beats vector on gs WITH no lf/mh regression; else STAY.** *Rejected:* a blanket flip without the measured condition (out-of-scope #4); flipping on a gs-gain while regressing lf/mh.
- **ADR-M7-3 — a STAY verdict does NOT flip the production default; it records the next reopen trigger.** *Rejected:* treating STAY as a failure; hiding that vector beats the router on this corpus (Rule 3).
- **ADR-M7-4 — the per-collection condition (M6) frames a FUTURE conditional relax.** *Rejected:* a global relax ignoring per-collection evidence.

## Dependency Graph

```
Phase 0 (the live posture gate + audit + evidence) ─→ Final (validation + CHANGELOG)
```

## Phase 0 — the live posture gate

### Task T0.1 — `v7-m7-posture-gate.integration.test.ts`

#### Why this step
Action: author a live gate that seeds the real corpus (LLM extractor + real embeddings), measures the
auto-selected `createRouterRetriever` vs always-`createVectorRetriever` `recall_at_k` per stratum
(global_sensemaking / local_fact / multi_hop) in one run, computes the RELAX/STAY verdict per ADR-M7-2, and
writes a dated audit + evidence. Reasoning: this is the evidence-gated posture decision M7 needs — does the
auto-selected router beat always-vector without regression (RELAX) or not (STAY)? The honest verdict is
recorded, not forced (ADR-M7-3).

#### Files to edit
- `packages/core/tests/integration/eval/v7-m7-posture-gate.integration.test.ts` (NEW)
- `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md` (NEW — written by the run)
- `.claude/knowledge-base/dogfood/evidence/v7-m7-posture-gate-2026-07-12.md` (NEW — written by the run)

#### TDD
- RED (live integration, real PG + real OpenAI): `test_v7_m7_posture_gate_records_router_vs_vector_verdict` — after seeding, the router + vector per-stratum recalls are measured; the audit + evidence record `router_gs/lf/mh`, `vector_gs/lf/mh`, and the computed `posture_verdict` (RELAX/STAY) + `relax_condition_met`.
- GREEN: implement the gate (mirror the M1 baseline seed; run createRouterRetriever + createVectorRetriever configs; compute the verdict).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded driver)

#### Acceptance criteria
- The test asserts `Number.isFinite(routerGs) && Number.isFinite(vectorGs) && Number.isFinite(routerLf) && Number.isFinite(vectorLf) && Number.isFinite(routerMh) && Number.isFinite(vectorMh)`, each `>= 0 && <= 1`.
- The test computes `relaxConditionMet = routerGs > vectorGs + 1e-9 && routerLf >= vectorLf - 1e-9 && routerMh >= vectorMh - 1e-9` and `postureVerdict = relaxConditionMet ? 'RELAX' : 'STAY'` — a genuine conjunction that yields RELAX only when the router truly beats vector on gs without lf/mh regression.
- The test asserts the evidence contains the literal `posture_verdict=RELAX` OR `posture_verdict=STAY` AND `relax_condition_met=true`/`false`.
- The test asserts the audit records the next reopen trigger when the verdict is STAY.
- The test asserts NO production file is modified (the gate is read-only — verified by the diff being test + audit + evidence + CHANGELOG only; enforced by review, asserted here by the absence of any `src/` write in the test).
- The test is gated on `THEORAG_PG_URI` (`describeIntegration`) AND `OPENAI_API_KEY` (`it.skipIf(!hasOpenAI)`).

#### DoD
- The gate compiles + typechecks; runs green live; writes the audit + evidence with the per-stratum router-vs-vector recalls + the honest verdict.

## Final Phase — Integration Validation

### Task TF.1 — validation + CHANGELOG + verdict recorded

#### Why this step
Action: run the gate live, confirm the audit + evidence recorded the per-stratum comparison + the verdict, add
the CHANGELOG entry citing the measured verdict honestly, and confirm typecheck/lint/core-suite green.
Reasoning: M7's deliverable is the honest evidence-backed posture verdict (RELAX or STAY), recorded in a dated
audit, with the production default unchanged unless RELAX (ADR-M7-2/3).

#### Files to edit
- `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md` (written by T0.1)
- `CHANGELOG.md`

#### TDD
- RED: the audit/evidence do not exist; no CHANGELOG M7 entry.
- GREEN: run the gate; the audit + evidence record the per-stratum recalls + verdict; add the honest CHANGELOG entry.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none)

#### Acceptance criteria
- The evidence file asserts-present the machine-readable line `router_gs=<..> vector_gs=<..> router_lf=<..> vector_lf=<..> router_mh=<..> vector_mh=<..> relax_condition_met=<bool> posture_verdict=<RELAX|STAY>`.
- `pnpm --filter @usetheo/rag typecheck` exits `0`; the core contract suite reports `0` failures.
- `CHANGELOG.md [Unreleased] § Added` contains a line matching `ROADMAP-v7 M7` stating the per-stratum router-vs-vector recalls and the posture verdict (honest — STAY is a valid outcome).
- If the verdict is STAY, the production `strategy:'global'` default is NOT changed (asserted: no `src/` diff).

#### DoD
- Typecheck exit 0; the gate runs live + records the audit + evidence; CHANGELOG updated; the default unchanged unless RELAX.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v7 M7 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | A live gate consumes the router + recall + per-collection selection and computes whether auto-selected global beats always-vector without lf/mh regression | T0.1 | the live gate measures router vs vector per stratum same-run + computes `relax_condition_met` |
| 2 | A verdict audit: RELAX or STAY-opt-in — evidence-backed, not a blanket flip | T0.1, TF.1 | the dated audit records the verdict + the per-stratum evidence; ADR-M7-2/3 |
| 3 | The `strategy:'global'` default changes ONLY if RELAX; otherwise stays opt-in + states the next reopen trigger | T0.1, TF.1 | STAY → no production change (asserted no `src/` diff) + the reopen trigger recorded |
| 4 | Wiring triad: the gate is a live integration test + the verdict recorded in a dated audit | T0.1 | the live gate (caller) + the dated audit + the recorded verdict |

**Coverage: 4/4 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | The verdict is STAY (the router does not beat vector), which may read as "the router failed" | LOW | A STAY is a valid, honest, evidence-backed outcome (ADR-M7-3) — the posture ceiling holds; the router's value is corpus-dependent; the audit states the next reopen trigger | T0.1, TF.1 |
| 2 | The small corpus makes the router-vs-vector comparison corpus-specific | MEDIUM | Documented explicitly; the audit states the larger-corpus reopen trigger; the per-collection (M6) conditional-relax framing is recorded | T0.1 |
| 3 | Local real-OpenAI throttle on the seed | HIGH | One seed (not two like M6); 60-min timeout; the sha-cache makes re-runs cheap; run under `setsid` to survive monitor SIGTERM | T0.1 |
| 4 | Run-to-run LLM-extraction variance flips the verdict near the boundary | MEDIUM | Same-run comparison (ADR-M7-1); the verdict + raw recalls recorded so a human sees the margin; a near-boundary result is reported honestly | T0.1 |

## Unresolved Questions

- The exact same-run per-stratum recalls — genuinely unknown until the run (that is M7's measurement); recorded honestly, not asserted to a verdict. Expected STAY from M2, but measured fresh. Not a blocker.
- Whether a per-collection conditional relax (M6-gated) should ship — deferred (ADR-M7-4); M7 records the framing, a future milestone/roadmap ships it. Not a blocker.

## Failure scenarios

External I/O = OpenAI (extraction + reports + embeddings + query embeddings) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| OpenAI unreachable / key unset | `it.skipIf(!hasOpenAI)` | the gate is skipped (not a false verdict) |
| Postgres unreachable | `describeIntegration` | the suite is skipped; `requireDbUrl()` throws fail-fast if invoked |
| The router does not beat vector | live run | `posture_verdict=STAY` recorded honestly (ADR-M7-3) → a valid outcome, the reopen trigger stated, the default unchanged |
| The router DOES beat vector without regression | live run | `posture_verdict=RELAX` recorded; the default flip is a SEPARATE human-gated change (M7 records the verdict; it does not auto-flip production in this milestone — out-of-scope #4 + Rule 4) |
| Real-OpenAI throttle times out the seed | live run over 8 docs | the 60-min timeout accommodates it; one seed only; run under `setsid` |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck` exit 0; the core contract suite green; lint clean.
- The gate runs live + writes the dated audit + evidence with the per-stratum router-vs-vector recalls + the honest posture verdict (RELAX or STAY).
- The production `strategy:'global'` default is NOT flipped (STAY) — no `src/` diff; the reopen trigger recorded.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated citing the measured verdict honestly.
