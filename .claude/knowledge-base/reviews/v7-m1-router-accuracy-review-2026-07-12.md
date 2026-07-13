# Review: v7-m1-router-accuracy

**Date:** 2026-07-12
**Reviewers (spawned agents):** 1 fresh-eyes (metrics/router/honesty/parsimony/cross-validation, `a16ea25cfe375ceac`)
**Findings:** READY_TO_MERGE (1 INFO — plan path drift, reconciled)
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v7 M1 — router accuracy harness + auto-selected baseline. Plan
`.claude/knowledge-base/plans/v7-m1-router-accuracy-plan.md` (SHIPPABLE 98.4), blueprint
`.claude/knowledge-base/discoveries/blueprints/v7-m1-router-accuracy-blueprint.md`. Commits `e863300…` →
`1850b99` (plan) → `57be28e` (T0.1 classifierMetrics + accuracy) → `5c00424` (T1.1 router retriever + live
harness) → `450fbe0` (TF.1 live baseline + the honest delta fix).

## The result — the baselines M2 must beat/hold

**Part A — classification accuracy** (pure, over the 7 gold strata): overall **0.7143** — `global_sensemaking`
**p/r/f1 = 1.00** (perfect on the only routing-relevant class), `local_fact` recall 1.00 (precision 0.50),
`multi_hop` **0.00** (both misclassified → the M2 classifier-upgrade target).

**Part B — auto-selected recall** (live, real PG + real OpenAI): the router **preserves the same-run
explicit-`strategy:'global'` recall exactly** — router 0.6000 === explicit-global 0.6000, **preservation
delta 0.0000** — with **no `local_fact`/`multi_hop` regression** (router === vector on both). The heuristic
router is a safe drop-in on this corpus.

## The honesty fix (Rule 3) — the load-bearing review dimension

The driver initially computed the delta against a HARDCODED 0.3667 (the M4 run's number) — a CROSS-RUN
comparison that made the router look like a +0.2333 improvement when it actually just preserves the explicit
path (the LLM graph varies run-to-run: 0.37 in M4, 0.60 here). This was caught + fixed: the delta is now
`routerGs − gs('global')` (the SAME-RUN explicit-global), and the M4 0.3667 survives ONLY as a labeled
`m4_cross_run_reference` (never an arithmetic operand). The reviewer independently verified: the fix is
genuine; no residual cross-run comparison masquerades as a router delta; the evidence discloses the
0.3667-vs-0.6000 variance as LLM-extraction noise rather than hiding it or claiming a router gain.

## Cross-validation — clean

All tasks (T0.1, T1.1, TF.1) + Coverage Matrix 4/4 implemented (verified file:line). Parsimony (ADR-M1-2)
holds: `runGlobalGate` is UNCHANGED (the harness composes its own configs via the shipped `createLiveConfig`
+ `runEvaluation`). The live seed uses the LLM extractor (not heuristic), reports-once-at-end, gated on
`LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`; the router is built with the real M0 `createHeuristicQueryClassifier`
(not a rigged stub).

## Findings → resolutions

| Sev | Finding | Resolution |
|---|---|---|
| — (load-bearing) | initial delta was cross-run (vs the M4 0.3667 constant) → misleading +0.2333 | `450fbe0` — delta now same-run (`routerGs − gs('global')`); M4 constant only a labeled reference; evidence corrected. **Re-verified genuinely honest.** |
| INFO | plan named the accuracy test `tests/eval/…`; shipped at `tests/unit/eval/…` (so it runs in the default `pnpm test`) | plan Baseline Context reconciled with a note. |

## Verified invariants (against the real code)

- `classifierMetrics` math correct (TP/FP/FN counting, precision/recall/F1, safe-ratio 0-on-zero-denominator).
- The router retriever mirrors M0's policy (global_sensemaking → global, else vector) + fails soft to vector on a classifier error (never throws); 3 unit tests prove dispatch + fail-soft.
- **Interpretation sound:** a multi_hop misclassification lands at the same sub-retriever (vector) as a correct multi_hop → no routing regression, confirmed against the dispatch code. Multi_hop discrimination is correctly flagged as M2's target, not an M1 defect.

## Evidence (100% functional)

- Unit: `classifier-metrics.test.ts` 2/2, `router-accuracy.test.ts` 1/1, `router-retriever.test.ts` 3/3.
- Live: `v7-m1-router-baseline.integration.test.ts` 1/1 (real PG + real OpenAI); evidence file records accuracy + router recall + preservation delta + regression floor.
- Core contract suite: 844/844, 0 type errors; typecheck 0; lint clean.

## Handoff decision

**READY_TO_MERGE** — no BLOCKER/HIGH/MEDIUM/LOW; the honest-delta fix is verified genuine. Delivered on
`develop`. Next: **M2 — classifier upgrade to the accuracy target** (raise the multi_hop 0.00 / overall 0.71
with an LLM or hybrid classifier, bounded like the v6 extractor; skip-with-evidence if the heuristic already
suffices for routing — note that on THIS corpus the router already preserves the global recall, so M2's
value is multi_hop discrimination, which M1's baseline pins as the target).

## Spawned agents (audit trail)

- `a16ea25cfe375ceac` — M1 metrics/router/honesty/parsimony/cross-validation review (READY_TO_MERGE).
