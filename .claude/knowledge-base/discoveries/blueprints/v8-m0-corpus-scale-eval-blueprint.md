# Blueprint: Corpus-scale global-sensemaking evaluation (ROADMAP-v8 M0)

> **Discovery slug:** `v8-m0-corpus-scale-eval` · **Executed:** 2026-07-13 · All 7 research questions `done`
> (0 BLOCKED); every cited `.claude/knowledge-base/references/` path verified present before reading.
> **`/discover-confidence` verdict:** (recorded post-scoring below).

## Context

ROADMAP-v8 M0 needs a corpus-scale global-sensemaking eval to test whether router-selected `strategy:'global'`
beats always-vector at scale (`ROADMAP-v8.md § North-star`). Path-mapping surfaced a measurement-design
tension (recall_at_k needs gold passages; global-sensemaking has none) that this blueprint resolves. Grounded
in `graphrag` (primary), `hipporag`, `lightrag`, `llama-index`, `r2r` and reconciled with `.claude/rules/
testing.md` (deterministic, behavior-first) + `.claude/rules/analysis-golden-rule.md` (PhD-rigor).

## Objective

Let the M0 plan pick — without guessing — the corpus, the question-set construction, and the measurement
design for a reproducible corpus-scale global-vs-vector comparison. The three decisions are in the ADRs.

## Coverage Corner 1 — Integration Tests

How the reference projects TEST/measure retrieval quality (the measurement apparatus M0 must reproduce).

### HippoRAG — Recall@k needs a gold supporting-passage set (Q4)

`RetrievalRecall.calculate_metric_scores` computes `Recall@k = |set(top_k) ∩ set(gold_docs)| / |set(gold_docs)|`
per query, pooled by averaging over `k ∈ {1,5,10,20}` — `.claude/knowledge-base/references/hipporag/src/hipporag/evaluation/retrieval_eval.py:24-74` (intersection at lines 51-56). The **gold structure** it requires
(`get_gold_docs`, `.claude/knowledge-base/references/hipporag/main.py:17-40`): supporting passages derived from
labels — HotpotQA/2Wiki `supporting_facts` → `title\ncontent` (lines 20-26); MusiQue `is_supporting` paragraphs
(lines 27-36). **Verdict: recall_at_k is undefined for open-ended global questions** (no supporting-passage set);
it applies to the FACTOID strata (`local_fact`, `multi_hop`). Base abstraction: `evaluation/base.py`.

### LlamaIndex — the entire gold-label metric family is inapplicable to global (Q5)

`BaseRetrievalEvaluator.evaluate(query, expected_ids, …)` **requires `expected_ids`** and raises
`ValueError` without them — `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/retrieval/base.py:103-107,136-137`. Metric table (all in `.../evaluation/retrieval/metrics.py`):

| Metric | Cite | Needs gold? | Applies to open-ended global? |
|---|---|---|---|
| HitRate | `metrics.py:70-78` | Yes | No |
| MRR | `metrics.py:151-156` | Yes | No |
| Precision | `metrics.py:212-214` | Yes | No |
| Recall | `metrics.py:268-270` | Yes | No |
| AveragePrecision (MAP) | `metrics.py:324-332` | Yes | No |
| NDCG | `metrics.py:414-426` | Yes | No |
| CohereRerankRelevancy | `metrics.py:464-492` | No (reranker judge) | Partial — per-chunk relevance, NOT sensemaking quality |

**Conclusion:** only `CohereRerankRelevancy` is gold-free, but it scores per-chunk topical relevance, not the
comprehensiveness/diversity of a synthesized answer — not a substitute for a global sensemaking metric.

## Coverage Corner 2 — Dependencies

The public corpora the refs ship, and the concrete bounded corpus recommendation (Q6 / EC-2 / EC-3).

Inventory (structure/provenance only per plan ADR D2 — doc counts via `grep -c '"title"'`, no multi-MB bodies read):

