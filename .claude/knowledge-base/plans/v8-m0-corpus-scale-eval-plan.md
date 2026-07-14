---
slug: v8-m0-corpus-scale-eval
milestone_id: M0
created_at: 2026-07-13
goal: Ship the ROADMAP-v8 M0 corpus-scale eval harness (walking skeleton) with a committed bounded corpus + per-stratum global-vs-vector measurement
---

# Plan: Corpus-scale global-sensemaking eval harness (ROADMAP-v8 M0)

> **Version 1.1** (v1.0→v1.1: absorbed edge-cases EC-1 DIP retriever seam for T3.1, EC-2 concrete cost/time
> budget, EC-3 title-collision builder test — see `reviews/v8-m0-corpus-scale-eval-edge-case-plan-2026-07-13.md`) — Build the thinnest end-to-end slice that lets ROADMAP-v8 measure global-vs-vector at
> corpus scale: commit a bounded, license-clean public corpus (a 2WikiMultihopQA slice for the factoid
> strata + Operation Dulce for the global stratum), commit a global-sensemaking question set, add the
> gold-free global metric the blueprint mandates (a provably-non-fallback community-report-hit rate), and
> produce ONE repeatable measurement run emitting per-stratum recall (factoid) + community-hit (global) for
> `strategy:'global'` AND always-vector. Consumes blueprint `v8-m0-corpus-scale-eval` (ADRs D1/D2/D3).

## Goal

> "Enable ROADMAP-v8 to measure corpus-scale global-vs-vector so that one repeatable command emits a
> per-stratum report (recall@k for factoid strata, community-report-hit rate for `global_sensemaking`),
> measured by the new integration test `v8_scale_eval_emits_per_stratum_report` passing."

## Context

