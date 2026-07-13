# Review: v7-m6-per-collection-extractor

**Date:** 2026-07-12
**Reviewer:** independent fresh-eyes agent (adversarial)
**Verdict:** READY_TO_MERGE
**Findings:** 0 BLOCKER, 0 HIGH, 0 MEDIUM, 2 INFO (non-blocking)

## Outcome

ROADMAP-v7 M6 (per-collection auto-extractor selection) is an **honest GO**: the richness signal correctly
predicts where the LLM extractor pays off. A live 2-collection experiment (real PG + real OpenAI, ~40 min)
measured, on a dense computing-history corpus (coll-a) and a sparse generic-prose corpus (coll-b): signal
**10.375** (dense) vs **0.0** (sparse); the LLM-extracted graph (43 typed entities) beats the heuristic-
extracted graph (0 typed entities) on coll-a's `global_sensemaking` recall (**0.5333 > 0.2167**); extraction
cost LLM **16 calls** vs heuristic **0**; the selector picks `llm` on coll-a and `heuristic` on coll-b;
`signal_prediction_correct=true`. Unlike M3/M4 (which compared retrieval strategies), M6 compares the two
EXTRACTORS feeding the global path, and the LLM extractor clearly wins — a legitimate GO.

## DoD verification (all 4 met)

| DoD | Status | Evidence |
|---|---|---|
| A per-collection signal drives extractor selection (LLM where rich, heuristic where not) | ✅ | `selectExtractor(signal, threshold)` + richness signal (typed density 5.375 + 5 L0 communities); pick_a=llm, pick_b=heuristic |
| Live experiment on ≥2 contrasting collections; picks LLM where it improves recall, heuristic where not (a wrong pick reported) | ✅ | dense coll-a (LLM 0.5333 > heuristic 0.2167 → pick LLM) vs sparse coll-b (signal 0 → pick heuristic); `signal_prediction_correct` is a genuine conjunction that would report `false` on an LLM loss (+ `outcome: partial` else-branch) |
| Extraction cost drops on heuristic-selected collections; metered; no recall loss where heuristic chosen | ✅ | heuristic extraction = 0 LLM calls vs 16 (spy-metered); heuristic chosen on coll-b where signal=0 says no rich graph forms (no recall to lose) |
| Wiring triad: caller + live integration test proving the selection + cost/recall metrics | ✅ | the selector (caller) + the 1/1-green live test + recorded signal/recall/cost |

## Anti-pattern check (the M3 BLOCKER) — ABSENT

grep for result literals (10.375/0.5333/0.2167/5.1875/43/16) in the test → ZERO hits. Every evidence field is
interpolated (`${fmt(sigA.value)}`, `${fmt(recallLlmA)}`, `${costLlmCalls}`, `${signalPredictionCorrect}`);
the assertions validate interpolated structure (`toContain(\`signal_a=${fmt(...)}\`)`, `toMatch(/pick_a=(llm|heuristic)/)`),
not stale numbers. The M3 lesson was applied.

## Design soundness (verified by the reviewer)

- **Fair same-corpus comparison:** the LLM-graph (0.5333) and heuristic-graph (0.2167) recalls are on the SAME
  dense corpus (same doc IDs) via a SEQUENTIAL `truncateAll()` between seeds — the correct isolation given the
  unscoped eval. The sparse coll-b is seeded WITHOUT embeddings → its communities are invisible to the global
  retriever → no pollution of coll-a's recall.
- **Cost spy sound:** the extraction spy wraps ONLY the extractor's provider; the report stage uses a SEPARATE
  un-spied provider; the extraction count is snapshotted BEFORE reports → report calls never inflate the
  extraction cost. cost_llm=16 is genuine; heuristic=0 asserted.
- **Arithmetic consistent:** 43/8=5.375; 5.375+5=10.375; threshold=(10.375+0)/2=5.1875.
- **`signal_prediction_correct` genuine conjunction:** true iff signalA>signalB AND pickA='llm' AND recallLlmA>recallHeuristicA — would honestly report false on an LLM loss.

## Scope

M6 ships the selector + the experiment; it does NOT flip the production extractor default (ADR-M6-5, deferred
to M7's posture gate). `git show 9d2b601 --stat` = evidence + CHANGELOG only; the Phase-1/2 commits add the
selector + tests + the integration test — no production wiring change.

## Quality gates

- `pnpm --filter @usetheo/rag typecheck` = 0; lint clean; selector unit tests 5/5; the live integration test 1/1 (~40 min real PG + real OpenAI).

## Findings (non-blocking)

- **INFO** — evidence `date: 2026-07-12` while the commit is dated 2026-07-13 (cosmetic; matches the plan's declared date).
- **INFO** — the `signal_prediction_correct` expression is slightly redundant (reduces to a plain AND); correct, no change needed.

## Spawned agents (audit trail)
- Implementation subagent (Phase 2 experiment test build).
- Independent fresh-eyes reviewer (adversarial; verified the anti-pattern absence, the conjunction, the design, arithmetic, cost spy, scope).

## Handoff decision
READY_TO_MERGE — close M6 (checkbox flip + roadmap-run) and advance to M7.
