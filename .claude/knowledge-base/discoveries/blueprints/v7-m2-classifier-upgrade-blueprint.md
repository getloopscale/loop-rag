# Blueprint — ROADMAP-v7 M2: classifier upgrade + routing-policy expansion

## Research question

Does upgrading the classifier (heuristic → LLM) AND expanding the router policy (route each class to its
best retriever) improve per-stratum recall over the M1 baseline (heuristic + global-only policy) on the
real corpus — with no regression?

## Findings from the M2 discover (probes)

### 1. multi_hop is SEMANTIC, not lexical → the LLM classifier is justified (parsimony rung 6)

The heuristic scored multi_hop 0.00 (M1) because the 2 gold multi_hop questions carry NO relational keyword —
the hop is implicit: *"Who developed the first compiler for the commercial computer line that **succeeded**
the ENIAC?"* and *"**Which codebreaker later** worked on the Manchester stored-program machines?"*. Adding
keywords ("succeeded"/"later"/"which X worked on Y") would OVERFIT the 2 examples and false-positive on local
facts. Rung 5 ("better keywords") fails → rung 6 (an LLM classifier that reads the semantic multi-hop
structure) earns its keep. Bounded exactly like the v6 extractor (opt-in, sha-cached per query,
cost-ceilinged, metered; the heuristic stays the fallback).

### 2. The multi_hop accuracy only pays off if the POLICY routes multi_hop somewhere better than the default

M0's policy routes ONLY `global_sensemaking → global`; every other class → the default vector. So a correct
multi_hop classification changes nothing until the policy routes multi_hop to a class-specific retriever. M2
expands the policy: `global_sensemaking → global`, `multi_hop → graph` (entity-linking traversal — v5 M20's
GO), `local_fact → hybrid` (BM25+vector, best for specific factual lookup). The policy change lands in BOTH
the production `routeStrategy` (`packages/api/src/server/providers/query-router.ts`) and the eval router
retriever (`packages/core/eval/router-retriever.ts`).

### 3. The M1/M2 seed does NOT embed chunks → `vector=0.00` is an artifact

Probe (seeded DB): `chunks=8, embeddings=0`. The seed runs extraction + communities + reports but NOT the
embed stage, so the vector retriever has nothing to search → 0.00 on every stratum. This distorts any
per-class routing measurement (local_fact → hybrid/vector can't be fairly measured). M2's baseline seed MUST
run the embed stage so vector/hybrid are fair.

### Per-stratum recall probe (seeded DB, vector=0 artifact noted)

| stratum | graph | vector (artifact) | global |
|---|---|---|---|
| multi_hop | 0.50 | 0.00 | 0.75 |
| local_fact | 1.00 | 0.00 | 1.00 |
| global_sensemaking | 0.00 | 0.00 | 0.60 |

(global dominates on this small entity-rich corpus, BUT the vector=0 artifact means local_fact/multi_hop
routing must be re-measured with a fair vector baseline after the seed fix.)

## Load-bearing facts (file:line)

| Piece | Location | Role for M2 |
|---|---|---|
| `LlmGrader` (LLM port template) | `packages/core/src/domain/graders/llm-grader.ts` + `grader-selection.ts` | the shape the `createLlmQueryClassifier` copies (1 metered LLM call, stub fallback) |
| v6 extractor bounding (cache + ceiling) | `packages/core/src/domain/extraction/llm-graph-extractor.ts` + `graph-token-cap.ts` | the opt-in + sha-cache + cost-ceiling discipline the LLM classifier mirrors |
| production router policy | `packages/api/src/server/providers/query-router.ts` (`routeStrategy`) | expand: class → strategy map (global→global, multi_hop→graph, local_fact→hybrid) |
| eval router retriever | `packages/core/eval/router-retriever.ts` | expand the same policy for the eval |
| embed stage | `packages/core/src/domain/pipeline/` (`embedStage`) | add to the M2 baseline seed so vector/hybrid are fair |
| classifier accuracy harness (M1) | `packages/core/tests/unit/eval/router-accuracy.test.ts` + `classifierMetrics` | re-run over the LLM classifier to prove the accuracy gain |
| M1 baseline (the reference) | `.claude/knowledge-base/dogfood/evidence/v7-m1-router-baseline-2026-07-12.md` | accuracy 0.7143, preservation delta 0.00 — the numbers M2 must beat/hold |

## ADRs

- **ADR-M2-1 — an LLM query classifier (rung 6), NOT more heuristic keywords (rung 5 overfits).** *Rejected:*
  keyword tuning (overfits the 2 semantic multi_hop examples, false-positives on local facts). Bounded like v6.
- **ADR-M2-2 — expand the routing policy (multi_hop→graph, local_fact→hybrid) in BOTH the production router
  and the eval retriever (consistency).** *Rejected:* changing only the eval (the production router would
  diverge — the M0 stream-parity lesson).
- **ADR-M2-3 — fix the M2 baseline seed to embed chunks (fair vector/hybrid).** *Rejected:* measuring against
  the vector=0 artifact (a dishonest baseline, Rule 3).
- **ADR-M2-4 — GATED: build only if the measured per-stratum recall gain is real; a null gain is a valid,
  reported outcome (Rule 3).** The classifier + policy must MOVE recall over the M1 baseline, or the audit
  reports the null result honestly.

## Coverage corners

- **Integration tests** — a live baseline (real PG + OpenAI) measuring the upgraded router vs M1; the LLM
  classifier's accuracy re-measured over the gold strata.
- **Dependencies** — none new. Reuses the LlmProvider, the retrievers, the embed stage, `classifierMetrics`,
  `createRouterRetriever` (extended), the M3 corpus.
- **Tools** — `createLlmQueryClassifier` (new, bounded); the expanded policy; the embed-stage seed fix.
- **Techniques** — semantic classification; per-class routing; sha-cached bounded LLM; honest gated measurement.

## Key evidence citations

- LLM port template: `packages/core/src/domain/graders/llm-grader.ts`.
- v6 bounding: `packages/core/src/domain/extraction/llm-graph-extractor.ts`; `packages/api/src/graph-token-cap.ts`.
- Router policy: `packages/api/src/server/providers/query-router.ts`; `packages/core/eval/router-retriever.ts`.
- M1 baseline: `.claude/knowledge-base/dogfood/evidence/v7-m1-router-baseline-2026-07-12.md`.
- The multi_hop-is-semantic + vector=0-artifact probes: recorded in this blueprint.