ROADMAP-v8 M0 (`ROADMAP-v8.md § M0`) is the walking-skeleton eval harness that every later v8 milestone
consumes. The discovery cycle (`knowledge-base/discoveries/blueprints/v8-m0-corpus-scale-eval-blueprint.md`,
`/discover-confidence` = SHIPPABLE) resolved the two design questions M0 could not guess: the measurement
design (blueprint D1) and the corpus (blueprint D2). The central finding: `recall_at_k` is **unmeasurable**
for open-ended `global_sensemaking` (no gold passage set — blueprint decision Q4/Q5 cite hipporag + llama-index
hard-negatives); the field measures global sensemaking by a gold-free signal instead. theo-rag already ships
the deterministic gold-free signal — the v5-M3 "provably-non-fallback community-report-hit" (a
`strategy:'global'` retrieval returning a `metadata.community_id`-tagged chunk, not a vector fallback), used
in `gate-verdict.ts` + dogfood s018. M0 reuses that machinery over a bounded scale corpus.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/core/src/domain/eval/types.ts` | 107 | `2200187` (2026-07-10) | Pure-domain eval type surface (`EvalStratum`, `EvalCase.gold_chunk_ids`, `EvalDataset`, `matchOn`) | Existing types stay backward-compatible; `EvalStratum` union unchanged |
| `packages/core/src/domain/eval/metrics.ts` | 78 | `f6e3398` (2026-07-10) | Pure IR metrics (`recallAtK` L7-12, `mrr`, `ndcgAtK`), deterministic, no I/O | `recallAtK` signature + set-semantics unchanged (callers `evaluator.ts:90`, `scale-bench.ts:150`) |
| `packages/core/src/domain/eval/metrics.test.ts` | ~exists | `f6e3398` (2026-07-10) | Colocated unit tests for metrics | Stays green |
| `packages/core/src/domain/eval/community-hit.ts` (NEW) | 0 | — | (NEW) gold-free global metric — community-report-hit rate over global cases | — |
| `packages/core/src/domain/eval/community-hit.test.ts` (NEW) | 0 | — | (NEW) RED tests for the metric | — |
| `packages/core/src/domain/eval/index.ts` | 18 | `57be28e` (2026-07-13) | Barrel for `@usetheo/rag/eval` | Additive re-export only |
| `packages/core/eval/datasets/v8-scale/build-2wiki-slice.ts` (NEW) | 0 | — | (NEW) deterministic builder: sample a bounded 2Wiki slice → factoid EvalCases + minted gold ids | — |
| `packages/core/eval/datasets/v8-scale/build-2wiki-slice.test.ts` (NEW) | 0 | — | (NEW) RED tests for the builder | — |
| `packages/core/eval/datasets/v8-scale/global-questions.json` (NEW) | 0 | — | (NEW) authored global-sensemaking question set over Operation Dulce (no gold, stratum-labeled) | — |
| `packages/core/eval/datasets/v8-scale/operation-dulce-corpus.json` (NEW) | 0 | — | (NEW) Operation Dulce chunked into a `{documents:[{id,text}]}` corpus (MIT synthetic) + provenance | — |
| `packages/core/eval/datasets/v8-scale/2wiki-slice-corpus.json` (NEW) | 0 | — | (NEW) committed bounded 2Wiki factoid corpus produced by the builder | — |
| `packages/core/eval/datasets/v8-scale/2wiki-slice.json` (NEW) | 0 | — | (NEW) committed 2Wiki factoid EvalDataset (cases + gold ids) | — |
| `packages/core/eval/datasets/v8-scale/PROVENANCE.md` (NEW) | 0 | — | (NEW) corpus provenance + license note (2Wiki Apache-2.0; Operation Dulce MIT synthetic) | — |
| `packages/core/eval/run-v8-scale-eval.ts` (NEW) | 0 | — | (NEW) the repeatable measurement orchestrator: ingest → profile cost/time → per-stratum global-vs-vector → emit report | — |
| `packages/core/tests/integration/eval/v8-scale-eval.integration.test.ts` (NEW) | 0 | — | (NEW) integration test the harness runs end-to-end on a tiny fixture + emits the per-stratum report shape | — |
| `packages/core/package.json` | ~exists | — | Package scripts (`eval`, `eval:live`) | Additive script `eval:v8-scale` only |
| `CHANGELOG.md` | ~exists | — | Keep-a-Changelog public contract (Rule 6) | Append `[Unreleased]` only |

### Current callers / dependents

- **Symbol:** `recallAtK` in `packages/core/src/domain/eval/metrics.ts:7`
  - **Callers (production):** `packages/core/src/domain/eval/evaluator.ts:90`, `packages/core/eval/scale-bench.ts:150`
  - **Callers (tests):** `packages/core/src/domain/eval/metrics.test.ts`
  - **External:** no — internal to `@usetheo/rag`. M0 does NOT modify `recallAtK` (reuses it).
- **Symbol:** `runEvaluation` in `packages/core/src/domain/eval/evaluator.ts`
  - **Callers (production):** `packages/core/eval/run-fixtures.ts:75`, `run-live.ts:50`, `run-graphrag-global-gate.ts:41`, `router-retriever.ts`
  - **External:** no. M0 reuses it for the factoid strata (no signature change).
- **Symbol:** `computeGateVerdict` / the community_id signal — `gate-verdict.ts:34`; `global-retriever.ts` `mapReport` L138 tags `metadata.community_id`
  - **Callers:** `run-graphrag-global-gate.ts:52` (re-export); dogfood `s018/scenario.ts:104-113`. M0 reuses the community_id signal (no change to the retriever).
- **New symbols** M0 adds (`communityReportHitRate`, the builder, the orchestrator) have NO existing callers — they are new leaves wired by the measurement command + tests.

### Domain glossary

- **stratum** — one of `local_fact | global_sensemaking | multi_hop` (`types.ts:17`); the eval buckets metrics per stratum.
- **gold_chunk_ids** — the labelled correct chunk/document ids for a case, used by `recallAtK` (`types.ts:23`). Absent for open-ended global questions.
- **provably-non-fallback community-report-hit** — a `strategy:'global'` retrieval that returns a `metadata.community_id`-tagged chunk (a genuine community report), NOT a silent vector fallback (which carries no `community_id`). The deterministic gold-free global signal (blueprint decision D1).
- **community-report-hit rate** — the fraction of `global_sensemaking` cases whose `strategy:'global'` retrieval produced ≥1 community_id-tagged chunk. The M0 global metric.
- **matchOn** — `'id' | 'document_id'` (`types.ts:103`); the global gate matches gold by representative source `document_id`.

### Architecture boundaries affected

Per `rules/architecture.md`: the eval domain (`packages/core/src/domain/eval/`) is pure (no I/O — DIP: retriever/answerer injected). M0 keeps the NEW metric (`community-hit.ts`) pure (a function over already-retrieved results + strata) — it does NOT import a DB/HTTP client. The measurement ORCHESTRATOR (`packages/core/eval/run-v8-scale-eval.ts`) is an application-layer script (like the existing `run-live.ts`) that composes the impure ingest/retrieval at the composition root and feeds pure results into the domain metric. This preserves the inner-pure / outer-impure layering.

## Prior Art & Related Work

- **Internal blueprint:** `knowledge-base/discoveries/blueprints/v8-m0-corpus-scale-eval-blueprint.md` — blueprint decision D1 (per-stratum measurement: recall for factoid, community-hit for global), D2 (bounded 2Wiki + Operation Dulce corpus), D3 (cost profiling), Q4/Q5 (recall unmeasurable for global). Authoritative for this plan.
- **Reference projects:** `knowledge-base/references/lightrag/reproduce/batch_eval.py:26-72` (pairwise LLM-judge — the secondary WARN-only global metric, deferred to M1); `knowledge-base/references/hipporag/src/hipporag/evaluation/retrieval_eval.py:24-74` (Recall@k needs gold passages — why global uses a proxy); `knowledge-base/references/graphrag/packages/graphrag/graphrag/index/run/profiling.py:14-60` (WorkflowProfiler cost/time pattern, D3).
- **In-repo prior art:** `packages/core/eval/datasets/graphrag-v6-real-corpus.json` + `graphrag-v6-real.json` — the committed dataset shape (`{documents:[{id,text}]}` corpus + `{k,corpus,cases:[{id,stratum,question,gold_chunk_ids}]}` gold) M0 mirrors; `packages/core/src/domain/eval/gate-verdict.ts` — the provably-non-fallback gate M0 reuses.
- **Patterns skills:** (none identified — `ls .claude/skills/ | grep patterns` returns nothing; no `*-patterns` skill applies, so no override ADR needed on that axis).

## Objective

- [ ] A bounded, license-clean, committed corpus (2Wiki slice ≤~2MB + Operation Dulce) with a PROVENANCE note
- [ ] A committed global-sensemaking question set (≥ 15 cases, stratum `global_sensemaking`, no gold) + the 2Wiki factoid cases (gold ids minted)
- [ ] A deterministic gold-free `communityReportHitRate` metric in the eval domain, unit-tested
- [ ] A repeatable measurement command that ingests the corpus (cost/time profiled) + emits a per-stratum report (recall@k factoid, community-hit global) for `strategy:'global'` AND always-vector
- [ ] Wiring triad: the command runs end-to-end (caller), an integration test exercises it (boundary), the cost/count metrics are observed non-zero

## ADRs

### D1 — Per-stratum metric: reuse `recallAtK` for factoid, add a gold-free `communityReportHitRate` for global

**Decision:** M0 measures `local_fact`/`multi_hop` with the existing `recallAtK` (gold ids present) and
`global_sensemaking` with a NEW pure `communityReportHitRate` — the fraction of global cases whose retrieval
returned ≥1 `metadata.community_id`-tagged chunk (the provably-non-fallback signal), NOT recall.

**Rationale:** blueprint decision Q4/Q5 prove recall is undefined for open-ended global (no gold passage set);
blueprint decision D1 mandates the gold-free community-hit as the primary deterministic global metric. Reusing the
existing community_id tagging (`global-retriever.ts:138`) + `recallAtK` honors Don't-Reinvent (Rule 9) and
keeps the metric pure + deterministic (`rules/testing.md` — no LLM flakiness in the CI metric).

**Alternatives considered:** (a) force recall on global via artificially-assigned gold ids — REJECTED: the
current `gold_chunk_ids`-for-global demand is exactly the artificiality blueprint decision D1 removes; artificial
gold makes the north-star dishonest. (b) LLM-as-judge pairwise as the PRIMARY global metric — REJECTED for
M0: non-deterministic, violates `rules/testing.md` for a gate metric; kept as the secondary WARN-only signal
deferred to M1.

**Consequences:** enables a deterministic per-stratum global-vs-vector comparison M1 can run ≥3× for
mean±std; constrains M0's global signal to "did global return a community report vs fall back" (binary hit),
not answer quality (that is M1's secondary LLM-judge).

### D2 — Bounded hybrid corpus from in-repo license-clean sources, no external download

**Decision:** the factoid corpus is a deterministic ≤~2MB sample of the in-repo
`references/hipporag/reproduce/dataset/2wikimultihopqa*.json` (Apache-2.0 upstream); the global corpus is
`references/graphrag/docs/data/operation_dulce/` (MIT synthetic) chunked into the `{documents:[{id,text}]}`
shape. Both committed under `packages/core/eval/datasets/v8-scale/` with a PROVENANCE note.

**Rationale:** blueprint decision D2 — these are the only in-repo, license-clean, scale-appropriate corpora;
reusing them (Rule 9 / KISS) avoids an external download + PII risk. The builder mints stable gold ids
(document-derived) because 2Wiki has no per-passage ids (Baseline honesty note 1) — reusing `matchOn:'document_id'`.

**Alternatives considered:** (a) full MusiQue (11,656 docs / 12.5MB) — REJECTED: over the EC-3 bound, bloats
the repo. (b) a from-scratch synthetic corpus — REJECTED (YAGNI: repo already ships license-clean material;
synthetic risks "rigged to force GO" per ROADMAP-v8 out-of-scope).

**Consequences:** enables a committed, reproducible corpus a third party can re-run; constrains M0 to a
BOUNDED slice (the full-scale N/2N/4N sweep is M2's job).

### D3 — Mirror graphrag's cost/time profiling for the ingest budget

**Decision:** the measurement orchestrator wraps the corpus ingest in a time+token+USD profiler (elapsed,
tokens/response, USD/response, cache-hit) and records chunk/community counts, per `analysis-golden-rule.md`
PhD-rigor (numbers + methodology).

**Rationale:** blueprint decision D3 / Q7 — graphrag's `WorkflowProfiler` + `MetricsAggregator` are the
established pattern; the existing `community-reports-stage.ts` already emits `_tokens` metrics
(`worker-stage-executor.ts:349-353`), so the profiler reads those, not new instrumentation (Rule 9).

**Alternatives considered:** (a) no cost bound — REJECTED: M0 DoD requires a "declared cost/time budget"; an
unbounded scale ingest is a runaway cost. (b) a bespoke profiler — REJECTED: reuse the emitted metrics.

**Declared M0 budget (EC-2):** the bounded-corpus ingest completes **≤ 20 min wall-clock and ≤ $5 OpenAI**
(recorded in the report). This is a SOFT ceiling — exceeding it is a WARN surfaced in the report, not a hard
fail (M0 is a skeleton; M4 enforces the production ceiling). The T3.1 run records actual vs budget.

**Consequences:** enables a reproducible cost/time report with a concrete pass line; constrains M0 to REPORT
+ soft-check cost (the enforced hard ceiling is M4's productionization concern).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Ingesting the bounded corpus with LLM extraction costs real OpenAI $ | Medium | Bound the corpus (D2 ≤~2MB / ≤~1000 docs); the sha-extraction-cache reuses prior extractions; unit/integration TDD uses a TINY fixture (few docs), the full run is done ONCE for the M0 evidence | eval owner |
| 2Wiki gold is keyed by title+sentence, not chunk ids — minted ids could mis-map | High | The builder mints STABLE document-derived ids + reuses `matchOn:'document_id'` (the v6 dataset's proven approach); a builder unit test asserts every case's gold id resolves to a corpus doc id | eval owner |
| The community-hit metric is BINARY (hit/no-hit), coarser than recall | Low | Documented as the M0 primary; the M1 secondary LLM-judge adds answer-quality nuance. Honest per blueprint decision D1 | eval owner |
| Committing a ~2MB corpus bloats the repo | Low | Bounded to ≤~2MB (D2); PROVENANCE documents the slice; full corpus rejected | eval owner |

## Unresolved Questions

- Q1 — Exactly how many 2Wiki passages/questions to sample for the bounded slice (the D2 "≤~2MB" gives a
  ceiling; the concrete N is chosen at build time to hit ~300–600 factoid docs). Resolved at T1.1 by the
  builder's documented sample size.
- Q2 — Whether Operation Dulce chunked yields enough distinct communities for a meaningful global-hit signal
  at M0's bounded size — if too few communities form, the global-hit rate may be low (a valid honest M0
  observation, not a bug; M2's scale-law diagnoses it). Surfaced for `/edge-case-plan`.

## Dependencies

**No new runtime or dev dependencies.** M0 reuses only in-repo assets and the existing `@usetheo/rag`
package:

| Dependency | Version | Type | Rule-9 justification (reuse before add) |
|---|---|---|---|
| `@usetheo/rag` eval module (`packages/core/src/domain/eval/`) | in-repo (workspace) | existing | `recallAtK`, `runEvaluation`, `EvalDataset` already ship — reused, not reinvented |
| 2WikiMultihopQA corpus (`references/hipporag/reproduce/dataset/`) | in-repo, upstream Apache-2.0 | existing data | already cloned; no download, no package |
| Operation Dulce (`references/graphrag/docs/data/operation_dulce/`) | in-repo, MIT synthetic | existing data | already cloned |
| existing ingest worker + global-retriever community_id signal | in-repo | existing | reused for the ingest + provably-non-fallback signal |

No `package.json` dependency additions (only an additive `eval:v8-scale` script). Therefore `/deps-audit`
has no new declared dependency to CVE-scan; the audit asserts the section is present + complete.

## Dependency Graph

```
Phase 1 (corpus + questions) ──▶ Phase 3 (measurement harness) ──▶ Phase 4 (integration validation)
Phase 2 (global metric)      ──▶ Phase 3
```

Phase 1 and Phase 2 are independent (parallelizable); both block Phase 3. Phase 4 is the terminal gate.

---

## Phase 1: Bounded corpus + question set

**Objective:** commit the license-clean bounded corpus + the factoid gold + the global question set.

### T1.1 — Deterministic 2Wiki-slice builder → committed factoid corpus + gold dataset

#### Objective
A deterministic builder that samples a bounded slice of the in-repo 2Wiki corpus into a committed
`{documents:[{id,text}]}` corpus + a `{k,corpus,cases:[{id,stratum,question,gold_chunk_ids}]}` factoid
dataset (strata `local_fact`/`multi_hop`), with minted stable document-derived gold ids.

#### Why this step (action + reasoning)
1. **What this step does** — reads `references/hipporag/reproduce/dataset/2wikimultihopqa.json` + `_corpus.json`,
   samples a fixed (seeded) bounded slice, mints stable `doc-2wiki-{n}` ids, and emits the two committed JSON
   files + PROVENANCE.
2. **Why now** — the factoid strata need gold ids to reuse `recallAtK` (Baseline callers); 2Wiki ships none
   (Baseline honesty note 1), so minting them is a precondition for any factoid measurement (D2). Doing it as
   a committed deterministic artifact (not runtime) makes the corpus reproducible (blueprint decision D2).

#### Evidence
2Wiki shape: `2wikimultihopqa_corpus.json` = 6119 `{title,text}` records; `2wikimultihopqa.json` = 1000 records
with `question/supporting_facts/answer` (Baseline §"Corpus shapes"). The v6 dataset shape to mirror:
`packages/core/eval/datasets/graphrag-v6-real.json` (`matchOn:'document_id'`).

#### Files to edit
```
packages/core/eval/datasets/v8-scale/build-2wiki-slice.ts (NEW) — the deterministic builder
packages/core/eval/datasets/v8-scale/build-2wiki-slice.test.ts (NEW) — RED tests
packages/core/eval/datasets/v8-scale/2wiki-slice-corpus.json (NEW) — committed corpus output
packages/core/eval/datasets/v8-scale/2wiki-slice.json (NEW) — committed factoid dataset output
packages/core/eval/datasets/v8-scale/PROVENANCE.md (NEW) — license + slice provenance
```

#### Deep file dependency analysis
- The builder is a NEW leaf (no existing caller); it reads the read-only reference JSON (never mutates it).
- Its OUTPUT (`2wiki-slice.json`) is consumed by Phase 3's orchestrator + the existing `EvalDataset` type
  (`types.ts:41`); it MUST conform so `runEvaluation` accepts it unchanged.

#### Deep Dives
- **Data structure:** corpus `{documents:[{id:"doc-2wiki-0001",text:"<title>\n<passage text>"}]}`; dataset
  `{k:5, corpus:"2wiki-slice-corpus.json", matchOn:"document_id", cases:[{id,stratum,question,gold_chunk_ids:["doc-2wiki-0001",…]}]}`.
- **Algorithm:** seeded deterministic sample of ~100 questions whose supporting-fact titles all resolve within
  a ~300–600-doc passage subset; gold ids = the minted doc ids of the supporting-fact titles.
- **Invariant:** every `gold_chunk_ids` entry MUST equal an `id` present in the corpus `documents` (else recall
  is trivially 0). Preserve `EvalDataset` shape (Baseline invariant).
- **Edge cases:** a question whose supporting-fact title is absent from the sampled subset is EXCLUDED (not
  emitted with a dangling gold id).

#### Pseudo-code / Signatures
```pseudocode
function buildSlice(seed, targetDocs): { corpus, dataset }
  passages = load 2wiki corpus; questions = load 2wiki qa
  picked = deterministic-sample(questions, seed) until |referenced titles| ~ targetDocs
  docs = { mint doc-2wiki-{n} for each referenced title -> "title\n text" }
  cases = for q in picked where all supporting titles in docs:
            { id:q._id, stratum: q.type=='compositional'?'multi_hop':'local_fact',
              question:q.question, gold_chunk_ids:[docId(t) for t in supporting titles] }
  return { corpus:{documents:docs}, dataset:{k:5,corpus,matchOn:'document_id',cases} }
