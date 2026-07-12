# Review: graphrag-v5-m2-strategy-global (ROADMAP-v5 M2)

**Date:** 2026-07-12
**Cycle:** cycle-review
**Reviewers (spawned agents):** 2 fresh-eyes (backend/retrieval + eval/gate-integrity)
**Commits under review:** 2b238e1 · 8b23c47 · de06be4 · daaa3a9 + review fix (this commit) on `develop`
**Plan:** `.claude/knowledge-base/plans/graphrag-v5-m2-strategy-global-plan.md` (SHIPPABLE 95.6)
**Gate verdict:** **NO-GO** (valid, evidence-backed) — `knowledge-base/audits/graphrag-v5-m2-gate-2026-07-12.txt`

## Verdict: READY_TO_MERGE

Both reviewers returned READY_TO_MERGE. The gate is honest and the NO-GO is a legitimate,
over-determined, evidence-backed completion (per the DoD, NO-GO is a valid completion). One MEDIUM
(verdict boolean omitted `multi_hop`) fixed; one LOW (no-regression criterion conservative for an
opt-in strategy) documented.

## Scope

M2 of ROADMAP-v5: a new `strategy:'global'` that answers corpus-level global-sensemaking queries from
the M1 community reports (cosine over `graph_communities.embedding`, top-K reports as
source-document-mapped `ScoredChunk`s the existing answer path synthesizes). GATED on a live
global-sensemaking eval. Option A (retriever over reports), not a map-reduce answer flow.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| F1 | MEDIUM (both) | `computeGateVerdict` omitted `multiHopOk` from the verdict boolean (plan said `noRegress = local AND multi_hop`) — traceability divergence, immaterial to the over-determined NO-GO | **FIXED** — verdict now `globalGS > bestGS && localFactOk && multiHopOk`; gate-verdict tests still 4/4 |
| F2 | LOW (both) | local_fact/multi_hop no-regression is conservative for an OPT-IN strategy (global structurally returns 0 there; can never help a GO) | **DOCUMENTED** — plan ADR D6 reconciliation note + the audit already reason it; a future GO re-run may gate on the global stratum only |
| F3 | LOW (backend) | doc-mapping representative chunk = `min(ch.id)` (lexicographic, not semantic) | ACCEPTED — a real chunk id of the representative doc (schema-valid + coherent with document_id); text is the report summary, `index:-1` signals non-positional; no correctness bug |
| F4 | INFO | audit filename/date hardcoded (`2026-07-12`) | noted for the reopen re-run |

## Confirmed correct (both reviewers, positively verified)

- **Gate HONESTY (the key question):** the live gate runs the REAL M0 (extract+detect) + M1 (real
  OpenAI reports+embeddings) + 3 retrievers with real embeddings; the test asserts only
  `['GO','NO-GO']` (does NOT force GO); NO-GO is over-determined by `globalGS 0.00 == bestGS 0.00`.
  The agent explicitly REFUSED a stub-embedder gate (hash cosine meaningless — would rig the
  comparison), documented in code. NO stub-embedder rigging = no workaround.
- **NO-GO reflects corpus/extractor, not a broken retriever:** the retriever's own 6 unit + 3
  integration tests prove the mechanism works end-to-end (cosine≈1 mapped to source doc, workspace
  isolation, fail-closed, typed errors). The audit's distinction is honest + evidence-backed. The
  root cause (heuristic non-LLM extractor forms no communities over single-sentence thematic docs)
  was pre-flagged in the plan Drawbacks table + gate-gaps — not a post-hoc cop-out.
- **Enum lockstep (5 files / 7 literals):** `'global'` present + consistent everywhere; dispatcher
  `Record<RetrievalStrategy, Retriever>` exhaustiveness forces the entry (compile guard); wrapped in
  `graphWithVectorFallback` (fail-closes to vector). `pnpm -r typecheck` clean.
- **Retriever correctness:** query embed + dim guard; cosine `<=>` at level 0; NULL-or-match
  workspace/collection scoping (matches graph-retriever; correctness fix over the prior `?? ''`);
  report→representative-doc mapping (real chunk id, full set in metadata); fail-closed; typed
  `RetrieverError`; `ScoredChunkSchema` validation; fully parameterized (no injection); Model-B
  isolation proven.
- **Answer path unchanged (Phase 2):** strategy already threaded (M23); `global` is a new valid value
  synthesized from returned ScoredChunks; `answerCacheKey` discriminates global (distinct from
  vector AND graph). No pipeline rewrite (D4).
- **6 ADRs honored** (D1 Option A, D2 cosine, D3 coarsest level, D4 no-rewrite, D5 report→doc, D6
  GATED). CHANGELOG is honest — states **NO-GO** in bold, no overclaim of a working global answer.
- **rerank disclosure:** the audit + test comment disclose `hybrid_rerank` ran without a reranker
  (not implemented in this codebase); immaterial to the NO-GO (global 0.00 regardless).

## Quality gates (final, post-fix)

- `pnpm --filter @usetheo/rag test`: **798/798** unit green, 0 type errors.
- M2 unit (global-retriever 6, gate-verdict 4, strategy 13) + integration (global-retriever 3) green.
- Live gate ran (44.5s, real OpenAI) → NO-GO audit written.
- `pnpm -r typecheck` clean (enum lockstep compiles); `lint` core clean.
- `/deps-audit`: no new deps in M2 (reuses Embedder + Retriever port + eval harness).

## Handoff

READY_TO_MERGE on `develop`. `strategy:'global'` is selectable but OPT-IN + fail-closes to vector
(NO-GO → retained, never a default). Queued behind the release train (v5 boxes flip via
`--roadmap ROADMAP-v5.md`). Next: ROADMAP-v5 M3 (dogfood + GQSR). Reopen the M2 gate with an
entity-rich corpus or LLM-based extraction.