| Corpus | Size | Docs | Qs | Type | License | Global-sensemaking fit |
|---|---|---|---|---|---|---|
| Operation Dulce (`.claude/knowledge-base/references/graphrag/docs/data/operation_dulce/`) | 123 KB md (~19,217 words) | 1 novella | 0 | narrative | MIT (`graphrag/LICENSE:1-3`); AI-generated synthetic (`operation_dulce/ABOUT.md:3`) | **Best global base** — cross-cutting themes; needs authored questions |
| HotpotQA (`.claude/knowledge-base/references/hipporag/reproduce/dataset/hotpotqa_corpus.json`) | 6.4 MB | 9,811 | 1,000 | factoid 2-hop, gold `supporting_facts` | repo MIT; upstream CC BY-SA 4.0 | Factoid only |
| 2WikiMultihopQA (`.claude/knowledge-base/references/hipporag/reproduce/dataset/2wikimultihopqa_corpus.json`) | 3.1 MB | 6,119 | 1,000 | factoid multi-hop, gold `supporting_facts` | repo MIT; upstream **Apache-2.0** | Factoid only — cleanest license |
| MusiQue (`.claude/knowledge-base/references/hipporag/reproduce/dataset/musique_corpus.json`) | 6.2 MB | 11,656 | 3,648 | factoid 2-4 hop, gold `is_supporting` | repo MIT; upstream CC BY 4.0 | Factoid only; over EC-3 bound |

**RECOMMENDATION (bounded, committable, license-clean — no external download):** a **hybrid ~300–1000-doc corpus**:
1. **Factoid strata** — a ≤~2 MB slice of **2WikiMultihopQA** (~300–600 passages + ~100 questions with gold `supporting_facts`; Apache-2.0 = cleanest). Ready-made gold chunk ids for recall@k (theo-rag models this: `gold_chunk_ids`, `packages/core/src/domain/eval/types.ts:23`).
2. **Global stratum** — **Operation Dulce** (MIT synthetic, ~19k words, zero PII/licensing risk — `operation_dulce/ABOUT.md:3`) chunked to ~100–300 passages; author **10–20 aggregation questions** ("top N themes / main factions / central conflict"). GraphRAG ships NO global question generator (only `LocalQuestionGen` — see Corner 4 Q3), so the global set is authored using the map/reduce *themes* intent (`graphrag/docs/query/global_search.md:5`).

**Bound (EC-3):** ≤ ~4 MB total, 300–1000 docs, ingest cost estimable under a ceiling. Full MusiQue (11,656 docs / 12.5 MB) rejected.

## Coverage Corner 3 — Tools

How GraphRAG bounds/reports extraction + community-build cost/time at scale (Q7) — the pattern M0 mirrors.

- **`WorkflowProfiler`** — `.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/index/run/profiling.py:14-60`: a context manager wrapping workflow execution with `tracemalloc` + wall clock → `WorkflowMetrics(overall, peak_memory_bytes, memory_delta_bytes, tracemalloc_overhead_bytes)` (lines 34-60). Mirror: wrap ingest/extraction/community-build.
- **`MetricsAggregator`** — `.claude/knowledge-base/references/graphrag/packages/graphrag-llm/graphrag_llm/metrics/metrics_aggregator.py:15-143`: registered derived metrics `_tokens_per_response` (92-99), `_cost_per_response` (102-109), `_compute_duration_per_response` (112-121), `_cache_hit_rate` (124-131), `_failure_rate`/`_retry_rate` (72-89). Mirror: report per-response tokens + USD + latency + cache-hit for M0's cost budget.
- **Token-budget knobs (`GlobalSearchConfig`)** — `.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/config/models/global_search_config.py:11-67`: `data_max_tokens` (34, reduce budget), `max_context_tokens` (30, map budget), `map_max_length`/`reduce_max_length` (38-44), dynamic-community knobs (48-67). The primary cost lever at scale (`docs/query/global_search.md:50`). Mirror: a `max_data_tokens`-style per-query ceiling so the comparison runs under a bounded, reproducible cost.