# Example: input seed=42,target=400 -> corpus ~400 docs, dataset ~90 cases, every gold id ∈ corpus
```

#### Tasks
1. Write the builder reading the two reference JSONs (read-only).
2. Mint stable document-derived ids; map supporting-fact titles → ids.
3. Emit corpus + dataset JSON + PROVENANCE (2Wiki Apache-2.0, sample seed + size).
4. Commit the outputs.

#### TDD
```
RED:  test_builder_every_gold_id_resolves_to_a_corpus_doc() — asserts ∀ case ∀ gold id ∈ corpus.documents.id
RED:  test_builder_labels_strata_local_fact_and_multi_hop() — asserts every case.stratum ∈ {local_fact,multi_hop}
RED:  test_builder_is_deterministic_for_a_fixed_seed() — same seed → byte-identical output
RED:  test_builder_mints_one_id_per_unique_title() — two passages sharing a title resolve to ONE stable id / are disambiguated; no ambiguous gold mapping (EC-3)
GREEN:  Implement buildSlice minimal
REFACTOR: extract id-minting helper if >20 lines; else None
VERIFY: pnpm --filter @usetheo/rag test -- build-2wiki-slice
```

#### Concurrency tests

(none — single-threaded)


#### Acceptance Criteria
- [ ] Every emitted case's `gold_chunk_ids` resolve to corpus doc ids (test green)
- [ ] Corpus ≤ ~2MB; ~300–600 docs; PROVENANCE states license (Apache-2.0) + seed + size
- [ ] Deterministic output for a fixed seed
- [ ] Pass: lint — `pnpm --filter @usetheo/rag lint` zero warnings on changed files
- [ ] Pass: size — every changed `.ts` file ≤ 500 lines
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag test` ≥ 90% on `build-2wiki-slice.ts`

