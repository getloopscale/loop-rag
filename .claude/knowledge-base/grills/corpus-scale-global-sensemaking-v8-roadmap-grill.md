---
slug: corpus-scale-global-sensemaking-v8-roadmap
date: 2026-07-13
generated_by: strategic-scoping-interview (successor roadmap, not roadmap-init)
questions_answered: 3
status: completed
---

# Roadmap scoping: ROADMAP-v8 — Corpus-scale global-sensemaking

Successor to ROADMAP-v7 (COMPLETE + RELEASED v0.0.0-rc.74). Not `/roadmap-init` (a bare `ROADMAP.md`
already exists + references already cloned) — a strategic scoping interview in the v5/v6/v7 tradition.

## Premise (derived from v7 evidence, not assumed)

Every v5/v6/v7 recall measurement ran on the same ~8-doc entity-rich corpus where vector/hybrid dominate
(v7-M7 STAY: router global 0.3667 < vector 0.7167; v7-M3/M4 recall arc GATED NO-GO). The v7 audits recorded
the single reopen trigger repeatedly: "a LARGER corpus where community reports beat vector for corpus-level
questions." v8 fires that trigger as a hypothesis test.

## The 3 load-bearing strategic decisions (asked via AskUserQuestion, owner-answered)

### Q1 — Corpus source

**Recommended:** a PUBLIC scale dataset (GraphRAG podcast/news ~600 docs, MultiHop-RAG, or a bounded
Wikipedia-domain subset ~300–1000 docs) — reproducible, citable, apples-to-apples with GraphRAG's published
claims. Not LoopScale real data (privacy + non-reproducible) or synthetic-scaled (risk of "rigged to force GO").

**Owner answer:** **Public scale dataset.** → M0 selects + commits a public corpus + a committed global
question set with graded gold. Reproducibility is the central v8 hard constraint.

### Q2 — Scope

**Recommended:** prove-first, productize-thin. M0–M2 build the eval + run the hypothesis test; M3 forks;
GO → thin productionization (ingest cost bound, hierarchical revisit, posture relax); NO-GO → FUNDAMENTAL_RETHINK.
Don't over-invest in scale engineering before the hypothesis is proven.

**Owner answer:** **Prove first, productize thin.** → M0–M2 = the experiment; M3 = the explicit fork; M4–M6
= thin GO-path (or honest NO-GO records); M7–M8 = dogfood + release.

### Q3 — Falsification stance

**Recommended:** yes — v8 is willing to conclude FUNDAMENTAL_RETHINK (de-emphasize global to a documented
opt-in) if scale does not flip the result. Honest science, consistent with v5-v7.

**Owner answer:** **Yes — an honest verdict may kill/de-emphasize global.** → NO-GO at scale is a
first-class, shippable outcome; "no rigged corpus/thresholds" is the load-bearing out-of-scope.

## Derived (from v5-v7 evidence, not separately interviewed)

- **Problem/users:** consuming Agents that ask corpus-level "what are the overarching themes?" questions
  over large collections — the regime GraphRAG targets and looprag has never tested.
- **In scope:** the scale corpus + question set, the global-vs-vector hypothesis test, the scale-law curve,
  the fork, thin productionization (cost bound, hierarchical revisit, per-collection posture relax), scale
  dogfood + observability.
- **Out of scope:** rigging the corpus/thresholds; full horizontal scale-out; replacing Louvain; new
  providers; agentic orchestration; blanket global default.
- **North-star:** router-auto-selected `global_sensemaking` recall > vector at scale (≥ T docs, T from M2),
  zero lf/mh regression — OR an honest falsification → FUNDAMENTAL_RETHINK.

## Outcome

`ROADMAP-v8.md` written (M0–M8, 9 milestones, hypothesis-driven with an explicit GO/NO-GO fork at M3).
SOTA refs reused (graphrag/hipporag/lightrag/r2r/llama-index already cloned). Ready for
`/auto-plan M0` when the owner starts execution.
