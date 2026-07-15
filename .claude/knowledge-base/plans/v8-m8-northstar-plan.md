---
slug: v8-m8-northstar
milestone_id: M8
created_at: 2026-07-15
goal: Compute the v8 north-star verdict from the committed M2/v7-M7/M5/M6 evidence via a pure harness (not hand-tallied), emit a dated summary audit + a consolidated CHANGELOG v8 section, and open the develop→main release PR — verified by the north-star harness tests green and the audit reproducible.
---

# ROADMAP-v8 M8 — North-star proof + release

## Context

M8 aggregates the v8 corpus-scale evidence into the north-star verdict and cuts the release. The honest
verdict is NOT a clean GO or NO-GO: on the gold-free community-hit PROXY, global's advantage GROWS with
corpus size (M2: 0.1202·ln(size)+0.0525, r²=0.832, positive at every tested size, no crossover) — a
GO-shaped scale signal. But the only gold-based signal (v7-M7 recall_at_k) FAVORS vector (0.7167 >
0.3667), the proxy is coverage-not-quality (M5), and N≤16 is not true scale. The decisive
answer-quality-at-scale measurement (M6's `answerQualityConfirmed` gate) has NOT produced a definitive
result. Per ADR 0006 (CONDITIONAL GO) the honest north-star is **INCONCLUSIVE**: the scale hypothesis is
directionally supported on the proxy but unproven on answer quality; production `strategy:'global'` stays
UNCHANGED (STAY); the shipped v8 capability is scale observability (M7) + the fail-closed per-collection
relax gate (M6) + scale ingest/cost bound (M4), ready to relax once answer-quality confirms.

## Baseline Context

### Files that will be touched

| File | Why |
|---|---|
| `packages/core/src/domain/eval/northstar-verdict.ts` (NEW) | The pure north-star verdict (MET / FALSIFIED / INCONCLUSIVE) |
| `packages/core/src/domain/eval/northstar-verdict.test.ts` (NEW) | Unit tests for the verdict logic |
| `packages/core/src/domain/eval/index.ts` | Re-export |
| `packages/core/eval/run-v8-m8-northstar.ts` (NEW) | Driver: read M2 curve + v7-M7 recall → verdict → audit |
| `packages/core/tests/integration/eval/v8-m8-northstar.integration.test.ts` (NEW) | Driver/audit deterministic test |
| `packages/core/package.json` | `eval:v8-m8` script |
| `.claude/knowledge-base/audits/v8-m8-northstar-<date>.md` (generated) | The dated north-star audit |
| `CHANGELOG.md` | The consolidated v8 story section |

### Current seams

- M2 curve artifact: `packages/core/eval/datasets/v8-scale/v8-m2-scale-curve-2026-07-14.json` (advantage points + fit + threshold).
- v7-M7 gold recall: `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md` (router_gs 0.3667, vector_gs 0.7167).
- M6 posture gate: `computePostureGate` (STAY, fail-closed pending answer-quality).
- M8 precedent: `run-v8-m6-posture.ts` (the same injected-inputs + render-audit driver shape).

### Glossary

- **north-star** — "does router-auto-selected global_sensemaking beat vector AT SCALE?" the v8 root question.
- **INCONCLUSIVE** — scale hypothesis directionally supported on the gold-free proxy, NOT proven on answer quality; production unchanged (the ADR 0006 CONDITIONAL-GO outcome).

## Prior Art & Related Work

- v7-M8 north-star: `.claude/knowledge-base/dogfood/evidence/v7-m8-northstar-2026-07-12.md` (the aggregation-harness + honest-reading pattern).
- M2 scale-curve, M5 verdict, M6 posture gate (the v8 evidence chain).
- ADR `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` (CONDITIONAL GO).

## ADRs

### ADR-M8-1 — Three-way verdict (MET / FALSIFIED / INCONCLUSIVE), not binary GO/NO-GO
- **Decision:** the north-star verdict has THREE tokens. INCONCLUSIVE is the honest outcome when the proxy supports global at scale but the gold-based / answer-quality signal does not confirm it.
- **Alternatives rejected:** (a) force a binary MET — rejected: over-claims a GO the answer-quality evidence doesn't support (ADR 0006 confirmation-bias guard). (b) force FALSIFIED → FUNDAMENTAL_RETHINK — rejected: the proxy does NOT falsify (advantage grows with scale); the architecture isn't contradicted, the measurement is incomplete. INCONCLUSIVE is the faithful reading.

### ADR-M8-2 — Compute from the committed harness, not hand-tallied (Rule 9 + DoD)
- **Decision:** `computeNorthStarVerdict` reads the M2 curve + v7-M7 recall (committed artifacts) — the verdict is a pure function of the evidence, reproducible via `eval:v8-m8`.
- **Alternatives rejected:** hand-writing the verdict in prose — rejected: the DoD requires the north-star be computed from the harness, not hand-tallied.

### ADR-M8-3 — Production unchanged; the shipped capability is the fail-closed gate + observability
- **Decision:** M8 changes NO production default (STAY); the release documents the thin-GO-path artifacts (M4 scale ingest, M6 fail-closed gate, M7 scale observability) as the shipped v8 value + the INCONCLUSIVE north-star + the v9 answer-quality-at-scale follow-up.
- **Alternatives rejected:** flipping global on based on the proxy — rejected: coverage-not-quality (M5) + gold favors vector (v7-M7); Rule 4.

## Dependency Graph

```
Phase 1 (pure verdict + tests) → Phase 2 (driver + audit + CHANGELOG v8 section) → Phase 3 (release PR)
```

## Phase 1 — The pure north-star verdict

### T1.1 — `computeNorthStarVerdict`

#### Why this step
The DoD requires the north-star computed from a harness. A pure verdict fn (DIP) encodes the honest
three-way logic once, unit-testable with zero I/O. Reasoning: reconciling the proxy-vs-gold conflict in
one place prevents an over-claimed GO or an unwarranted FALSIFIED.

#### Files to edit
- `packages/core/src/domain/eval/northstar-verdict.ts` (NEW), `index.ts`

#### TDD
- `test_northstar_inconclusive_when_proxy_grows_but_gold_favors_vector` — proxy slope>0 + gold vector>router + answerQuality unconfirmed → INCONCLUSIVE.
- `test_northstar_met_when_answer_quality_confirmed_and_global_ahead` — answerQualityConfirmed + proxy positive + gold favors global → MET.
- `test_northstar_falsified_when_proxy_declines_and_gold_favors_vector` — proxy slope≤0 + advantage negative + gold vector>router → FALSIFIED.
- `test_northstar_reports_production_unchanged_on_inconclusive` — INCONCLUSIVE → productionChanged=false.

#### Acceptance criteria
- `computeNorthStarVerdict({scaleSlope, scaleAdvantagePositive, goldRouterGs, goldVectorGs, answerQualityConfirmed})` → `{verdict, proxyGrowsWithScale, goldFavorsVector, productionChanged, reason}`.
- Three verdict tokens: `NORTH_STAR_MET | NORTH_STAR_FALSIFIED | NORTH_STAR_INCONCLUSIVE`.
- Pure, deterministic, never throws.

#### DoD
- `pnpm --filter @usetheo/rag test northstar-verdict` green; typecheck clean.

## Phase 2 — Driver + audit + CHANGELOG v8 consolidation

### T2.1 — `runV8M8` driver + `renderM8Audit` + the v8 CHANGELOG section

#### Why this step
The DoD requires a dated summary audit + a consolidated release CHANGELOG section. The driver reads the
M2 curve + v7-M7 recall, computes the verdict, renders the audit with the corpus size + margin +
regression status + the M0–M7 story. Reasoning: the audit is the reproducible north-star artifact; the
CHANGELOG section is the human-facing release story.

#### Files to edit
- `packages/core/eval/run-v8-m8-northstar.ts` (NEW), `package.json` (`eval:v8-m8`)
- `packages/core/tests/integration/eval/v8-m8-northstar.integration.test.ts` (NEW)
- `CHANGELOG.md` (the v8 consolidated section)

#### TDD
- `test_v8_m8_verdict_inconclusive_from_committed_evidence` — injected M2 curve (positive slope) + v7-M7 recall → INCONCLUSIVE.
- `test_v8_m8_audit_renders_story_and_regression_status` — audit contains the north-star verdict, the M2 slope/r², the v7-M7 recall line, the M0–M7 outcome summary, and "production unchanged".

#### Acceptance criteria
- `runV8M8({curve, recall, answerQualityConfirmed})` → `{verdict, table}`.
- `renderM8Audit` emits the north-star verdict + corpus-size context + margin + regression status + reproduce.
- Audit written under `.claude/knowledge-base/audits/` when `main()` runs.

#### DoD
- `pnpm --filter @usetheo/rag test v8-m8` green; the audit generated; CHANGELOG v8 section present.

## Phase 3 — Release

### T3.1 — Open the develop→main release PR (human-gated)

#### Why this step
M8's DoD includes "Release cut (`cycle-release`): tag + GitHub release". Per Unbreakable Rule 4 the
develop→main merge requires human approval — the skill opens the PR and PAUSES. I prepare the release
(CHANGELOG version section, PR) and surface it for human approval; the tag + checkbox flip happen
post-merge.

#### Files to edit
- `CHANGELOG.md` (promote `[Unreleased]` → the release version)

#### Acceptance criteria
- A develop→main PR is opened with the v8 release notes, OR (if `gh` unavailable) the release is prepared + the human is told the exact command.
- No direct commit to `main` (Rule 4).

#### DoD
- Release PR open (PR_OPEN_AWAITING_APPROVAL) OR the release prep committed on develop ready for the human to cut.

## Coverage Matrix

| DoD bullet | Task |
|---|---|
| North-star verdict computed (MET / falsification) with corpus size + margin + regression | T1.1 + T2.1 |
| v8 story consolidated into a release CHANGELOG section + a dated summary audit | T2.1 |
| On GO/NO-GO: productionized posture OR FUNDAMENTAL_RETHINK documented | T2.1 (INCONCLUSIVE → thin-GO-path artifacts + v9 follow-up documented) |
| Release cut: tag + GitHub release; ROADMAP-v8 M8 flipped | T3.1 (PR opened; tag + flip post-merge) |
| Wiring triad: north-star computed from committed harness; traces to a READY_TO_MERGE review; reproducible | T1.1/T2.1 (harness) + the review |

## Global DoD

- `pnpm --filter @usetheo/rag test` green (no regression); typecheck + lint clean.
- The north-star audit generated + committed; CHANGELOG v8 section present.
- Release PR opened (human-gated).

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Over-claiming a GO from the proxy | HIGH | The verdict is INCONCLUSIVE, not MET; the audit states the coverage-not-quality + gold-favors-vector caveats | verdict |
| An honest INCONCLUSIVE reads as "failure" | MEDIUM | The audit frames it as the highest-value scientific outcome (three roadmaps of deferral resolved) + names the shipped capability | audit |
| Release requires human approval (Rule 4) | LOW | T3.1 opens the PR + pauses; no auto-merge | release |

## Unresolved Questions

- (none at plan time — the north-star inputs are all committed artifacts; the decisive answer-quality-at-scale measurement is an explicit v9 follow-up, not an open question for M8's verdict.)

## Final Phase — Integration Validation + Release

- `pnpm --filter @usetheo/rag test` green; typecheck + lint clean.
- Operator runs `pnpm --filter @usetheo/rag eval:v8-m8` → the dated INCONCLUSIVE north-star audit.
- Release PR opened (develop→main) with the v8 release notes; human approves + merges; tag + M8 checkbox flip post-merge.
