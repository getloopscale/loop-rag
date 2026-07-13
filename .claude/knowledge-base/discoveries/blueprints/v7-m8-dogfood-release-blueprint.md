# Blueprint — ROADMAP-v7 M8: live dogfood + north-star proof + release

## Research question

Does the v7 spine (M0-M7) meet the north-star — **router-auto-selected `global_sensemaking` recall > the v6
0.37 baseline, with zero `local_fact`/`multi_hop` regression** — proven by a live dogfood run, and is the spine
ready to release (develop→main PR + semver tag, Rule-4 human-gated)?

## Findings from the accumulated evidence

- **The north-star is essentially met by the router (M1/M2):** the router auto-selects `strategy:'global'` for
  `global_sensemaking` queries and preserves the explicit-global recall — **router gs recall 0.60 (M1) / 0.60
  (M2) > the v6 0.37 baseline**, with NO `local_fact`/`multi_hop` regression (router preserves them). So the
  auto-selected gs recall clears the north-star floor.
- **Honest tension (M7):** always-vector is even stronger (gs 0.7167 > router 0.60) on this small corpus, so
  M7's posture is STAY-opt-in (the router does not beat vector here). M8's north-star reading must state this:
  the north-star (auto-selected gs > 0.37) is MET, but vector dominates on this corpus, so the router stays
  opt-in — the improvement is attributable to the ROUTER auto-selecting global (not to recall-quality M3/M4,
  which gated NO-GO, nor hierarchical reports M4). M6 shipped the per-collection extractor lever.
- **The spine (M0-M7):** router skeleton (M0) → accuracy harness (M1) → classifier upgrade (M2) → recall
  taxonomy/gleaning gated (M3) → hierarchical communities gated (M4) → fallback observability + decision trace
  + counters SHIPPED (M5) → per-collection extractor selection GO (M6) → posture gate STAY (M7). The
  observability (M5) + per-collection selector (M6) are the shippable production value; the recall arc (M3/M4)
  honestly gated; the posture (M7) honestly stays opt-in.

## The dogfood + release

M8 (a) runs a live dogfood that records the auto-selected `global_sensemaking` recall (> 0.37) with the router
driving the selection + zero lf/mh regression + the satellite guardrails (router misclassification rate low —
M1's classifier accuracy; cost under the v6 ceiling), writing a dated evidence file; (b) states the north-star
reading HONESTLY (Rule 3 — the improvement attributed with measured deltas; the vector-dominates caveat +
STAY posture stated, not hidden); (c) runs `/review` = READY_TO_MERGE on the v7 spine; (d) releases via a
develop→main PR + semver tag (Rule-4 human-gated — the gate opens the PR + pauses for the human).

## ADRs

- **ADR-M8-1 — the north-star proof is the router auto-selected gs recall > 0.37 (measured live), attributed honestly.** *Rejected:* claiming the router BEATS vector (M7 refutes it on this corpus); hiding the vector-dominates caveat (Rule 3).
- **ADR-M8-2 — the tri-surface (API/SDK/MCP) dogfood proves the north-star at the edge; where a surface is not exercised live, state it honestly (no fabricated surface claim).** *Rejected:* claiming a surface was dogfooded without evidence.
- **ADR-M8-3 — the release is Rule-4 human-gated: the gate opens the develop→main PR + pauses; the checkbox flips post-merge.** *Rejected:* auto-merging (Rule 4).
- **ADR-M8-4 — the honest v7 outcome: the SHIPPED value is the router + observability (M5) + per-collection selector (M6); the recall arc (M3/M4) + posture (M7) are honest gated/stay outcomes.** *Rejected:* overselling the recall arc.

## Coverage corners

- **Integration tests** — a live dogfood recording the router auto-selected gs recall > 0.37 + zero lf/mh regression + the guardrails, gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses the router retriever, the eval harness, the M1 classifier-accuracy harness, the corpus/gold, the M7 audit.
- **Tools** — the north-star dogfood measurement; the honest reading; `/review`; `/release`.
- **Techniques** — north-star proof; honest attribution; human-gated release.

## Key evidence citations

- The router auto-selected recall: `.claude/knowledge-base/dogfood/evidence/v7-m1-router-baseline-2026-07-12.md` (router gs 0.60 > 0.37).
- The classifier accuracy (guardrail): `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md` (0.8571).
- The posture caveat: `.claude/knowledge-base/audits/v7-m7-posture-gate-2026-07-12.md` (STAY; vector dominates).
- The v6 baseline: `[[project-graphrag-v6-roadmap]]` (GQSR 0.3667, released v0.0.0-rc.73).
