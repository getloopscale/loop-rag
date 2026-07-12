---
slug: graphrag-v6-m3-real-corpus
milestone_id: M3
created_at: 2026-07-12
goal: Commit a real entity-rich eval corpus + gold global-sensemaking questions + an s018 dogfood scenario, so M4's gate measures the LLM extractor over a non-degenerate corpus.
---

# Plan — ROADMAP-v6 M3: real eval corpus + gold global-sensemaking questions

## Goal

Commit a real, entity-rich, license-clean corpus (`graphrag-v6-real.json`) with gold
`global_sensemaking` cases + an `s018` dogfood scenario that ingests it with the LLM extractor and
reports GQSR via the provably-non-fallback signal — **measured by a dataset-shape unit test (≥1 gold
global_sensemaking case) + the s018 scenario passing over real PG+OpenAI**.

## Context

Implements ROADMAP-v6 M3 (`ROADMAP-v6.md` § M3). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m3-real-corpus-blueprint.md` (the v5 stage-1
corpus is degenerate → the M2 NO-GO; M3 builds a non-degenerate real corpus) + the v6 grill (real corpus
decision). Builds on M0-M2 (the LLM extractor + gleaning) and the v5 eval harness + s017 GQSR scenario.
M3 is the measurement substrate; running the gate is M4, proving GQSR is M5.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/eval/datasets/graphrag-v6-real.json` | 0 (NEW) | — | The real corpus documents + gold global_sensemaking cases (mirror `graphrag-stage1.json` shape). |
| `packages/core/eval/datasets/graphrag-v6-real-README.md` | 0 (NEW) | — | Corpus provenance: real entities, why entity-rich, license-clean, not-rigged (Rule 3). |
| `packages/core/eval/datasets/graphrag-v6-real.test.ts` | 0 (NEW) | — | Dataset-shape unit test (≥1 global_sensemaking case, non-empty gold, valid JSON). |
| `packages/api/dogfood/scenarios/s018-real-global-sensemaking/scenario.ts` | 0 (NEW) | — | The dogfood scenario: ingest the real corpus + LLM extractor, ask a gold question via strategy:'global', report GQSR. |
| `packages/api/dogfood/scenarios/s018-real-global-sensemaking/expected.md` | 0 (NEW) | — | Scenario expectations. |

### Current callers / dependents

- `graphrag-stage1.json` — consumed by the v5 M2 gate runner (`packages/core/eval/run-graphrag-global-gate.ts`); M4 will consume `graphrag-v6-real.json` the same way. M3 does not modify the runner.
- The dogfood runner (`packages/api/dogfood/runner.ts`) glob-discovers `scenarios/s*/scenario.ts` — s018 is auto-discovered, no manifest.
- The v5 global-retriever (`global-retriever.ts:138`) tags `metadata.community_id` — s018's accept signal asserts it (provably-non-fallback).

### Domain glossary

- **EvalDataset / EvalCase** — `{ k, cases: [{ id, question, gold_chunk_ids, stratum? }] }` (`eval/types.ts`).
- **global_sensemaking stratum** — the query class M4's gate scores `strategy:'global'` on.
- **GQSR** — Global-Query Success Rate (v5 M3 north-star); accepted only when a strategy:'global' retrieval returns a `community_id`-tagged report.
- **Real corpus** — factual prose about real recurring entities (not the v5 single-sentence synthetic prose).

### Architecture boundaries affected

Data + one dogfood scenario only. No new domain module, no schema change, no port change. The corpus is
committed JSON/markdown; the scenario is auto-discovered by the dogfood runner. Reuses the v5 eval harness
+ the M0-M2 extractor + the v5 global-retriever accept signal.

## Prior Art & Related Work

- Blueprint (above) + the v5 eval harness (`eval/types.ts`, `run-graphrag-global-gate.ts`) + the v5 M3
  s017 dogfood scenario (the s018 template) + the v5 global-retriever (the accept signal).

## ADRs

