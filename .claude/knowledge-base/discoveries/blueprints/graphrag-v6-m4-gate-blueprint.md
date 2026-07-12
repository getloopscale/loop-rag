# Blueprint — ROADMAP-v6 M4: reopen the global-sensemaking gate (GO/NO-GO) with the LLM extractor

## Research question

Can `strategy:'global'` beat the best of {hybrid+rerank, graph-bounded} on the `global_sensemaking`
stratum when the graph is built by the **LLM extractor** (M0–M2) over the **real M3 corpus** — reopening
the v5 M2 NO-GO? Emit an honest GO or NO-GO.

## Finding: the gate infrastructure already exists — M4 is a driver swap, not new machinery

The entire multi-config gate is shipped from v5 M2 + M3. M4 mirrors the v5 M2 live gate driver, swapping
exactly two inputs: the **extractor** (heuristic → LLM) and the **corpus + dataset** (synthetic stage-1 →
real M3). Per Rule 9 (don't reinvent) + KISS, no new gate mechanism is authored.

### The existing pieces (file:line, verified)

| Piece | Location | Role |
|---|---|---|
| `computeGateVerdict(report, dateLabel)` | `packages/core/src/domain/eval/gate-verdict.ts:34` | GO iff `global.global_sensemaking.recall > max(hybrid_rerank, graph_bounded)` AND no `local_fact` regression AND `multi_hop` ≥ min baseline |
| `runGlobalGate(retrievers, dataset)` | `packages/core/eval/run-graphrag-global-gate.ts:39` | Scores the 3 configs over a dataset via `runEvaluation(..., { matchOn: 'document_id' })`; **accepts a dataset override** (default is stage-1) |
| v5 M2 live gate driver | `packages/core/tests/integration/eval/graphrag-global-gate.integration.test.ts` | The template: seed → extract → detect → reports → 3 retrievers → gate → audit. Uses `createHeuristicExtractor()` + the synthetic `CORPUS` |
| `createLlmGraphExtractor({ llmProvider, maxGleanings, onUsage })` | `packages/core/src/domain/extraction/llm-graph-extractor.ts:48` | M0–M2 LLM extraction (typed entities + described edges + gleaning) |
| `extractStage` → `communitiesStage` → `communityReportsStage` | `packages/core/src/domain/pipeline/stages/` | M0 extract → M0 detect (deterministic Louvain, seed '42') → M1 LLM reports + embeddings |
| `createGlobalRetriever` / `createHybridRetriever` / `createGraphRetriever` | `packages/core/src/domain/retrievers/` | The 3 gate configs; global cosines over `graph_communities.embedding`, tags `metadata.community_id` |
| Real corpus + dataset | `packages/core/eval/datasets/graphrag-v6-real-corpus.json` (8 docs) + `graphrag-v6-real.json` (`{k, corpus, cases}`) | The M3 substrate (gold on document_id) |

### The v5 M2 orchestration to mirror (the driver body)

Per document in the corpus: insert doc + chunk → `extractStage` → `communitiesStage(seed:'42')` →
`communityReportsStage` (real OpenAI). Then build the 3 retrievers with a real embedder and call
`runGlobalGate(retrievers, dataset)` → `computeGateVerdict` → write the audit.

## ADRs

- **ADR-M4-1 — mirror the v5 M2 gate driver, swap extractor + corpus (don't build a new gate).** The gate
  mechanism (`runGlobalGate`, `computeGateVerdict`) is shipped and tested. *Rejected:* a new bespoke gate
  runner (reinvention, Rule 9); a unit-only gate over stubbed retrievers (a stub embedder makes cosine
  meaningless — no honest semantic verdict, the exact v5 M2 discipline).
- **ADR-M4-2 — live-only, real OpenAI + real embeddings + real Postgres.** A stub embedder produces a
  meaningless cosine and an untrustworthy verdict. The gate is gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`
  (`it.skipIf`), exactly like v5 M2. *Rejected:* stub run (dishonest verdict).
- **ADR-M4-3 — NO-GO is a valid, evidence-backed completion (Rule 3).** The gate's job is to PRODUCE a
  verdict, not force a GO. On NO-GO the audit must diagnose WHY (extraction quality vs retrieval vs corpus)
  so v7 has a target, and `strategy:'global'` stays opt-in (fail-closes to vector). *Rejected:* re-tuning
  the corpus/extractor per-run to force a GO (rigging, Rule 3 violation).
- **ADR-M4-4 — cost posture: single-pass extraction acceptable under local throttle; gleaning is the
  quality knob.** Local real-OpenAI is ~120s/call; 8 docs × (1 + maxGleanings) extraction calls + report
  calls is the wall-clock cost. `maxGleanings` is configurable via `LOOPKNOWLEDGE_GRAPH_EXTRACTION_GLEANINGS`;
  the audit records the exact config run so the verdict is reproducible. The M1 sha-cache makes re-runs
  zero-LLM. *Rejected:* forcing high gleaning that times out the run (the verdict never lands).

## Coverage corners

- **Integration tests** — the gate driver IS a live integration test (real PG + real OpenAI), mirroring
  `graphrag-global-gate.integration.test.ts`; gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses the shipped eval harness, pipeline stages, retrievers, extractor.
- **Tools** — `computeGateVerdict` (verdict), `runGlobalGate` (scoring), the M0–M2 stages, the 3 retrievers.
- **Techniques** — mirror-the-driver + input-swap (Rule 9); `matchOn: 'document_id'` gold; deterministic
  Louvain (seed '42'); provably-non-fallback `community_id` accept signal.

## Key evidence citations

- Gate verdict logic: `packages/core/src/domain/eval/gate-verdict.ts:34-54`.
- Dataset-override runner: `packages/core/eval/run-graphrag-global-gate.ts:39-50`.
- v5 M2 driver (the template): `packages/core/tests/integration/eval/graphrag-global-gate.integration.test.ts:40-110`.
- v5 M2 NO-GO audit (what M4 reopens): `.claude/knowledge-base/audits/graphrag-v5-m2-gate-2026-07-12.txt`.
- M3 substrate proof (communities form over the real corpus via unrigged Louvain): `packages/core/tests/integration/eval/real-corpus-substrate.integration.test.ts`.
