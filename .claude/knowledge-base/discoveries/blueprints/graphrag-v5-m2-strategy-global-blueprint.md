# Blueprint — ROADMAP-v5 M2: `strategy:'global'` (global-sensemaking query over community reports)

> Deep-research supplement for M2. Grounded in READ of Microsoft GraphRAG's global-search source
> + a full map of our Retriever port / strategy plumbing / eval-gate. Authored 2026-07-12 (DISCOVER
> of v5 M2). M0 shipped communities; M1 shipped per-community LLM reports + embeddings. M2 answers
> corpus-level questions from those reports, GATED on the M19 harness `global_sensemaking` stratum.

## The shape mismatch (load-bearing, honest)

Our `Retriever` DIP port returns `ScoredChunk[]`; MS GraphRAG global search returns a **synthesized
answer** via its own map-reduce (map = scored key-points per report batch; reduce = synthesize
top-ranked points). The map-reduce IS the answer generation — a Retriever cannot faithfully "be"
global search. Two candidate shapes:

- **Option A (RECOMMENDED — honest minimal M2):** `strategy:'global'` = a Retriever that embeds the
  query, cosine-ranks the M1 community reports (reusing `graph_communities.embedding` /
  `graph_community_reports.embedding`), and returns the top-K report texts as `ScoredChunk`s (report
  content = chunk text, cosine = score). The EXISTING Self-RAG/CRAG answer path then synthesizes the
  answer — the map-reduce collapsed into the single answer LLM call. Near-zero new code, reuses M1
  embeddings + the answer path, fits the `ScoredChunk[]` contract + our primitive ("returns chunks;
  Agent/answer-path synthesizes"). **Honest caveat (Rule 3):** it is "global over the top-K most
  query-relevant community reports," NOT MS's whole-corpus map-reduce; it does not scale past one
  answer context window, and it uses embedding-cosine selection (closer to MS *dynamic* selection's
  intent) rather than MS's default shuffle-all-reports map-reduce. Do NOT call it "GraphRAG global
  search" — call it "global-sensemaking retrieval over community reports."
- **Option B (deferred):** a true MS-style map-reduce answer flow (batch reports by token budget →
  one map LLM call per batch producing scored points → filter/sort → one reduce call). Faithful,
  scales past one window, but bypasses the Retriever port entirely (it returns an answer, not chunks
  — violates our primitive), and is a whole new answer sub-system. Out of M2; a later milestone.

## Coverage Corner 1 — Integration tests

- The eval GATE test pattern: `packages/core/tests/integration/eval/graphrag-gate.integration.test.ts`
  (seed corpus → run harness → compare `by_stratum` vs committed baseline → write GO/NO-GO audit).
- Retriever integration tests: `packages/core/tests/integration/retrievers/*.integration.test.ts`
  (isolation, fail-closed). M2's global retriever needs the same (workspace isolation, empty→[], embed
  query, RetrieverError on DB failure).

## Coverage Corner 2 — Dependencies

- **No new external dep.** M2 reuses the injected `Embedder` (query embed, `pgvector` cosine `<=>`),
  the `Retriever` port, the answer path, and M1's report embeddings. `pgvector` already a dep.

## Coverage Corner 3 — Tools

- The eval harness (`evaluator.ts` `runEvaluation(dataset, configs, deps)`) ALREADY supports
  multi-config, but the runner (`run-graphrag-baseline.ts` / `run-live.ts`) wires only ONE config
  (`vector_live` hardcoded). M2 must extend the runner (or a new gate) to score 3 configs.

## Coverage Corner 4 — Techniques (MS global search, cited)

Reference: `references/graphrag/packages/graphrag/graphrag/query/structured_search/global_search/`.

- **Map** (`search.py:142-214`, `_map_response_single_batch` `:216-274`): reports packed into
  token-bounded batches (`max_context_tokens=8000`, `community_context.py:154-186`), forced multi-batch
  for global (`global_search/community_context.py:118`); one parallel LLM call per batch (semaphore 32);
  map prompt (`prompts/query/global_search_map_system_prompt.py:6-85`) → JSON list of `{description,
  score 0-100}`.
- **Reduce** (`search.py:317-420`): flatten all points, filter `score>0`, sort desc, greedily fill
  `max_data_tokens=8000`, one final synthesis LLM call (reduce prompt
  `prompts/query/global_search_reduce_system_prompt.py:6-81`). Fail-closed `NO_DATA_ANSWER` when all
  scores 0.
- **Selection:** default = ALL reports, shuffled (seed 86), `rank>=min_community_rank` (default 0 = no
  filter) — NO embedding similarity. Dynamic (opt-in) = per-community LLM relevance rating. Neither
  uses embedding cosine (our Option A diverges here — cosine is our cheaper query-relevant selection).
- **Level:** a caller parameter (finer = more thorough + more cost); dynamic traverses from level 0.
- **Output:** synthesized markdown ANSWER, not chunks (`search.py:200-201`).
- **Cost:** `num_batches + 1` LLM calls/query (+ per-community rating in dynamic mode).

## ADRs (decisions for the M2 plan)

