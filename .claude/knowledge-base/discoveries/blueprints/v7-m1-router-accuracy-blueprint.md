# Blueprint — ROADMAP-v7 M1: router accuracy harness + auto-selected baseline

## Research question

What is the heuristic router's per-class classification accuracy on the gold strata, and what
`global_sensemaking` recall does ROUTER-auto-selection reach (vs the v6 explicit `strategy:'global'` = 0.37)
with no `local_fact`/`multi_hop` regression? Record both as the baselines M2+ must beat / hold.

## Finding: two harnesses, both reuse shipped machinery

### Part A — classification accuracy (pure, no infra)

The heuristic classifier (`createHeuristicQueryClassifier`, M0) is imported directly in core; the gold
labels are in `packages/core/eval/datasets/graphrag-v6-real.json` (7 cases: 3 global_sensemaking, 2
local_fact, 2 multi_hop, each with a `stratum`). Part A: `classify(case.question)` → compare to
`case.stratum` → per-class precision/recall/F1 + overall accuracy. **No existing classifier-accuracy
helper** (`eval/metrics.ts` has only IR metrics: recall@k/mrr/ndcg) → author a small reusable
`classifierMetrics(pairs)` in core (Rule 9: new because none exists; reusable by M2's re-measure).

### Part B — auto-selected recall (live, mirrors M4)

Reuse `createLiveConfig` + `runEvaluation` (both shipped, `matchOn: 'document_id'`) WITHOUT modifying the
shipped `runGlobalGate` (parsimony — the M1 harness composes its own configs). A new
`createRouterRetriever(classifier, subRetrievers)` reads `params.query`, classifies it, and dispatches
(global_sensemaking → the global sub-retriever; else the default vector sub-retriever — mirroring M0's
policy). The M1 live harness (mirrors the M4 gate driver: seed the real corpus with the LLM extractor →
detect → report) runs `runEvaluation(dataset, [router config, explicit-global config, vector config])` and
records the router's per-stratum recall vs the explicit-global 0.37 (M4) + the local_fact/multi_hop floor.

### Load-bearing facts (file:line, verified)

| Piece | Location | Role for M1 |
|---|---|---|
| `createLiveConfig(retriever, k, name)` | `packages/core/eval/run-live.ts:36-41` | wraps a retriever into an `EvalConfig` (`retrieve(question)` → `retriever.retrieve({query, top_k})`) — reused as-is |
| `runEvaluation(dataset, configs, deps)` | `packages/core/src/domain/eval/evaluator.ts:144-155` | scores each config; auto-computes `by_stratum.recall_at_k` (`:85-124`) — reused as-is |
| `RetrieveParams` carries `query` + `strategy` | `packages/core/src/contract/retrieval/retrieve-params.ts:19-40` | the router retriever reads `params.query` to classify |
| `Retriever` interface | `packages/core/src/domain/retrievers/types.ts:24-28` | `retrieve(params): Promise<ScoredChunk[]>` — the router retriever implements it |
| `createHeuristicQueryClassifier` | `packages/core/src/domain/query-classifier/heuristic-query-classifier.ts:74-85` | the M0 classifier, importable in core |
| gold strata | `packages/core/eval/datasets/graphrag-v6-real.json` | 7 cases (3 gs / 2 lf / 2 mh) — part A ground truth |
| M4 gate driver (the live template) | `packages/core/tests/integration/eval/graphrag-v6-m4-gate.integration.test.ts:71-179` | seed→extract→detect→report→eval→audit; part B mirrors it |
| IR metrics (no classifier accuracy) | `packages/core/src/domain/eval/metrics.ts` | recall@k/mrr/ndcg only → part A authors `classifierMetrics` |

## ADRs

- **ADR-M1-1 — author a reusable `classifierMetrics` in core (no prior art).** *Rejected:* inline one-off
  accuracy math in the test (M2 re-measures — a reusable helper avoids duplication); reusing IR `recall@k`
  (wrong metric — that is retrieval recall, not classification recall). Unit-tested.
- **ADR-M1-2 — compose the M1 eval from shipped `createLiveConfig` + `runEvaluation`; do NOT modify
  `runGlobalGate`.** *Rejected:* adding a 4th `router` field to the shipped `GateRetrievers` (touches the M4
  gate's contract for a parallel measurement — unnecessary coupling; Rule 9 says reuse, not mutate).
- **ADR-M1-3 — the router retriever mirrors M0's policy (global_sensemaking → global, else default vector).**
  *Rejected:* a richer per-class policy (that is M1's measurement input, not M1's job — keep the router
  identical to what M0 ships so the baseline reflects reality, not an aspirational policy).
- **ADR-M1-4 — record baselines HONESTLY, whatever they are (Rule 3).** A low heuristic accuracy or a
  router recall below 0.37 is a valid, reported baseline (it is exactly what M2 must fix), never rigged.

## Coverage corners

- **Integration tests** — part A is a pure unit test (classifier over gold); part B is a live integration
  test (real PG + real OpenAI) mirroring the M4 gate, gated on `LOOPKNOWLEDGE_PG_URI` + `OPENAI_API_KEY`.
- **Dependencies** — none new. Reuses `createLiveConfig`, `runEvaluation`, the M0 classifier, the retrievers,
  the M3 corpus/gold.
- **Tools** — `classifierMetrics` (new, part A); `createRouterRetriever` (new eval helper, part B);
  `runEvaluation` by_stratum (recall).
- **Techniques** — per-class precision/recall/F1; router-retriever dispatch; `matchOn: 'document_id'`;
  honest baseline recording (Rule 3).

## Key evidence citations

- Eval config + evaluator: `packages/core/eval/run-live.ts:36-41`; `packages/core/src/domain/eval/evaluator.ts:85-124,144-155`.
- RetrieveParams (query present): `packages/core/src/contract/retrieval/retrieve-params.ts:19-40`.
- M0 classifier: `packages/core/src/domain/query-classifier/heuristic-query-classifier.ts:74-85`.
- Gold strata: `packages/core/eval/datasets/graphrag-v6-real.json` (3 gs / 2 lf / 2 mh).
- Live template: `packages/core/tests/integration/eval/graphrag-v6-m4-gate.integration.test.ts:71-179`.
