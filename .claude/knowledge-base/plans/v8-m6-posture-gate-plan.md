---
slug: v8-m6-posture-gate
milestone_id: M6
created_at: 2026-07-15
goal: Emit an evidence-backed at-scale posture verdict (RELAX/STAY) via a fail-closed per-collection size+advantage gate, and prove the gate mechanics at the handler boundary — verified by `pnpm --filter @usetheo/rag test` green on the new posture-gate + driver suites.
---

# ROADMAP-v8 M6 — Posture RELAX at scale (per-collection / size-gated, fail-closed)

## Context

M6 is the **relax gate** of ROADMAP-v8. It re-runs the v7-M7 posture question (auto-selected
router-global vs always-vector) **at scale** and decides whether to RELAX the opt-in — but per
`0006-v8-corpus-scale-global-verdict.md`, the RELAX is **fail-closed, per-collection, size +
measured-advantage gated, AND additionally gated on M8's answer-quality validation** not
contradicting the community-hit proxy. Never a blanket flip (Rule 3 + Rule 4).

Grill decisions resolved during discovery (from the roadmap + prior audits, no ambiguity remained):
- **Reuse M2's measurement, do not re-sweep** (Rule 9). M2 already produced the per-size advantage
  curve at N=4/8/16 (`packages/core/eval/datasets/v8-scale/v8-m2-scale-curve-2026-07-14.json`):
  advantage = 0.1202·ln(size) + 0.0525, r²=0.832, crossover T=null ("global already ahead").
- **Two metrics disagree** — v7-M7 gold recall_at_k (vector 0.7167 > global 0.3667 → STAY) vs M2
  community-hit proxy (global ahead at every size). M5 proved the proxy is coverage-not-quality.
- **The gate is fail-closed pending M8** — since M8 (answer-quality) runs *after* M6 (dep order
  M6→M7→M8), the gate carries an `answerQualityConfirmed` precondition that is `false` today →
  the honest at-scale verdict is **STAY**; production `strategy:'global'` default is UNCHANGED
  (no `src/` default diff), mirroring the M5 STAY_LEVEL_0 precedent.

## Baseline Context

### Files that will be touched

| File | LoC | Last sha (short) | Why it exists |
|---|---|---|---|
| `packages/core/src/domain/eval/posture-gate.ts` (NEW) | 0 | — | The pure per-collection size+advantage gate + verdict |
| `packages/core/src/domain/eval/posture-gate.test.ts` (NEW) | 0 | — | Unit tests for the gate (fail-closed, size gate, verdict) |
| `packages/core/src/domain/eval/index.ts` | ~22 | eval barrel | Re-export the new gate (public core surface) |
| `packages/core/eval/run-v8-m6-posture.ts` (NEW) | 0 | — | The driver: consume M2 curve + v7-M7 recall → verdict audit |
| `packages/core/tests/integration/eval/v8-m6-posture.integration.test.ts` (NEW) | 0 | — | Driver + handler-boundary routing-mechanics test |
| `packages/core/package.json` | ~152 | scripts | Add `eval:v8-m6` command |
| `.claude/knowledge-base/audits/v8-m6-posture-<date>.md` (NEW, generated) | 0 | — | The dated verdict audit |

### Current callers / seams

- `computeScaleCurve` (`scale-curve.ts:84`) → `ScaleCurveResult { crossoverThreshold, fit, ... }` — M6 reads the committed curve JSON, not this fn directly.
- `routerPolicy` (`router-policy.ts:23`) maps `global_sensemaking → 'global'` — the production default M6 must NOT change on STAY.
- `createDispatchingRetriever` (`retriever-selection.ts:118`) — the composition root; graph/global fail-close to vector. M6 does NOT modify it on STAY.
- Precedent: M5's `allLevels` knob is defined behind the retriever seam + tested, but the sole production caller omits it (STAY, no production behavior change) — `retriever-selection.ts:140`.

### Glossary

- **posture** — whether the router auto-selects `global` for `global_sensemaking` (RELAX) or fail-closes to the opt-in / vector (STAY).
- **community-hit proxy** — gold-free coverage metric (M1/M2); a retrieved chunk "hits" if its `community_id` is a gold community. Coverage, NOT answer quality (M5 caveat).
- **T (crossover threshold)** — the corpus size where global advantage crosses 0 (M2). Here `null` = "global already ahead" at every tested size.
- **answerQualityConfirmed** — the M8 gate: does at-scale answer-quality NOT contradict the proxy? `false` until M8 runs → gate fail-closes.