#### DoD
- [ ] All tasks completed
- [ ] `pnpm --filter @usetheo/rag test -- build-2wiki-slice` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings
- [ ] File-size budget respected

### T1.2 — Operation Dulce global corpus + authored global-sensemaking question set

#### Objective
Chunk Operation Dulce into a `{documents:[{id,text}]}` corpus and author ≥15 open-ended global-sensemaking
questions (stratum `global_sensemaking`, NO gold), committed.

#### Why this step (action + reasoning)
1. **What this step does** — splits `operation_dulce/Operation Dulce v2 1 1.md` into ~100–300 doc chunks with
   stable ids, and hand-authors ≥15 aggregation questions ("what are the overarching themes / main factions /
   central conflict?").
2. **Why now** — the global stratum is the whole point of v8; graphrag ships NO global question generator
   (blueprint decision Q3 — only `LocalQuestionGen`), so the set is authored using the map/reduce themes intent
   (blueprint decision Q1). These cases carry NO gold (blueprint decision D1) — scored by T2.1's community-hit.

#### Evidence
Operation Dulce: `references/graphrag/docs/data/operation_dulce/Operation Dulce v2 1 1.md` = 123,461 bytes,
MIT synthetic (`ABOUT.md`) (Baseline §"Corpus shapes"). graphrag has no `GlobalQuestionGen` (blueprint decision Q3).

#### Files to edit
```
packages/core/eval/datasets/v8-scale/operation-dulce-corpus.json (NEW) — chunked corpus
packages/core/eval/datasets/v8-scale/global-questions.json (NEW) — ≥15 global cases (no gold)
packages/core/eval/datasets/v8-scale/build-2wiki-slice.test.ts — extend with a global-dataset validity test
packages/core/eval/datasets/v8-scale/PROVENANCE.md — append Operation Dulce provenance
```

#### Deep file dependency analysis
- `global-questions.json` conforms to `EvalDataset` (`types.ts:41`) with `cases[].stratum='global_sensemaking'`
  and `gold_chunk_ids:[]` (empty — global has no gold). Consumed by Phase 3's orchestrator.

#### Deep Dives
- **Data structure:** corpus `{documents:[{id:"doc-dulce-001",text:"<chunk>"}]}`; dataset
  `{k:5, corpus:"operation-dulce-corpus.json", cases:[{id,stratum:"global_sensemaking",question,gold_chunk_ids:[]}]}`.
- **Invariant:** every global case has `stratum==='global_sensemaking'` and `gold_chunk_ids.length===0` (recall
  MUST NOT be applied to them — enforced by T2.1 routing).
- **Edge case:** chunking MUST not split mid-entity so communities can form; use paragraph/heading boundaries.

#### Tasks
1. Chunk the narrative on heading/paragraph boundaries into stable-id docs.
2. Author ≥15 aggregation questions covering themes/factions/conflict.
3. Emit corpus + question set; append PROVENANCE (MIT synthetic).

#### TDD
```
RED:  test_global_dataset_has_at_least_15_global_cases() — asserts ≥15 cases, all stratum global_sensemaking
RED:  test_global_cases_have_no_gold() — asserts every global case gold_chunk_ids.length===0
RED:  test_dulce_corpus_docs_have_stable_unique_ids() — asserts unique non-empty ids
GREEN:  Emit the JSON files
REFACTOR: None expected (data authoring)
VERIFY: pnpm --filter @usetheo/rag test -- build-2wiki-slice
```

#### Concurrency tests

(none — single-threaded)


#### Acceptance Criteria
- [ ] ≥15 global cases, all `stratum='global_sensemaking'`, all `gold_chunk_ids===[]`
- [ ] Operation Dulce corpus committed with unique stable ids; PROVENANCE cites MIT synthetic
- [ ] Pass: lint / size / coverage as T1.1

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- build-2wiki-slice` green
- [ ] Zero type errors / lint warnings
- [ ] File-size budget respected

---

## Phase 2: Gold-free global metric

**Objective:** add the deterministic `communityReportHitRate` metric to the pure eval domain.

### T2.1 — `communityReportHitRate` (provably-non-fallback community-hit)

#### Objective
A pure function that, given per-case retrieved results carrying optional `metadata.community_id`, returns the
fraction of `global_sensemaking` cases whose retrieval contained ≥1 community_id-tagged chunk.

#### Why this step (action + reasoning)
1. **What this step does** — adds `communityReportHitRate(perCase): number` (+ a per-case `isCommunityHit`)
   to a new `community-hit.ts` in the eval domain, re-exported from the barrel.
2. **Why now** — it is the M0 primary global metric (blueprint decision D1); it must be PURE + deterministic so the
   Phase 3 orchestrator (impure) can feed it retrieved results and the metric stays testable without I/O
   (`rules/architecture.md` inner-pure boundary; `rules/testing.md` deterministic).

#### Evidence
The community_id signal exists: `global-retriever.ts` `mapReport` L138 tags `metadata.community_id`; dogfood
`s018/scenario.ts:104-113` uses exactly this "≥1 community_id-tagged chunk = non-fallback" test (Baseline gate).

#### Files to edit
```
packages/core/src/domain/eval/community-hit.ts (NEW) — the pure metric
packages/core/src/domain/eval/community-hit.test.ts (NEW) — RED tests
packages/core/src/domain/eval/index.ts — re-export (additive)
```

#### Deep file dependency analysis
- `community-hit.ts` imports NO I/O (pure); it takes a minimal shape `{stratum, retrieved:[{metadata?:{community_id?:string}}]}[]`.
- `index.ts` (Baseline L18 barrel) gains one additive export line — no existing export changes.

#### Deep Dives
- **Signature:** `isCommunityHit(retrieved: readonly {metadata?:{community_id?:string}}[]): boolean` = `some(r => typeof r.metadata?.community_id === 'string')`. `communityReportHitRate(cases: readonly {stratum?:string; retrieved:…}[]): number` = hits / count over cases where `stratum==='global_sensemaking'`.
- **Invariant:** cases with no global stratum are ignored; empty global set ⇒ return 0 (mirrors `recallAtK` empty-gold ⇒ 0).
- **Edge cases:** missing `metadata`, missing `community_id`, empty retrieved → not a hit.

#### Pseudo-code / Signatures
```pseudocode
function communityReportHitRate(cases): number
  gs = cases.filter(c => c.stratum === 'global_sensemaking')
  if gs.length === 0: return 0
  hits = gs.filter(c => c.retrieved.some(r => typeof r.metadata?.community_id === 'string'))
  return hits.length / gs.length
# Example: 2 global cases, one retrieved has community_id -> 0.5
```

#### Tasks
1. Write `isCommunityHit` + `communityReportHitRate` (pure).
2. Re-export from the eval barrel.

#### TDD
```
RED:  test_hit_rate_counts_only_global_stratum_cases() — factoid cases ignored
RED:  test_hit_when_any_retrieved_chunk_has_community_id() — 1 tagged chunk ⇒ hit
RED:  test_no_hit_when_no_community_id_present() — vector fallback (no community_id) ⇒ not a hit
RED:  test_empty_global_set_returns_zero() — mirrors recallAtK empty-gold
GREEN:  Implement community-hit.ts minimal
REFACTOR: None expected (pure ~15 LoC)
VERIFY: pnpm --filter @usetheo/rag test -- community-hit
```

#### Concurrency tests

(none — single-threaded)


#### Acceptance Criteria
- [ ] All 4 RED tests green
- [ ] `community-hit.ts` is pure (no import of pg / http / fs)
- [ ] Re-exported from `@usetheo/rag/eval`
- [ ] Pass: lint / size / coverage (100% on `community-hit.ts` — critical path)

#### DoD
- [ ] `pnpm --filter @usetheo/rag test -- community-hit` green
- [ ] Zero type errors / lint warnings

---

## Phase 3: Repeatable measurement harness (the walking-skeleton run)

**Objective:** one command ingests the corpus (cost/time profiled) + emits the per-stratum global-vs-vector report.

### T3.1 — `run-v8-scale-eval.ts` orchestrator + `eval:v8-scale` script

#### Objective
An application-layer script that ingests the bounded corpus into a dedicated eval collection with cost/time
profiling, runs `strategy:'global'` AND always-vector retrieval per case, computes per-stratum metrics
(recall@k for factoid via `runEvaluation`; `communityReportHitRate` for global via T2.1), and emits a
committed JSON report + prints the summary. Repeatable from `pnpm --filter @usetheo/rag eval:v8-scale`.

#### Why this step (action + reasoning)
1. **What this step does** — composes the impure ingest + retrieval (like the existing `run-live.ts`) and
   feeds pure results into the domain metrics, emitting `{per_stratum:{global_sensemaking:{global_hit_rate,vector_hit_rate},local_fact:{recall_global,recall_vector},multi_hop:{…}}, cost:{tokens,usd,elapsed_ms}, counts:{docs,chunks,communities}}`.
2. **Why now** — this is the walking-skeleton deliverable: ONE repeatable run proving the harness works
   end-to-end (M0 DoD #4). It wires the Phase 1 corpus + Phase 2 metric together; without it the corpus +
   metric are unwired leaves (wiring triad caller).

#### Evidence
Existing orchestrator pattern: `packages/core/eval/run-live.ts:50` (`runEvaluation` caller); the ingest +
community-build entry: `packages/api/src/worker-stage-executor.ts:315-360` (communities + reports stages emit
`_tokens` metrics — the D3 cost source, Baseline ingest).

#### Files to edit
```
packages/core/eval/run-v8-scale-eval.ts (NEW) — the orchestrator
packages/core/tests/integration/eval/v8-scale-eval.integration.test.ts (NEW) — end-to-end on a tiny fixture
packages/core/package.json — add script "eval:v8-scale"
CHANGELOG.md — [Unreleased] entry
```

#### Deep file dependency analysis
- Reuses `runEvaluation` (`evaluator.ts`, no change) for factoid strata; `communityReportHitRate` (T2.1) for
  global; the real global/vector retrievers (composition root, like `run-live.ts`). It is an application script
  (impure) — allowed to import pg/http per `rules/architecture.md` composition-root exception.
- The integration test uses a TINY fixture (2–3 docs) so it runs in CI without the full-corpus OpenAI cost.

#### Deep Dives
- **Report shape:** per-stratum `{recall_global?, recall_vector?, global_hit_rate?, vector_hit_rate?}` +
  `cost:{tokens_in,tokens_out,usd,elapsed_ms}` + `counts:{docs,chunks,communities}`.
- **Invariant:** factoid strata get recall (gold present); global gets community-hit (no gold) — the router
  MUST NOT apply recall to global cases (enforced by stratum routing).
- **DIP seam (EC-1):** `runV8ScaleEval` takes an INJECTED retrieval function `retrieve(question, strategy) →
  {chunk_id, metadata?}[]` (mirrors `run-live.ts`'s injected configs). The routing test
  `v8_scale_eval_routes_metric_by_stratum` passes a FAKE deterministic `retrieve` (no OpenAI/Postgres) to
  prove stratum→metric routing purely; only `v8_scale_eval_emits_per_stratum_report` injects the REAL
  retriever over the tiny fixture. This keeps the load-bearing routing correctness deterministic + cheap.
- **Edge cases:** ingest failure (a doc never reaches ready) → the case is `errored`, excluded from means
  (mirrors `ConfigReport` honesty, `types.ts:56-66`); zero communities formed → global_hit_rate legitimately
  low (Unresolved Q2 — a valid observation, not a failure).

#### Pseudo-code / Signatures
```pseudocode
async function runV8ScaleEval(deps): Report
  t0 = now
  collectionId = ingestCorpus(deps, corpus)            # profile tokens/usd via emitted _tokens metrics
  factoid = runEvaluation(factoidDataset, {global,vector})   # recall@k per factoid stratum
  globalCases = for c in globalDataset.cases:
                  { stratum, retrieved: await retrieve(c.question, strategy) }  # for strategy in {global,vector}
  globalHit = communityReportHitRate(globalCases[global]); vectorHit = communityReportHitRate(globalCases[vector])
  return assemble(factoid, globalHit, vectorHit, cost=now-t0+tokens, counts)
```

#### Tasks
1. Ingest the corpus into a dedicated eval collection; capture cost/time + counts.
2. Run factoid recall (global vs vector) via `runEvaluation`.
3. Run global cases through global + vector retrieval; compute `communityReportHitRate` for each.
4. Emit the committed report + print summary; add the `eval:v8-scale` script.
5. Update CHANGELOG `[Unreleased]`.

#### TDD
```
RED:  v8_scale_eval_emits_per_stratum_report() — [integration] on a tiny 2-3 doc fixture, asserts the report has per_stratum keys for all 3 strata + cost + counts, with global measured by hit-rate (not recall) and factoid by recall
RED:  v8_scale_eval_routes_metric_by_stratum() — [unit] with an INJECTED fake retrieve (no I/O, per EC-1 DIP seam), asserts global cases get global_hit_rate (recall_global undefined) and factoid cases get recall (global_hit_rate undefined)
GREEN:  Implement run-v8-scale-eval.ts minimal (retrieve injected via deps)
REFACTOR: extract report-assembly helper if >500 LoC risk; else None
VERIFY: pnpm --filter @usetheo/rag test:integration -- v8-scale-eval
```

#### Concurrency tests

(none — single-threaded) — the orchestrator's new code is sequential await; it reuses the EXISTING async ingest worker (already concurrency-tested), introducing no new shared-state concurrency primitive.


#### Acceptance Criteria
- [ ] `v8_scale_eval_emits_per_stratum_report` (integration) green on a tiny fixture
- [ ] The report routes metric by stratum (recall for factoid, hit-rate for global)
- [ ] `pnpm --filter @usetheo/rag eval:v8-scale` runs end-to-end (the once-run full evidence recorded)
- [ ] Cost/count metrics observed non-zero in the run (runtime-metric proof)
- [ ] The run records actual cost/time vs the declared budget (≤20 min, ≤$5) — a WARN if exceeded (EC-2)
- [ ] The routing test uses an injected fake retriever (deterministic, no OpenAI) (EC-1)
- [ ] Pass: lint / size (≤500 LoC — split report-assembly if needed) / coverage ≥90% on changed files

#### DoD
- [ ] `pnpm --filter @usetheo/rag test:integration -- v8-scale-eval` green
- [ ] Zero type errors / lint warnings
- [ ] CHANGELOG updated
- [ ] File-size budget respected

---

## Coverage Matrix

| # | Gap / Requirement (M0 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Committed PUBLIC corpus (license-checked) + provenance | T1.1, T1.2 | 2Wiki slice (Apache-2.0) + Operation Dulce (MIT) committed with PROVENANCE.md |
| 2 | Committed global question set (≥15) with graded gold + strata labels | T1.1, T1.2 | Factoid cases with minted gold ids (T1.1) + ≥15 global cases no-gold (T1.2), all stratum-labeled |
| 3 | Corpus ingests into a dedicated eval collection within a declared cost/time budget; counts recorded | T3.1 | Orchestrator ingests + profiles cost/time (D3) + records docs/chunks/communities counts |
| 4 | Repeatable measurement script emitting per-stratum recall for global AND vector | T3.1 + T2.1 | `eval:v8-scale` emits per-stratum: recall@k (factoid) + community-hit (global, per D1 — recall unmeasurable for global) for global AND vector |
| 5 | Wiring triad (single command, committed output, metrics observed) | T3.1 | Caller = `eval:v8-scale` command; boundary = integration test; runtime metric = cost/count observed non-zero |
| 6 | Gold-free global metric (blueprint D1) | T2.1 | `communityReportHitRate` pure + deterministic + unit-tested |

**Coverage: 6/6 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm --filter @usetheo/rag test` + `test:integration` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag lint`
- [ ] File-size budget respected (≤500 LoC per file, `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Rule 6)
- [ ] Backward compatibility preserved (no change to `recallAtK` / `runEvaluation` / `EvalDataset` signatures)
- [ ] Plan-specific: the committed corpus is ≤~2MB + license-clean; the global set is ≥15 no-gold cases; the DoD "recall" is satisfied per-stratum (recall factoid + community-hit global, blueprint decision D1)
- [ ] Runtime-metric proof — the cost/count metrics are observed non-zero in the T3.1 integration run
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged

