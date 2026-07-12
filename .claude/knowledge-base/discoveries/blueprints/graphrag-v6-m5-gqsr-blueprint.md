# Blueprint — ROADMAP-v6 M5: GQSR proof (0 → >0) on the real corpus (north-star payoff)

## Research question

Does global-sensemaking (`strategy:'global'`) reach **GQSR > 0** on the real M3 corpus with the LLM
extractor, and is that a genuine improvement over the heuristic extractor on the **same** corpus? Document
the honest delta + the `strategy:'global'` default-posture recommendation.

## Decisive prior finding (probe, 2026-07-12) — the honest reframing

A cheap probe (heuristic extraction + deterministic Louvain over the real corpus, NO LLM) recorded:

| Extractor | entities | typed entities | communities | level-0 communities |
|---|---|---|---|---|
| **heuristic** | 41 | **0** | 10 | **4** |
| **LLM** (M4) | 38 | **38** | 11 | 4 |

**The heuristic ALSO forms communities over the entity-rich real corpus** (it catches capitalized tokens:
Turing, von Neumann, ENIAC…). This is different from the v5 M2 NO-GO, where the heuristic failed on
*single-sentence thematic prose with no capitalized entities*. So the naive M5 hypothesis — "the heuristic
records GQSR = 0" — is **corpus-specific and must be MEASURED, not assumed** (Rule 3). The LLM extractor's
real differentiator over an entity-rich corpus is **community/report QUALITY** (typed entities + described
relationships → more coherent communities → reports that cosine-match global queries), measured by the
gate `global_sensemaking` recall — NOT binary community formation.

## Finding: reuse the M4 gate driver, parameterized by extractor

The GQSR/gate machinery is shipped (`runGlobalGate`, `computeGateVerdict`, `computeGqsr`, the global
retriever's `community_id` accept signal). M5 runs the **same** gate/GQSR over the real corpus with the
**heuristic** extractor to obtain `recall_heuristic` / `GQSR_heuristic`, and reports the honest delta vs the
LLM (`recall_llm = 0.3667` from M4). GQSR (dogfood north-star) and the gate `global_sensemaking` recall
share the same provably-non-fallback `community_id` signal, so the gate recall is a faithful GQSR proxy.

## ADRs

- **ADR-M5-1 — measure the heuristic contrast, do not assume GQSR_heuristic = 0.** The probe proves the
  heuristic forms communities over the entity-rich corpus. *Rejected:* asserting the DoD's "heuristic
  records GQSR = 0" without measuring (would be a rigged/dishonest result — Rule 3). The honest deliverable
  is the measured delta, whatever it is.
- **ADR-M5-2 — reuse the M4 gate driver, parameterized by extractor (Rule 9).** *Rejected:* a new bespoke
  GQSR harness (the gate recall IS the GQSR proxy via the shared `community_id` signal); a stub run (a stub
  cosine is meaningless — the v5 M2 discipline).
- **ADR-M5-3 — GQSR proof = the LLM run reaching recall/GQSR > 0 (M4 gave 0.37 > 0), plus the honest
  heuristic delta.** If `recall_heuristic < recall_llm`, the LLM's community-quality edge is the v6 payoff;
  if `recall_heuristic = 0`, the clean "0→>0 needs the LLM" story holds; if `recall_heuristic ≈ recall_llm`,
  the honest finding is "entity-richness, not the extractor, drives global-sensemaking here" — all three are
  valid, honestly-reported outcomes.
- **ADR-M5-4 — cost guardrail is a hard gate.** `cost_per_1k_chunks` reported alongside; the number is
  recorded honestly, never traded to hit a GQSR target. The heuristic run's extraction is 0-LLM (cheaper);
  the LLM run's cost was metered in M0-M2.

## Coverage corners

- **Integration tests** — the M5 experiment is a live integration test (real PG + real OpenAI) mirroring the
  M4 gate driver with the heuristic extractor; gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses `runGlobalGate`, `computeGateVerdict`, `computeGqsr`, the retrievers,
  both extractors, the M3 corpus/gold.
- **Tools** — the gate recall as the GQSR proxy; `computeGqsr` + `costPer1kChunks` for the dogfood framing.
- **Techniques** — LLM-vs-heuristic contrast on the same corpus; provably-non-fallback `community_id` accept;
  deterministic Louvain (seed '42'); honest delta reporting (Rule 3).

## Key evidence citations

- M4 LLM gate result (recall 0.37, GO): `.claude/knowledge-base/audits/graphrag-v6-m4-gate-2026-07-12.md`.
- The M4 gate driver (the template): `packages/core/tests/integration/eval/graphrag-v6-m4-gate.integration.test.ts`.
- GQSR machinery: `packages/api/dogfood/_helpers/gqsr.ts` (`computeGqsr`, `costPer1kChunks`).
- The s018 GQSR accept signal (`community_id`-tagged, provably-non-fallback): `packages/api/dogfood/scenarios/s018-real-global-sensemaking/scenario.ts:100-109`.
- The probe finding (heuristic forms 4 level-0 communities over the real corpus): recorded in this blueprint.