- **ADR-M3-1 — author a real-entity factual corpus.** *Rejected:* Wikipedia (CC BY-SA copyleft); Gutenberg fetch (heavier, wrong shape); reuse the degenerate v5 corpus. Factual prose about real recurring entities is license-clean, reproducible, representative. Cites `rules/public-copy.md` (honesty) + Rule 3.
- **ADR-M3-2 — gold matches on `document_id`.** A global answer is document/community-level. *Rejected:* chunk-id gold (wrong granularity for global-sensemaking).
- **ADR-M3-3 — s018 reuses the v5 M3 provably-non-fallback GQSR accept signal.** *Rejected:* a "communities exist" proxy (the v5 M3 review HIGH — never repeat).

## Dependency Graph

```
Phase 0 (corpus + gold dataset + README + shape test) ─→ Phase 1 (s018 dogfood scenario) ─→ Final (validation)
```

## Phase 0 — the real corpus + gold dataset

### Task T0.1 — `graphrag-v6-real.json` + README + shape test

#### Why this step
Action: author a small (~6-10 docs) real-entity corpus (recurring people/orgs/places/machines across
documents) + gold `global_sensemaking` questions (matched on document_id) as `graphrag-v6-real.json`,
document its provenance in a README, and add a shape unit test. Reasoning: this is the non-degenerate
substrate M4's gate needs — real recurring entities are what let communities form (the property the v5
corpus lacked); the README + representativeness keep the gate honest (Rule 3).

#### Files to edit
- `packages/core/eval/datasets/graphrag-v6-real.json` (NEW)
- `packages/core/eval/datasets/graphrag-v6-real-README.md` (NEW)
- `packages/core/eval/datasets/graphrag-v6-real.test.ts` (NEW)

#### TDD
- RED: `test_real_corpus_has_global_sensemaking_gold` — the dataset parses, has ≥1 `global_sensemaking` case, every case has non-empty `gold_chunk_ids`.
- RED: `test_real_corpus_is_entity_rich` — the corpus documents share recurring entity names across ≥2 documents (a proxy for community-formability: at least one capitalized token appears in ≥2 docs).
- GREEN: author the corpus + gold + README.
- REFACTOR: none.

#### Concurrency tests
(none — static data)

#### Acceptance criteria
- `test_real_corpus_has_global_sensemaking_gold` asserts `JSON.parse(graphrag-v6-real.json).cases.filter(c => c.stratum === 'global_sensemaking').length >= 1` and every such case has `gold_chunk_ids.length > 0`.
- `test_real_corpus_is_entity_rich` asserts at least one capitalized token appears in `>= 2` distinct corpus documents (recurring-entity proxy).
- `test_readme_documents_provenance` asserts `graphrag-v6-real-README.md` contains the strings `license` and `provenance` and is `> 500` bytes (a non-placeholder provenance record).

#### DoD
- `pnpm --filter @usetheo/rag test` green (the shape test); the JSON is valid.

## Phase 1 — s018 dogfood scenario

### Task T1.1 — `s018-real-global-sensemaking` scenario

#### Why this step
Action: create the s018 dogfood scenario mirroring s017 — seed the real corpus, ask a gold global
question via `strategy:'global'` across HTTP/SDK/MCP with `THEORAG_GRAPH_EXTRACTION_LLM=1`, and report
GQSR accepting ONLY when the strategy:'global' retrieval returns a `community_id`-tagged report.
Reasoning: this exercises the whole M0-M2 stack over the real corpus end-to-end (the wiring triad), and
its GQSR reading is the live evidence M4/M5 build on.

#### Files to edit
- `packages/api/dogfood/scenarios/s018-real-global-sensemaking/scenario.ts` (NEW)
- `packages/api/dogfood/scenarios/s018-real-global-sensemaking/expected.md` (NEW)

#### TDD
- RED (dogfood scenario, real PG + real OpenAI): ingest the real corpus with the LLM extractor; a `strategy:'global'` RETRIEVAL returns ≥1 `community_id`-tagged chunk; report GQSR.
- GREEN: implement the scenario (mirror s017).
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded scenario)

