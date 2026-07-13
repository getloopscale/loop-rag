# Blueprint — ROADMAP-v7 M7: reopened default-posture gate (evidence-gated relax)

## Research question

With the router (M2) + improved recall (M3/M4) + per-collection selection (M6) in hand, does auto-selected
`strategy:'global'` now beat "always-vector" on the real corpus WITHOUT `local_fact`/`multi_hop` regression —
justifying RELAXING the v6 opt-in posture — or does the posture STAY opt-in (fail-closing to vector)?

## Findings from the accumulated evidence (the decisive input)

- **M2 measured, with FAIR embeddings, that always-vector is a STRONG baseline** (`v7-m2-router-upgrade` evidence):
  per-stratum recall — vector **gs 0.7167 / mh 1.00 / lf (strong)** vs the router_v2 **gs 0.60 / mh 0.50 / lf 1.00**.
  So on this corpus **always-vector BEATS the auto-selected router** on both gs (0.7167 > 0.60) and mh (1.00 > 0.50).
- **M1 measured** (`v7-m1-router-baseline`): the router PRESERVES the same-run explicit-global recall (0.60) with
  no lf/mh regression vs vector — but explicit-global (0.60) itself is below vector (0.7167).
- **M3/M4** confirmed richer extraction + multi-level reports do NOT clear the hybrid/vector ceiling on the
  8-doc corpus. **M6** confirmed the LLM extractor beats the heuristic (extractor choice), but that is a
  cost-quality lever, not a global-beats-vector proof.
- **Therefore the RELAX pre-condition is NOT met on this corpus:** auto-selected global does NOT beat
  always-vector; relaxing the opt-in (surfacing global by default) would REGRESS quality vs the vector default.

## The gate (a live audit, honest verdict)

M7 is a live gate that RE-MEASURES (same-run, fair embeddings) the AUTO-SELECTED router vs ALWAYS-VECTOR per
stratum on the real corpus, then computes the posture verdict from the relax conditions:
- **RELAX** iff router gs recall > vector gs recall AND no lf/mh regression (router >= vector on lf AND mh).
- **STAY-opt-in** otherwise — the posture ceiling holds; the default is NOT flipped; the audit states the next
  reopen trigger (a larger corpus where community reports beat vector for corpus-level questions, OR a
  per-collection signal (M6) identifying collections where global beats vector).
Expected (from M2): **STAY-opt-in** — always-vector beats the router here. Honest (Rule 3): a STAY verdict is a
valid, evidence-backed outcome (the posture ceiling holds), not a failure.

## ADRs

- **ADR-M7-1 — a live same-run router-vs-always-vector gate (not a cross-run comparison).** *Rejected:* relying on M2's cross-run numbers (the LLM graph varies run-to-run — measure fresh same-run, the M1 lesson).
- **ADR-M7-2 — RELAX only if the router beats vector on gs WITH no lf/mh regression; else STAY.** *Rejected:* a blanket default-flip without the measured condition (ROADMAP-v7 out-of-scope #4); flipping on gs-gain alone while regressing lf/mh.
- **ADR-M7-3 — a STAY verdict does NOT flip the production default; it records the next reopen trigger.** *Rejected:* treating STAY as a failure; hiding that vector beats the router on this corpus (Rule 3).
- **ADR-M7-4 — the per-collection condition (M6) frames a future conditional relax (relax only on collections whose richness signal + measured global-beats-vector holds).** *Rejected:* a global relax ignoring per-collection evidence.

## Coverage corners

- **Integration tests** — a live gate (real PG + real OpenAI) measuring the router vs always-vector per stratum + computing the RELAX/STAY verdict, gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses `createRouterRetriever` (M1), the vector retriever, the eval harness, the M3 corpus/gold, the M1/M2/M6 evidence.
- **Tools** — the router-vs-vector per-stratum measurement; the RELAX/STAY verdict logic; the dated audit.
- **Techniques** — same-run fair comparison; evidence-gated posture decision; honest STAY over a forced relax.

## Key evidence citations

- The decisive vector-beats-router data: `.claude/knowledge-base/dogfood/evidence/v7-m2-router-upgrade-2026-07-12.md` (vector gs 0.7167 / mh 1.00 vs router 0.60 / 0.50).
- The router retriever + baseline: `packages/core/eval/router-retriever.ts` (M1) + `.../v7-m1-router-baseline-2026-07-12.md`.
- The per-collection lever: `.claude/knowledge-base/dogfood/evidence/v7-m6-per-collection-extractor-2026-07-12.md`.
