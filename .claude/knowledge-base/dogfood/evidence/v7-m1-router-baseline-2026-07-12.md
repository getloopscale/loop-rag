---
scenario: v7-m1-router-baseline
date: 2026-07-12
operator: v7-m1-router-baseline-driver
outcome: pass
summary: router auto-selected global_sensemaking recall 0.6000 === same-run explicit-global 0.6000 (preservation delta 0.0000); no local_fact/multi_hop regression
---

# ROADMAP-v7 M1 — router auto-selected baseline (real corpus, LLM extractor)

<!-- machine-readable: router_gs=0.6000 explicit_global_gs=0.6000 preservation_delta=0.0000 m4_cross_run_reference=0.3667 -->

The M1 north-star baseline: does the ROUTER (heuristic classifier + M0's global_sensemaking→global
policy) PRESERVE the same-run explicit-global recall WITHOUT regressing local_fact / multi_hop?
Measured live over real Postgres + real OpenAI. Part A (pure classifier accuracy) is recorded in
`tests/unit/eval/router-accuracy.test.ts` (overall 0.7143; global_sensemaking p/r/f1 = 1.00).

> Counts: `evaluated`/`errored` are whole-config health (all 7 cases); the recalls below are
> stratum-scoped. Small-N caveat: 3 global_sensemaking / 2 local_fact / 2 multi_hop gold cases.
> Cross-run note (Rule 3): the SAME pipeline's explicit-global recall was 0.3667 in the M4 run and
> 0.6000 here — the LLM extraction is not perfectly reproducible run-to-run (the graph + communities
> differ slightly), so the honest router delta is measured vs the SAME-RUN explicit-global, NOT vs the
> M4 constant.

## global_sensemaking recall_at_k (the routing-relevant stratum)
- **router (auto-selected):  0.6000**   (evaluated=7, errored=0, cases=7)
- explicit strategy:'global' (same run): 0.6000   (M4 cross-run reference: 0.3667)
- vector (default):           0.0000
- **PRESERVATION delta (router − same-run explicit-global): 0.0000**

## Regression floor — router vs vector on the non-global strata
- local_fact:  router 0.0000 vs vector 0.0000
- multi_hop:   router 0.0000 vs vector 0.0000

## Honest reading (Rule 3)
- **The router PRESERVES the explicit-global recall exactly** (router 0.6000 === same-run explicit-global
  0.6000, delta 0.0000): auto-selection loses NOTHING because the heuristic classifies all 3
  global_sensemaking gold questions correctly (part A recall 1.00). This is the M1 win — the router is a
  safe drop-in for the explicit strategy on this corpus.
- **No regression** on local_fact / multi_hop (router === vector on both = 0.0000): the heuristic
  misclassifies multi_hop (part A recall 0.00) but M0 routes both multi_hop AND local_fact to vector, so the
  misclassification never causes a routing regression. Multi_hop DISCRIMINATION is the M2 target.
- The M4-vs-this-run explicit-global variance (0.3667 vs 0.6000) is reported, not hidden — it is
  LLM-extraction run-to-run noise, NOT a router effect (M2/M3 tighten it).

## Baselines for M2 (the numbers to beat / hold)
- Classification accuracy: overall **0.7143** — global_sensemaking **1.00**, local_fact recall 1.00
  (precision 0.50), multi_hop **0.00** (the M2 classifier-upgrade target).
- Auto-selected global recall: **preserves** the explicit-global path (delta 0.0000) — the floor M2 must hold.
- Regression floor: local_fact / multi_hop router === vector (no loss) — M2 must not break this.