#### Acceptance criteria
- The `global_retrieval_returns_community_reports` sub-case asserts a `POST /v1/retrievals` with `strategy:'global'` returns `results.some(r => typeof r.metadata?.community_id === 'string')` (provably-non-fallback).
- The scenario's evidence records `gqsr`, `gqsr_global_queries: 1`, and `gqsr_accepted` (0 or 1) — `gqsr_accepted === 1` iff the retrieval proved global AND the HTTP answer is non-empty.
- The scenario pushes exactly 3 answer sub-cases (`http_global_answer_nonempty`, `sdk_global_answer_nonempty`, `mcp_global_ask`) — asserting `strategy:'global'` on all three surfaces.

#### DoD
- The s018 scenario runs green in the dogfood harness over real PG+OpenAI; GQSR recorded honestly.

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG
- `pnpm --filter @usetheo/rag test` green (dataset shape test).
- The s018 dogfood scenario runs (real PG+OpenAI) + records GQSR.
- `CHANGELOG.md [Unreleased] § Added` entry (Rule 6).
- The corpus README documents provenance honestly.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v6 M3 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Real corpus (license-clean, small) in the eval harness | T0.1 | `graphrag-v6-real.json` |
| 2 | Gold global_sensemaking questions with expected signals | T0.1 | `global_sensemaking` cases, document_id gold |
| 3 | Corpus documented (provenance, entity-rich, license) | T0.1 | README |
| 4 | Corpus is entity-rich (recurring entities → communities can form) | T0.1 | recurring-entity shape test |
| 5 | s018 dogfood scenario over the real corpus (API/SDK/MCP) | T1.1 | s018 scenario, 3 surfaces |
| 6 | GQSR via the provably-non-fallback signal (reuse v5 M3) | T1.1 | community_id accept check |
| 7 | Reproducible + honest (not rigged) | T0.1, T1.1 | representative corpus + documented provenance |
| 8 | Running the gate deferred to M4 | N/A — deferred | out of scope, documented |

**Coverage: 8/8 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Corpus authored to force a GO (rigging — Rule 3 violation) | HIGH | Representative real entities + documented provenance; a NO-GO in M4 stays a valid honest outcome; the corpus is not tuned per-gate | T0.1 |
| 2 | Corpus too small → no communities form even with real entities | MEDIUM | ~6-10 docs with recurring entities across documents (the entity-rich shape test guards it) | T0.1 |
| 3 | License contamination from real-world source text | MEDIUM | Author factual prose (facts aren't copyrightable; phrasing is ours) — no copyrighted excerpts | T0.1 |
| 4 | s018 real-OpenAI cost per run | LOW | Small corpus; the M1 sha-cache means re-runs are zero-LLM | T1.1 |

## Unresolved Questions

- The exact domain of the real corpus (computing pioneers vs another entity-rich domain) — resolved at T0.1: a coherent, well-known real-entity domain with dense cross-document recurrence. No blocker.
- Whether s018 asserts a GQSR value or just records it — records it (M4's gate is the GO/NO-GO judge; s018 is the instrument). (none blocking)

## Failure scenarios

External I/O = OpenAI (extraction + answer) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| The corpus forms no communities even with the LLM extractor | s018 over real OpenAI | GQSR reads 0 honestly (a valid NO-GO signal for M4); the scenario does not fake a pass |
| strategy:'global' falls back to vector (cosine miss) | s018 accept check | `global_retrieval_returns_community_reports` fails → not counted (provably-non-fallback) |
| LLM extraction fails on a corpus doc | best-effort extract-stage (M0) | ingest succeeds, that doc's graph sparser; the scenario still runs |
| Postgres unreachable | dogfood runner preflight | scenario BLOCKED (operator-fixable), not a false pass |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag test` green (dataset shape test).
- s018 runs over real PG+OpenAI + records GQSR honestly.
- Corpus README documents provenance (real, license-clean, representative, not rigged).
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated.
