# Review: v8-M6 posture RELAX-at-scale gate

**Date:** 2026-07-15
**Reviewers (spawned agents):** 3 (verdict-honesty · architecture+wiring+production-safety · cross-validation)
**Verdict:** READY_TO_MERGE (post-remediation)

## Agent verdicts

| Agent | Verdict |
|---|---|
| verdict-correctness + measurement honesty | **VERDICT_SOUND** |
| architecture + wiring + production-safety | **PRODUCTION_SAFE** |
| cross-validation (DoD ↔ code ↔ tests) | **CROSS_VALIDATED** |

No BLOCKER. One HIGH (F1) — remediated. Two LOW + INFO — addressed or accepted below.

## What is SOUND (accepted, git-verified)

- **STAY is the honest verdict.** Two signals disagree: M2 community-hit proxy (global ahead at every size, 0.24/0.26/0.41) vs v7-M7 gold recall_at_k (vector 0.7167 beat global 0.3667). The audit reconciles them faithfully (picks the conservative answer-shaped signal over the coverage proxy — the OPPOSITE of cherry-picking), consistent with the M5 finding that the proxy is a lossy coverage artifact.
- **The M8 gate is legitimate, not an excuse.** ADR 0006 condition (c) literally requires "M8's answer-quality validation at scale did not contradict the proxy". Dep order is M6→M7→M8, so M8's input is structurally unavailable — fail-closed is the only honest option; asserting confirmed would fabricate an unrun measurement. The driver hard-defaults `answerQualityConfirmed=false`.
- **Fail-closed traced exhaustively.** `computePostureGate` returns `autoSelectGlobal=true` only after all three guards pass; any falsy short-circuits to STAY. Empty-collection edge handled (`threshold===null` still requires `size>0`). Double fail-close: even a mis-wired global fail-closes to vector at the retriever-dispatch layer (`graphWithVectorFallback`), orthogonal to routing.
- **STAY invariant is real, not aspirational.** `git diff --stat` over `packages/api/src` + `query-classifier` + `retrievers` = EMPTY. +680 additive lines only. Mirrors the M5 STAY_LEVEL_0 precedent (tested knob, production caller omits it).
- **DIP/SRP clean.** Pure gate (no pg/OpenAI/fs), injected driver core, disk read isolated to `main()`.
- **Tests real & non-vacuous.** 6 unit + 8 integration green; boundary tests prove ≥T+confirmed→global, small→not, unconfirmed→stay, non-global-class regression guard, and metering — all through the real `computePostureGate` + `routerPolicy` (no mock).

## Findings & remediation

### F1 (HIGH) — audit dropped the plan-promised N≤16 generalization caveat → FIXED
The generated audit used "at scale" framing over 4/8/16-doc data without the N≤16 caveat the plan's
Drawbacks table required — the exact overclaim ADR 0006 Disconfirming #3 pre-warns against.
**Remediation (commit below):** added the caveat to `renderM6Audit` (reproducible, not a one-off edit):
"sizes are 4/8/16 docs — a *trend within a bounded range*, NOT true scale … the gate stays fail-closed
+ per-collection rather than a blanket size rule." Softened the section heading to "across the tested
4–16-doc range". Added a regression guard test (`toMatch(/NOT true scale/i)` + `4/8/16 docs`).

### Double-print "STAY — STAY —" (cross-val INFO) → FIXED
`renderM6Audit` now strips the leading verdict token from `gate.reason` before prepending the bold
verdict. Guard test: `not.toMatch(/STAY\s+—\s+STAY\s+—/u)`.

### F3 / redundant import (LOW/INFO) → import fixed; recall constants accepted
Removed the redundant aliased `fileURLToPath` re-import in `main()`. The hardcoded v7-M7 recall
constants (0.3667/0.7167) match the source audit exactly and carry a source comment — accepted as-is
(parsing the machine-readable line is a nice-to-have, non-blocking).

### DoD command phrasing (PRODUCTION_SAFE LOW) — accepted, noted
The plan's T2.x DoD cites `test v8-m6` (contract config, runs only the 6 unit tests); the 8 boundary
tests run under `test:integration`. Both pass. Noted for the implementation summary; the wiring-triad
proof is invoked via `test:integration`. Not a code defect.

### Real-`routeStrategy` caller (PRODUCTION_SAFE LOW) — deferred to M8 by design
The boundary harness mirrors `routeStrategy` (ADR-M6-3: prove mechanics without a src diff). Wiring the
gate into the real `routeStrategy` + its integration test is the RELAX action, correctly deferred to M8.

## Handoff decision

**READY_TO_MERGE.** The decision (STAY) and the code are sound + honest; the one HIGH honesty gap (F1)
was a 1-line reproducible renderer fix, now closed with a regression guard. Zero production behavior
change (STAY invariant git-verified). The RELAX mechanics are proven wireable, metered, and fail-closed.