### Architecture boundaries

- `packages/core/src/domain/eval/` is pure (no I/O). The gate is a pure function (DIP: no pool/OpenAI).
- The driver (`packages/core/eval/run-v8-m6-posture.ts`) is a thin composition root that reads the committed M2 JSON + the v7-M7 audit constants; its `runV8M6` core takes injected inputs (DIP, mirroring `runV8M2`/`runV8M5`).

## Prior Art & Related Work

- **v7-M7 posture gate** — `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md` (STAY; router_gs=0.3667 vector_gs=0.7167).
- **M2 scale-law** — `packages/core/eval/run-v8-m2-scale-law.ts` + `scale-curve.ts` (the advantage curve M6 consumes).
- **M5 hierarchical** — `packages/core/eval/run-v8-m5-hierarchical.ts` (the STAY/knob-behind-seam precedent + `renderM5Table` honesty pattern).
- **ADR** — `.claude/knowledge-base/adrs/0006-v8-corpus-scale-global-verdict.md` (the fail-closed + M8-gated relax condition).

## ADRs

### ADR-M6-1 — Fail-closed gate with an `answerQualityConfirmed` precondition (STAY today)
- **Decision:** the gate returns `autoSelectGlobal = sizeGate && advantage > 0 && answerQualityConfirmed`. Today `answerQualityConfirmed=false` (M8 pending) → STAY universally.
- **Alternatives rejected:** (a) RELAX now on the M2 proxy alone — rejected: the proxy is coverage-not-quality (M5) and v7-M7's gold recall_at_k contradicts it; a blanket flip would regress quality (Rule 3/4). (b) Gate on M2 proxy + no M8 dependency — rejected: violates ADR 0006's explicit "additionally gated on M8" condition.
- **Rationale:** honors ADR 0006 + `architecture.md` DIP (pure policy) + the M5 STAY precedent.

### ADR-M6-2 — Consume M2's committed curve, do NOT re-sweep (Rule 9)
- **Decision:** the driver reads `v8-m2-scale-curve-<date>.json` (per-size advantages + threshold) rather than re-running the expensive N/2N/4N OpenAI sweep.
- **Alternatives rejected:** re-measure at scale in M6 — rejected: M2 IS the scale measurement (M6 dep = "M2 threshold T"); re-running duplicates ~minutes of OpenAI cost with no new signal (Rule 9, KISS).