- **ADR-M2-1 — Option A: `strategy:'global'` as a community-report Retriever (not a map-reduce answer
  flow).** Fits the `ScoredChunk[]` port + our primitive + reuses the answer path with zero pipeline
  rewrite. Alternative Option B (true map-reduce) rejected for M2 (bypasses the port, whole new answer
  subsystem, doesn't fit "returns chunks"). Document the honest caveat (top-K over one window, not
  whole-corpus).
- **ADR-M2-2 — Embedding-cosine selection over M1 report embeddings.** Embed the query (same path as
  the vector retriever: `embedder.embed` → `pgvectorToSql` → `<=>`), cosine-rank community reports at a
  chosen level, return top-K as ScoredChunks. Alternative: MS shuffle-all (rejected — needs map-reduce
  to exceed one window) or LLM-rated selection (rejected — an LLM call per community is the cost M1's
  cache already fought).
- **ADR-M2-3 — Level selection: prefer the coarsest non-trivial level.** Global-sensemaking wants
  corpus-level themes → the coarsest communities (fewest, broadest). Default to level 0 (coarsest, per
  M0's convention); return reports at that level. Alternative: all levels (rejected — dilutes with
  fine-grained sub-communities; a finer level is a later tuning knob).
- **ADR-M2-4 — No pipeline rewrite (reuse M22/M23 strategy threading).** The answer path already
  threads `strategy` through `query.ts` → `retriever.retrieve` → the dispatcher, synthesizing from the
  returned ScoredChunks. M2 only adds `'global'` to the enum (5 files / 7 literals), the dispatcher
  `byStrategy` entry (compile-time-forced by the exhaustive Record), and the retriever. The answer
  cache key already discriminates on strategy (a global answer never served for a vector request).
- **ADR-M2-5 — GATED: multi-config eval on the global-sensemaking stratum; NO-GO is a valid
  completion.** Extend the gate to score 3 configs — `strategy:'global'`, hybrid+rerank, graph-bounded —
  and assert the global config's `by_stratum['global_sensemaking']` beats the max of the other two on
  ≥60% of global cases, with no regression on local_fact/multi_hop. If it loses → a NO-GO audit at
  `knowledge-base/audits/`, flag `off`, code retained (valid completion, like v3 M3/M5). The current
  dataset has only 2 global cases at k=3 (coarse) — M2 likely expands `graphrag-stage1.json` global
  cases for a meaningful win-rate; the comparison configs (hybrid+rerank, graph-bounded) are not wired
  today and must be built into the gate.

## Baseline map (our surface, sha-cited)

| Area | File | sha | M2 extends |
|---|---|---|---|
| Retriever port | `core/.../retrievers/types.ts` | 74d859e | `createGlobalRetriever(): Retriever` |
| strategy enum (5 files/7 literals) | strategy.ts:8, sdk/types.ts:29, mcp/tools.ts:126+152, retrievals.ts:115, answers.ts:138, answers-stream.ts:91 | b832326/1140c75/88ea4fb | append `'global'` lockstep |
| dispatcher | `api/.../providers/retriever-selection.ts` | b832326 | add `global` to `byStrategy` (Record exhaustiveness = compile guard), inject embedder |
| graph retriever analogue | `core/.../retrievers/graph-retriever.ts` | 34a2c38 | mirror; read `graph_community_reports`, embed query, cosine |
| query embed + cosine | `core/.../retrievers/vector-retriever.ts:115-129` | — | same `embedder.embed`+`pgvectorToSql`+`<=>` on report embeddings |
| eval + GATE | evaluator.ts/types.ts 2200187; run-graphrag-baseline.ts/dataset 5102f81; baseline 961a701; gate 0acdbfa | — | multi-config gate on `global_sensemaking`; ≥60% win or NO-GO audit |
| answer path | `core/.../pipeline/answer.ts`, `query.ts:32`, `pipeline/types.ts:110`, `answers.ts:327` | — | NO change — strategy already threaded (zero pipeline rewrite) |
| M1 data source | `graph_community_reports` (schema.ts:491) + `graph_communities` (schema.ts:428) | 13497d2/bce8fe3 | the global retriever's rows (summary + embedding) |

## Honest gaps flagged for the plan

1. The gate infra scores one hardcoded config (`vector_live`) — M2 must wire a multi-config gate (evaluator supports it; runner does not).
2. The dataset has only 2 `global_sensemaking` cases at k=3 — coarse for a ≥60% win-rate; M2 likely expands it.
3. The `global_sensemaking` baseline is all-zeros (vector retrieves none of the global gold docs), so any retrieval beats the *baseline* — but M2's DoD gate is against {hybrid+rerank, graph-bounded}, which are not wired anywhere yet.
4. `strategy:'global'` returning report-as-chunk means `ScoredChunk.document_id`/`document_name` map to the community/report, not a source document — the gate's `matchOn:'document_id'` must be reconciled (the global gold cases may need report-level gold, or a report→source-doc mapping via `source_chunk_ids`).

## Prior art consumed

- `graphrag-sota-blueprint.md` (SHIPPABLE 98.2), `graphrag-v5-m0/m1-*-blueprint.md`.
- References: `references/graphrag/` (global search), our M20 graph-retriever + M22/M23 strategy threading.