## Coverage Corner 4 — Techniques

### GraphRAG global search — map-reduce over community reports, OPEN-ENDED (Q1)

Two-step map-reduce (`GlobalSearch.search()` docstring — `.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/query/structured_search/global_search/search.py:148-155`): **MAP** = parallel LLM calls over
token-bounded batches of **community reports** (not raw passages), each returning JSON `points {description, score 0-100}` (`search.py:172-180,276-304`; prompt `.../prompts/query/global_search_map_system_prompt.py:19-21`);
**REDUCE** = pool points, filter `score > 0`, sort desc, pack to `max_data_tokens` (default 8000), synthesize a
markdown narrative (`search.py:333-380`; `.../prompts/query/global_search_reduce_system_prompt.py:6-24`). Context
builder: `.../global_search/community_context.py:56-121`. **Question form = OPEN-ENDED "Whole Dataset Reasoning"**
(*"top 5 themes… baseline RAG performs terribly [on]"* — `.claude/knowledge-base/references/graphrag/docs/query/global_search.md:3-7`); citations are community-report ids, never gold doc ids → **recall@k does not fit this stratum**.

### LightRAG — pairwise LLM-as-judge on global questions (Q2)

`.claude/knowledge-base/references/lightrag/reproduce/batch_eval.py`: judge compares **two** answers on
**Comprehensiveness / Diversity / Empowerment** (`batch_eval.py:26-36`), picks a per-criterion winner + an
**Overall Winner** in forced JSON (`batch_eval.py:38,53-72`), via `gpt-4o-mini` Batch API (78-108). Relative,
pairwise, **no-gold** — the field-standard for open-ended sensemaking. (The sibling
`.claude/knowledge-base/references/lightrag/lightrag/evaluation/eval_rag_quality.py:86-91,421-451` is pointwise
RAGAS needing `ground_truth` — factoid-flavored, not global.)

### GraphRAG question generation — LLM-generated but LOCAL/entity-anchored (Q3)

`LocalQuestionGen.generate()` streams LLM candidate questions split on newlines —
`.claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/query/question_gen/local_gen.py:148-227`;
inputs = `question_history` + LOCAL context (entities/relationships/reports/chunks, `local_gen.py:81-93`;
`.claude/knowledge-base/references/graphrag/docs/query/question_generation.md:8`); prompt asks for questions about
*"the most important… themes"* but entity-anchored (`.../prompts/query/question_gen_system_prompt.py:9-28`).
**There is NO `GlobalQuestionGen`** (dir has only `base.py`, `local_gen.py`) — the global question set must be
authored (reusing the prompt *shape*, not the entity-local context builder).

## Cross-cutting Comparison

| Dimension | GraphRAG | HippoRAG | LightRAG | LlamaIndex |
|---|---|---|---|---|
| Global-sensemaking eval | map-reduce answer; no gold (Q1) | — (factoid) | pairwise LLM-judge (Q2) | — (gold metrics only) |
| Factoid retrieval metric | — | Recall@k on gold passages (Q4) | RAGAS w/ ground_truth | HitRate/MRR/NDCG/Recall (Q5) |
| Gold-free metric | community-report citation | none | pairwise judge (comp/div/emp) | CohereRerank only |
| Cost/time bounding | WorkflowProfiler + MetricsAggregator + max_data_tokens (Q7) | implicit | implicit | — |
| Public corpus | Operation Dulce (1 doc, MIT) | HotpotQA/2Wiki/MusiQue (factoid, big) | sample docs | LlamaDataset examples |

## ADRs

### D1 — Per-stratum measurement design (from Q1/Q2/Q4/Q5)