### ADR-M6-3 — Prove RELAX mechanics at the handler boundary WITHOUT changing production src (STAY = no default diff)
- **Decision:** a boundary test constructs the gate + a router-shaped harness proving `answerQualityConfirmed=true` + size≥T → global; small → not; `answerQualityConfirmed=false` → stay. Production `query-router`/`retriever-selection` are untouched.
- **Alternatives rejected:** wire the gate into the live `query-router` now — rejected: that IS a `src/` default diff, violating the STAY DoD ("no src/ diff"); the production caller is the RELAX action deferred to M8 (mirrors M5's omitted production caller).

## Dependency Graph

```
Phase 1 (pure gate + tests)  →  Phase 2 (driver + boundary test + audit)  →  Phase 3 (integration validation)
```
Phase 2 depends on Phase 1 (imports the gate). Phase 3 depends on both.

## Phase 1 — The pure posture gate

### T1.1 — `computePostureGate` (pure, fail-closed)

#### Why this step
The gate is the M6 deliverable ("the gate is a composition-root policy … fail-closed"). It must be a
pure function so it is unit-testable with zero I/O (DIP, `architecture.md § 2`) and so the driver +
the boundary test share ONE source of truth (DRY). The reasoning: encoding the fail-closed rule
(`size≥T ∧ advantage>0 ∧ answerQualityConfirmed`) in one pure fn makes the STAY-today / RELAX-when-M8
mechanics explicit and prevents a future caller from accidentally relaxing without the M8 flag.

#### Files to edit
- `packages/core/src/domain/eval/posture-gate.ts` (NEW)
- `packages/core/src/domain/eval/index.ts` (re-export)

#### TDD
- `test_posture_gate_stays_when_answer_quality_unconfirmed` — size≥T, advantage>0, `answerQualityConfirmed=false` → `autoSelectGlobal=false`, verdict `STAY`.
- `test_posture_gate_relaxes_when_all_conditions_met` — size≥T, advantage>0, `answerQualityConfirmed=true` → `autoSelectGlobal=true`, verdict `RELAX`.
- `test_posture_gate_stays_for_small_collection_below_threshold` — size<T (finite T), even confirmed → `autoSelectGlobal=false` (fail-closed on size).
- `test_posture_gate_null_threshold_means_global_already_ahead_size_gate_met_for_nonempty` — `threshold=null` (M2 "already ahead") → size gate met for any size>0 (still requires advantage>0 ∧ confirmed).
- `test_posture_gate_stays_when_advantage_not_positive` — advantage ≤ 0 → `autoSelectGlobal=false` regardless of confirm.
- `test_posture_gate_stays_for_empty_collection_with_null_threshold` — size=0, null threshold → false (negative case: empty collection never relaxes).

#### Acceptance criteria
- `computePostureGate({collectionSize, globalAdvantage, threshold, answerQualityConfirmed})` returns `{autoSelectGlobal: boolean, verdict: 'RELAX'|'STAY', reason: string}`.
- Fail-closed: ANY unmet condition ⇒ `autoSelectGlobal=false`, verdict `STAY`.
- Pure — no imports of `pg`/OpenAI; deterministic; never throws on finite inputs.
- Exported from `packages/core/src/domain/eval/index.ts`.

#### DoD
- `pnpm --filter @usetheo/rag test posture-gate` green (6 tests).
- `pnpm --filter @usetheo/rag typecheck` clean.
- File ≤ 120 LoC.

## Phase 2 — The driver + boundary test + verdict audit

### T2.1 — `runV8M6` driver + `renderM6Audit`

#### Why this step
The DoD requires "a verdict audit at scale: RELAX or STAY … with the per-stratum + per-corpus-size
table". The driver consumes M2's committed curve (ADR-M6-2) + the v7-M7 gold recall constants, feeds
them to `computePostureGate` with `answerQualityConfirmed=false` (M8 pending), and renders the honest
STAY audit reconciling the proxy-vs-gold conflict. Reasoning: a pure `runV8M6(inputs)` core (injected
curve + recall + confirm flag) is unit-testable with zero I/O (mirrors `runV8M2`/`runV8M5` seams); the
thin `main()` reads the JSON + writes the dated audit.

#### Files to edit
- `packages/core/eval/run-v8-m6-posture.ts` (NEW)
- `packages/core/package.json` (add `eval:v8-m6`)

#### TDD
- `test_v8_m6_stays_with_unconfirmed_answer_quality` — injected positive-advantage curve + `answerQualityConfirmed=false` → verdict `STAY`.
- `test_v8_m6_audit_renders_per_size_table_and_reconciliation` — audit contains the per-size advantage rows, the v7-M7 gold recall line, the STAY verdict, and the honest "proxy is coverage-not-quality; gold recall contradicts; fail-closed pending M8" caveat.
- `test_v8_m6_audit_names_reopen_trigger_m8` — audit states the reopen trigger is M8 answer-quality confirmation.

#### Acceptance criteria
- `runV8M6({ curve, recall, answerQualityConfirmed })` returns `{ gate, verdict, table }`.
- `renderM6Audit(result, date)` emits the per-size table + gold-recall line + verdict + caveat + reproduce line.
- Verdict is `STAY` when `answerQualityConfirmed=false` (Rule 3 — never emit RELAX on the proxy alone).

#### DoD
- `pnpm --filter @usetheo/rag test v8-m6` green.
- Audit written under `.claude/knowledge-base/audits/` when the driver `main()` runs (operator step).

### T2.2 — Handler-boundary routing-mechanics test (wiring triad, no production diff)

#### Why this step
The wiring triad requires "a handler-boundary test proves a ≥T collection auto-selects global while a
small collection does not; the decision is metered". Per ADR-M6-3 this is proven WITHOUT changing
production src (STAY = no default diff). The test builds a router-shaped harness that consults
`computePostureGate` + a decision meter, asserting the RELAX mechanics under `answerQualityConfirmed=true`
and STAY under `false`. Reasoning: this proves the gate is wireable + metered while keeping the STAY
production behavior byte-identical (mirrors M5's tested-but-omitted knob).

#### Files to edit
- `packages/core/tests/integration/eval/v8-m6-posture.integration.test.ts` (NEW)

#### TDD
- `test_v8_m6_boundary_confirmed_ge_threshold_routes_global` — harness with `answerQualityConfirmed=true`: a ≥T collection → routes `global`; the decision meter records `autoSelectGlobal=true` once.
- `test_v8_m6_boundary_small_collection_does_not_route_global` — same harness: a small (<T) collection → routes vector/opt-in (NOT global).
- `test_v8_m6_boundary_unconfirmed_never_routes_global` — `answerQualityConfirmed=false`: even a ≥T collection → does NOT route global (STAY, production-identical).
- `test_v8_m6_decision_is_metered` — the injected meter observer is invoked once per decision with the gate result.

#### Acceptance criteria
- The boundary harness reuses `computePostureGate` (no reimplementation) + `routerPolicy` for the class→strategy map.
- The meter is an injected observer (`(gate) => void`) invoked exactly once per routing decision.
- NO production file under `packages/api/src/` or `packages/core/src/domain/query-classifier|retrievers/` is modified (STAY = no default diff) — asserted by the plan's Coverage Matrix, verified in review.

#### DoD
- `pnpm --filter @usetheo/rag test v8-m6` green (all boundary tests).

## Failure scenarios

External-I/O: the driver's `main()` reads the committed M2 curve JSON from disk.
- **Missing/corrupt M2 curve JSON** → `main()` throws a clear error naming the expected path (fail-fast, `error-handling.md`); the pure `runV8M6` never reads disk (injected inputs), so the unit tests are unaffected. Test: `test_v8_m6_main_absent_curve_is_out_of_unit_scope` is N/A (unit core is pure); the disk read is an operator-time concern surfaced by a thrown error, not a silent default.

## Coverage Matrix

| Requirement / DoD bullet | Task |
|---|---|
| Verdict audit at scale (RELAX/STAY) with per-stratum + per-corpus-size table | T2.1 |
| On STAY: `strategy:'global'` default UNCHANGED (no `src/` diff) | ADR-M6-3 + T2.2 (no production file modified) |
| Router NEVER auto-flips without the gate; mis-gated global fail-closes to vector | T1.1 (fail-closed gate) + existing `graphWithVectorFallback` |
| Gate reuses the per-collection size signal | T1.1 (collectionSize + threshold inputs) |
| Wiring triad: composition-root policy + handler-boundary test proves ≥T→global, small→not; metered | T2.2 |
| Scale evidence + reopen trigger recorded | T2.1 (audit names M8 reopen trigger) |

## Global DoD

- `pnpm --filter @usetheo/rag test` green (full core suite, no regression).
- `pnpm --filter @usetheo/rag typecheck` 0 errors.
- `pnpm --filter @usetheo/rag lint` clean on new files.
- No production `src/` default path modified (STAY).
- CHANGELOG `[Unreleased]` updated.
- Files ≤ 500 LoC each.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| The gate is over-fit to one corpus (N≤16) | HIGH | T2.1 audit states the generalization caveat honestly; the gate stays fail-closed + M8-gated | driver |
| A future caller relaxes without the M8 flag | MEDIUM | The `answerQualityConfirmed` precondition is a required gate input; fail-closed default; boundary test asserts unconfirmed→STAY | gate |
| Reader mistakes the M2 proxy advantage for an answer-quality win | MEDIUM | The audit reproduces the M5 coverage-not-quality caveat + the contradicting v7-M7 gold recall | audit |

## Unresolved Questions

- (none — every decision is resolved at plan time; the M8 answer-quality confirmation is an explicit downstream dependency, not an open question here.)

## Final Phase — Integration Validation

- `pnpm --filter @usetheo/rag test` green end-to-end.
- `pnpm --filter @usetheo/rag typecheck` clean.
- Operator runs `pnpm --filter @usetheo/rag eval:v8-m6` → writes the dated STAY audit (reads the M2 curve; no OpenAI needed).
- Confirm `git diff --stat` shows ZERO changes under `packages/api/src/` and `packages/core/src/domain/{query-classifier,retrievers}/` (STAY = no production default diff).
