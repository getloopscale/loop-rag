# Review: v8-m1-hypothesis-test

**Date:** 2026-07-14 · **Reviewer:** independent adversarial fresh-eyes agent
**Commits reviewed:** 6f32fab, cb2ddf8, 5692511, 73cd4ec (+ fix commits 2c3d890, c7bb42a)
**Initial verdict:** NEEDS_FIXES → **after fixes + corrected re-run: READY_TO_MERGE**

## Findings + resolution

| ID | Sev | Finding | Resolution |
|---|---|---|---|
| H1 | HIGH | Classifier-accuracy guardrail hardcoded gold=`global_sensemaking` for every query → misleading 43.8%/48. | FIXED (2c3d890): `collectClassifications` measures over unique cases with each case's TRUE stratum as gold. Corrected re-run: **50.0%/16**. |
| M1 | MEDIUM | The `73cd4ec` graph clean-slate had a FALSE root cause (indexes are collection-scoped; runs use fresh collections) + was mis-targeted (`v8-scale-eval-%` doesn't match `v8-m1-run-*`). | FIXED (2c3d890): reverted the graph clean-slate; kept the real document-idempotency + audit-path fixes. Corrected re-run got **3/3 WITHOUT it** → run-2 failure was transient. |
| M2 | MEDIUM | CHANGELOG missing an entry for the audit-path fix. | FIXED (2c3d890): CHANGELOG `[Unreleased]` Fixed entries added. |
| — | INFO | aggregatePerStratum + computeM1Verdict pure + correct; DIP seam; errored-run exclusion + insufficient-runs flag honest; type-enforced routing; backward-compat. | No action — verified correct. |

## Corrected real-run evidence (3/3 rigorous)

| stratum | metric | router | vector |
|---|---|---|---|
| global_sensemaking | community-hit | 0.38±0.27 | 0.00±0.00 |
| local_fact / multi_hop | recall@k | 0.00±0.00 | 0.00±0.00 |

**VERDICT: GO** (honestly qualified: 50.0% classifier accuracy, vacuous factoid guard at the V8_MAX_DOCS=10 bound,
community-hit not recall-quality). Classifier accuracy 50.0%/16 (corrected).

## Quality gates
- 883 unit + 205 integration green; typecheck + lint clean; code-quality PASS.
- No secrets; no forbidden trailers; CHANGELOG updated.

## Handoff
READY_TO_MERGE — all review findings addressed + confirmed by the corrected re-run. Proceed to /release.