**Decision:** measure global-vs-vector PER STRATUM. `local_fact` + `multi_hop` (have gold) → **recall@k** (theo-rag
already has `recallAtK` — `packages/core/src/domain/eval/metrics.ts:7-11`). `global_sensemaking` (no gold) → a
**two-tier gold-free** metric: **(primary, deterministic)** the v5-M3 *provably-non-fallback community-report-hit*
proxy — a `strategy:'global'` retrieval returning `metadata.community_id`-tagged rows, NOT a vector fallback
(`packages/core/src/domain/retrievers/global-retriever.ts:82,138`; gate `packages/core/src/domain/eval/gate-verdict.ts:1-56`); **(secondary, WARN-only)** LightRAG-style pairwise LLM-judge (comprehensiveness/diversity/empowerment,
`batch_eval.py:26-72`) as a win-rate over a fixed question set.
**Alternatives rejected:** single recall (unmeasurable on global — Q4/Q5 hard-negative); single LLM-judge
(non-deterministic → violates `testing.md` for factoid strata that already have gold). Reuses existing theo-rag
machinery (Rule 9 / Don't-Reinvent).

### D2 — Bounded hybrid corpus (from Q6 / EC-2 / EC-3)

**Decision:** ≤~2 MB slice of **2WikiMultihopQA** (Apache-2.0, gold `supporting_facts`) for factoid strata +
**Operation Dulce** (MIT synthetic, ~19k words) as the coherent global narrative; author 10–20 aggregation
questions for the global set. All license-clean, already in-repo, committable.
**Alternatives rejected:** full MusiQue (11,656 docs / 12.5 MB — over EC-3 bound); a from-scratch corpus
(KISS/YAGNI — repo already ships license-clean material).

### D3 — Mirror GraphRAG's cost/time bounding (from Q7)

**Decision:** wrap ingest+community-build in a `WorkflowProfiler`-style time+memory capture; register
`MetricsAggregator`-style derived metrics (tokens/USD/latency/cache-hit per response); set a
`max_data_tokens`-style per-query token ceiling — per `analysis-golden-rule.md` PhD-rigor (numbers + methodology).
**Alternatives rejected:** ad-hoc timing (not reproducible); no ceiling (unbounded scale cost).

## Recommendations for the project

1. **M0 DoD refinement (feeds the M0 plan):** the M0 DoD word *"recall"* is too narrow — it is unmeasurable for
   `global_sensemaking` (Q4/Q5). Refine to: *"per-stratum recall@k for the factoid strata; a provably-non-fallback
   community-report-hit rate (primary, deterministic — reusing the v5-M3 GQSR proxy) + an LLM-as-judge pairwise
   win-rate (secondary, WARN-only) for global_sensemaking."* This keeps the v8 north-star measurable + honest.
   NOTE: theo-rag's CURRENT `global_sensemaking` recall (`packages/core/src/domain/eval/types.ts:23` `gold_chunk_ids`)
   demands gold chunk ids even for global — an artificial assignment; the D1 design removes that artificiality.
2. **Corpus:** adopt D2's bounded hybrid; commit it under the eval datasets dir with a provenance note.
3. **Global question set:** author 10–20 open-ended aggregation questions over Operation Dulce (no gold passages;
   scored by the D1 two-tier global metric).
4. **Cost harness:** implement D3's profiling so M0's ingest cost/time budget is measured, not estimated.

## Blocked questions (if any)

None — all 7 answered with real, pre-verified citations.

## Halt-loop progress (audit trail)

- Q1 done (graphrag global search) · Q2 done (lightrag pairwise judge) · Q3 done (graphrag question-gen) ·
  Q4 done (hipporag recall) · Q5 done (llama-index metrics) · Q6 done (corpus inventory + recommendation) ·
  Q7 done (graphrag cost profiling). 0 BLOCKED. All 4 coverage corners populated.

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/v8-m0-corpus-scale-eval-plan.md`
- Edge-case review: `.claude/knowledge-base/reviews/v8-m0-corpus-scale-eval-edge-cases-2026-07-13.md`
- Consumes references: graphrag, hipporag, lightrag, llama-index (under `.claude/knowledge-base/references/`)
- Feeds: ROADMAP-v8 M0 plan (`/to-plan v8-m0-corpus-scale-eval --milestone M0`)