## Failure scenarios (when I/O external)

The Phase 3 orchestrator touches external I/O (Postgres for ingest/community counts, the ingest worker →
OpenAI for extraction, HTTP/retrieval). Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Postgres (eval collection) | ingest doc never reaches `ready` (extraction stall) | integration fixture with a doc that times out the ready-poll | the case is marked `errored` + excluded from means (per `ConfigReport` honesty, `types.ts:56-66`); the run does NOT crash |
| OpenAI (LLM extraction) | rate-limit / transient error during corpus ingest | reuse the existing worker retry; the orchestrator surfaces partial-ingest counts | partial ingest recorded honestly in `counts`; global_hit_rate computed over what ingested; no fabricated metric |
| Global retriever | a global query returns no community report (vector fallback) | a global case over an un-community'd doc | `communityReportHitRate` counts it as NO hit (the provably-non-fallback contract) — a valid honest low signal, not an error |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate the harness runs end-to-end in a real workload.

### Execution
```
pnpm --filter @usetheo/rag test               # unit (builder + community-hit)
pnpm --filter @usetheo/rag test:integration   # v8-scale-eval end-to-end on the tiny fixture
pnpm --filter @usetheo/rag typecheck          # zero type errors
pnpm --filter @usetheo/rag lint               # zero warnings
```

### Acceptance Criteria
- [ ] All test suites green (unit + integration)
- [ ] Coverage ≥ 90% on changed files (100% on `community-hit.ts`)
- [ ] Zero type errors / lint warnings
- [ ] Runtime-metric proof — cost/count observed non-zero in the T3.1 integration run
- [ ] Failure scenarios green — the three rows exercised (errored-case exclusion, partial-ingest honesty, non-fallback = no-hit)

### If Validation Fails
1. Separate plan-caused failures from pre-existing.
2. Fix all plan-caused failures.
3. Re-run the chain.
4. Log pre-existing issues in the PR description.
