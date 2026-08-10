# ADR 0006 — ROADMAP-v8 corpus-scale global-sensemaking verdict: CONDITIONAL GO

**Status:** Accepted (2026-07-14) — Superseded by [ADR 0009](./0009-graphrag-excision-carrying-cost.md) (2026-07-26)
**Milestone:** ROADMAP-v8 M3 (the explicit fork the roadmap branches on)
**Deciders:** theo-rag maintainers (verdict subject to owner override at PR review)
**Consolidates:** M1 (`v8-m1-hypothesis-2026-07-14.md`) + M2 (`v8-m2-scale-law-2026-07-14.md`)

## Context

ROADMAP-v8 asked the question v5→v7 kept deferring: **does GraphRAG global-sensemaking beat vector retrieval at
corpus SCALE?** M1 ran the hypothesis test on a bounded scale corpus; M2 ran the scale-law sweep (advantage vs
corpus size). This ADR is the decision the roadmap forks M4-M6 on. Per `ROADMAP-v8.md § M3` risk 2
(confirmation bias — the whole v5→v8 arc built the global machinery, so the pull is toward GO), the
**disconfirming evidence is stated FIRST**, before any confirming signal, so the verdict is evidence-faithful
and not GO-by-default (Unbreakable Rule 3).

## Disconfirming evidence

Stated first, deliberately. Any one of these is a reason the confirming signal below must NOT be read as "global
beats vector, ship it":

1. **The metric is a gold-free PROXY, not answer quality.** M1/M2 measure `community-hit` — the fraction of
   `global_sensemaking` cases whose retrieval returned a community-report-tagged chunk. That is a
   *retrieval-surface* signal: it says a community report was *reachable*, NOT that the final answer was better.
   Recall on open-ended global questions is unmeasurable without graded gold, which is why the proxy exists —
   but a win on the proxy is a hypothesis-supporting signal, never proof of a production answer-quality win.
2. **On the answer-shaped metric, vector still WINS.** v7-M7 measured `recall_at_k` (an answer-shaped metric) and
   found vector `global` **0.7167** > router-global **0.3667** on the small corpus. M1/M2's community-hit is a
   *different* quantity; M2 does NOT overturn v7's recall_at_k finding. On the metric that most resembles answer
   quality, the disconfirming result stands.
3. **The corpus is still small (4–16 docs), not "scale".** The GraphRAG paper's claim concerns hundreds–to–
   thousands of documents, where no top-k window covers the corpus. M2 tested 4/8/16. The measured trend is real
   *within that range*, but extrapolating it to true scale is unwarranted on 3 points.
4. **The router is unreliable.** M1's classifier accuracy is **50.0%** — a coin-flip on which strategy to route
   to. A production posture that leans on router-selected global inherits that unreliability.
5. **3 points cannot fix a functional form.** M2's R²=0.832 log-linear fit is a good fit for 3 points but cannot
   discriminate ln vs linear vs saturating; and the N=4 point is noisy (±0.205). "Monotonically increasing
   within 4→16" is supported; "grows with N at any scale" is not.
6. **The M1 factoid "no regression" guard is VACUOUS.** M1 reports `local_fact` / `multi_hop` "not regressed",
   but BOTH router and vector score **0.00±0.00** on those strata — "no regression from a floor of zero" is
   trivially true and proves NOTHING about whether global harms factoid retrieval at scale. It also hints at a
   gold-coverage gap on the factoid strata of the bounded corpus. The regression guard that a GO is supposed to
   clear is, on this evidence, not actually exercised — a real hole the CONDITIONAL verdict must carry.
7. **The M1 headline is near-margin, not clean.** M1's 0.38±0.27 at n=3 has a std ≈ 71% of the mean; the lower
   band (~0.11) barely clears the pre-declared 0.10 GO margin. M1 ALONE is a marginal GO-lean; the direction is
   rescued by M2's monotone 4→8→16 trend, not by M1's headline. The verdict rests on the M1+M2 *conjunction*,
   never M1 in isolation.

## Confirming evidence

Only after the disconfirming evidence — the real, reproducible signal that justifies NOT declaring NO-GO:

1. **M1 (hypothesis test):** on the bounded scale corpus, router-auto-selected `global_sensemaking` community-hit
   **0.38±0.27** over 3/3 real runs vs always-vector **0.00**. GO-leaning but MARGINAL in isolation (lower band
   ~0.11 barely clears the 0.10 margin — Disconfirming #7) and its factoid-regression guard is vacuous
   (Disconfirming #6); M1 counts here ONLY in conjunction with M2's trend, not on its own. Evidence:
   `v8-m1-hypothesis-2026-07-14.md`.
2. **M2 (scale-law):** the router-global-minus-vector community-hit advantage is **positive at every measured
   size and increases across all 3 measured sizes** — 0.241±0.205 (N=4) → 0.259±0.094 (N=8) → 0.407±0.094
   (N=16); log-linear fit `advantage = 0.1202·ln(size) + 0.0525`, R²=0.832; crossover threshold **T = none**
   (global already ahead across the whole tested range). This is the FIRST v5→v8 measurement where scale moves
   the needle in global's favor rather than vector's. Evidence: `v8-m2-scale-law-2026-07-14.md`.

The signal is real, consistent across two independent milestones, reproducible (committed corpus + curve
artifact), and directionally what the GraphRAG claim predicts — on the proxy.

## Decision

**CONDITIONAL GO.**

Take the thin-productionization path (M4-M6) because the proxy signal is real, consistent, and grows with scale
across the tested range — but treat the CORE question ("does global beat vector on ANSWER QUALITY at TRUE
scale?") as **INCONCLUSIVE** on the current evidence. Concretely:

- **GO on the thin path (M4-M6 build), because these are valuable REGARDLESS of the final answer-quality
  verdict:** M4 bounds the corpus-scale extraction cost + wall-clock (needed for any global path at scale); M5
  revisits community-report quality (hierarchical) at scale; M6 builds the posture-relax GATE.
- **The posture relax (M6) stays FAIL-CLOSED, PER-COLLECTION, and CORPUS-SIZE / measured-advantage-GATED — never
  a blanket global default.** This honors `ROADMAP-v8 § Explicitly out of scope` ("flipping `strategy:'global'`
  to a hard default") and `§ Hard constraints` (fail-closed routing).
- **The v8 north-star (M8) MUST validate on an ANSWER-QUALITY metric at a LARGER corpus before any relax fires
  in production.** The proxy got us to CONDITIONAL GO; only an answer-quality measurement at scale can upgrade
  it to a clean GO (or falsify it).

### Thin-productionization scope (the GO branch — one page)

| Milestone | On CONDITIONAL GO | Bound / gate |
|---|---|---|
| **M4** — ingest throughput + cost | Measure + bound extraction cost per 1k chunks + community-build wall-clock at scale; keep LLM extraction opt-in, sha-cached, cost-ceilinged fail-closed (v6/v7 posture). | A declared cost ceiling + wall-clock budget; exceeding it fails closed. |
| **M5** — community-report quality at scale | Revisit hierarchical community reports at the larger corpus; measure whether report quality (not just hit-rate) improves with the deeper hierarchy. NOTE: M5 is MORE GO-branch-contingent than M4/M6 (it re-opens a v7-M4 NO-GO on the strength of the global signal); if M8 later falsifies the core question, M5's value collapses first. | Statistical rigor: mean±std over ≥3 runs; a NO-GO on hierarchical is a valid outcome. |
| **M6** — posture RELAX (the gate) | Build the per-collection relax condition: for a given collection, auto-select global by default ONLY when a measured per-collection signal (corpus size ≥ a threshold AND a measured community-hit advantage over vector) holds; otherwise stay vector. | **Fail-closed:** absent the per-collection signal, the default is unchanged (vector). Never a blanket flip. |

### The M6 relax gate condition (exact)

The production default for a collection MAY relax to `strategy:'global'` **iff** ALL hold: (a) the collection's
corpus size ≥ the M2-informed threshold (to be finalized in M6 against a larger sweep — the 4–16 range only
established the trend exists, not the production threshold); AND (b) a measured per-collection community-hit
advantage over vector > a declared margin; AND (c) M8's answer-quality validation at scale did not contradict
the proxy. Absent any of (a)/(b)/(c), the default stays vector (fail-closed). The exact arithmetic of (a)/(b) is
M6's own plan; this ADR records the CONDITION, not the constants.

## Alternatives considered

- **Clean GO — flip the production default to global.** REJECTED. The proxy is not answer quality
  (Disconfirming #1); v7 recall_at_k still favors vector on the answer-shaped metric (Disconfirming #2); 4–16
  docs is not true scale (Disconfirming #3); the router is a coin-flip (Disconfirming #4). Flipping the default
  is explicitly out of scope in `ROADMAP-v8 § Explicitly out of scope`. A clean GO would overclaim.
- **NO-GO / FUNDAMENTAL_RETHINK — de-emphasize global to an opt-in, point at a v9 pivot.** REJECTED. The M1+M2
  proxy signal is real, consistent, reproducible, and the FIRST v5→v8 measurement favoring global with scale.
  Discarding it as noise is not evidence-faithful. The honest gap is "proxy ≠ answer-quality at true scale" — an
  INCONCLUSIVE-on-the-core-question, not a falsification. NO-GO would discard a genuine signal.
- **Pure INCONCLUSIVE — scope only more measurement, build nothing.** REJECTED. M4 (cost bound) and M6
  (per-collection fail-closed gate) are valuable REGARDLESS of the final answer-quality verdict; deferring all of
  them wastes the thin, low-risk productionization the evidence already justifies, and leaves the cost of a
  scale global path unbounded.

## Consequences

- **Enables** M4-M6 as a thin GO-path (annotated into `ROADMAP-v8.md` M4-M6 objectives), and binds M8's
  north-star to an answer-quality metric at larger scale.
- **Constrains** M6 to a fail-closed, per-collection, corpus-size / measured-advantage-gated relax — never a
  blanket global default. The production `strategy:'global'` default stays UNCHANGED until (a)+(b)+(c) hold.
- **Revisability:** this verdict is CONDITIONAL by construction. If M8's answer-quality measurement at scale
  CONTRADICTS the proxy (vector still wins on answer quality even at scale), the verdict downgrades to NO-GO /
  FUNDAMENTAL_RETHINK and M6's gate never fires in production — a documented, first-class outcome, not a failure.

## References

- M1 hypothesis audit: `.claude/knowledge-base/audits/v8-m1-hypothesis-2026-07-14.md`
- M2 scale-law audit: `.claude/knowledge-base/audits/v8-m2-scale-law-2026-07-14.md`
- Roadmap: `ROADMAP-v8.md § M3` (DoD + risk register), `§ North-star`, `§ Hard constraints`, `§ Explicitly out of scope`
- ADR shape precedent: `.claude/knowledge-base/adrs/0005-model-b-level-2-graduation.md`
