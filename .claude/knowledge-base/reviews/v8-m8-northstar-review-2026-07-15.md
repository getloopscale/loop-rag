# Review: v8-M8 north-star proof

**Date:** 2026-07-15
**Reviewers (spawned agents):** 2 (verdict-honesty · cross-validation)
**Verdict:** READY_TO_MERGE

## Agent verdicts

| Agent | Verdict |
|---|---|
| verdict-honesty (adversarial, over/under-claim) | **VERDICT_SOUND** |
| cross-validation (DoD ↔ code ↔ evidence) | **CROSS_VALIDATED** |

No BLOCKER, no HIGH.

## What is SOUND (accepted, evidence-cited)

- **INCONCLUSIVE is the honest verdict.** The evidence is genuinely contradictory across metrics: the M2 gold-free proxy shows global advantage GROWS with scale (slope 0.1202>0, r²=0.832, positive at 4/8/16), but the gold recall_at_k favors vector (0.7167>0.3667), the proxy is coverage-not-quality (M5), and answer-quality-at-scale was never measured. MET would over-claim (ADR 0006 rejects a clean GO); FALSIFIED would be wrong (the proxy does not decline). INCONCLUSIVE is the faithful middle.
- **MET is unreachable from the committed evidence.** MET requires `answerQualityConfirmed && advantagePositive && !goldFavorsVector` (AND-conjoined); `answerQualityConfirmed` comes only from an env flag defaulting false — no artifact sets it. Rule 4 honored: `productionChanged` is true ONLY on MET.
- **No fabricated numbers.** slope/r²/intercept match the M2 curve JSON exactly; recall 0.3667/0.7167 matches v7-M7 verbatim; "advantage positive" is computed (`points.every`), not asserted.
- **Honest framing.** The audit states production UNCHANGED, the N≤16 not-true-scale caveat (the exact overclaim M6 review F1 forced a fix for — M8 carries it from the start), frames INCONCLUSIVE as the highest-value scientific outcome (not spun), and names the v9 answer-quality follow-up. Faithful to ADR 0006 CONDITIONAL GO condition (c).
- **Reproducible.** `eval:v8-m8` re-run produced a byte-identical audit. Tests non-vacuous (5 unit + 3 integration; all three verdict tokens asserted with distinct inputs).

## Findings & remediation

### Review LOW (verdict-honesty) — INCONCLUSIVE reason narrative-vs-state mismatch → FIXED
For the hypothetical input `answerQualityConfirmed=true` + `goldFavorsVector=true` (answer-quality confirms
but gold still favors vector), the INCONCLUSIVE reason string asserted "answer-quality not yet confirmed" —
a latent narrative-vs-state mismatch (not the v8 case, but the exact M5 DEBT-2 lesson). **Remediation:** the
reason now branches on `answerQualityConfirmed` — when confirmed-but-gold-favors-vector it states that
faithfully. Locked with `test_northstar_inconclusive_reason_matches_state_when_answer_quality_confirmed_but_gold_favors_vector`.

### Release step — correctly deferred (LOW/INFO, not a gap)
The develop→main release cut + tag + M8 checkbox flip are the human-gated step (Unbreakable Rule 4). CHANGELOG
stays under `[Unreleased]` (not prematurely promoted). Engineering is release-READY; the human opens/approves
the PR, then the tag + flip happen post-merge.

### Hardcoded v7-M7 recall constants (INFO) — accepted debt (matches source; same as M6 F3).

## Handoff decision

**READY_TO_MERGE.** The north-star INCONCLUSIVE verdict is honest, evidence-backed, computed by a pure
reproducible harness (not hand-tallied), and faithful to ADR 0006. The one actionable LOW (reason
narrative-vs-state) was fixed with a locking test. Only the human-gated release cut remains.
