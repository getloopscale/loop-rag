# Discovery Plan: Corpus-scale global-sensemaking evaluation (ROADMAP-v8 M0)

> **Version 1.1** (v1.0 → v1.1: absorbed edge-cases EC-1 per-stratum measurement, EC-2 Q6 corpus
> recommendation, EC-3 bounded-corpus checkpoint — see `reviews/v8-m0-corpus-scale-eval-edge-cases-2026-07-13.md`) — Investigate how SOTA GraphRAG systems build a CORPUS-SCALE global-sensemaking
> evaluation, to de-risk ROADMAP-v8 M0 (the eval harness). In scope: `graphrag` (primary), `hipporag`,
> `lightrag`, `llama-index`, `r2r` under `.claude/knowledge-base/references/`. Expected output: a blueprint
> that answers three design questions the M0 plan cannot guess — (a) WHICH public scale corpus + question
> type, (b) the global-sensemaking measurement DESIGN (the recall_at_k-vs-LLM-judge tension surfaced during
> path-mapping), and (c) the at-scale ingest cost/profiling pattern.

**Slug:** `v8-m0-corpus-scale-eval`
**Owner:** usetheodev
**Created:** 2026-07-13
**Time budget:** 6h (per-project breakdown in ADR D1)

## Context

ROADMAP-v8 (`ROADMAP-v8.md § North-star`) asks whether router-auto-selected `strategy:'global'` beats
always-vector on `global_sensemaking` **at corpus scale** — the reopen trigger every v5/v6/v7 audit recorded
(e.g. `ROADMAP-v7.md` M7 Outcome: STAY, "reopen trigger recorded (larger corpus …)"). M0's DoD requires a
committed PUBLIC corpus + a global-sensemaking question set with graded gold + a repeatable measurement of
"per-stratum recall for `strategy:'global'` AND always-vector" (`ROADMAP-v8.md § M0`).

A path-mapping pass over the references surfaced a **methodological tension the M0 plan must resolve before
any code**: the GraphRAG/LightRAG literature evaluates global-sensemaking by **LLM-as-judge pairwise**
comparison on open-ended qualitative dimensions (comprehensiveness / diversity / empowerment —
`lightrag/reproduce/batch_eval.py`), NOT by `recall_at_k` against gold passages, because "what are the
overarching themes?" has no single gold passage set. `recall_at_k` (`hipporag/src/hipporag/evaluation/
retrieval_eval.py`) applies to FACTOID multi-hop QA (HotpotQA-style) with labelled gold passages — a
different question type than global-sensemaking. This discovery resolves which measurement design M0 should
adopt, grounded in the references, respecting `.claude/rules/testing.md` (deterministic, behavior-first)
and `.claude/rules/analysis-golden-rule.md` (PhD-rigor: numbers + methodology + baseline).

## Objective

Produce a blueprint that lets the M0 plan pick — without guessing — the corpus, the question-set
construction protocol, and the measurement design for a reproducible corpus-scale global-vs-vector
comparison. Success criteria:

- [ ] All 7 research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project
- [ ] Recommendations section provides at least one concrete decision proposal per research question (esp. the corpus choice + the measurement design)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/graphrag/` | `packages/graphrag/graphrag/query/`, `packages/graphrag/graphrag/prompts/query/`, `packages/graphrag/graphrag/index/run/`, `packages/graphrag-llm/graphrag_llm/metrics/`, `docs/query/`, `docs/data/` | Primary reference: the global-search + question-gen + cost-profiling source. |
| `.claude/knowledge-base/references/hipporag/` | `src/hipporag/evaluation/`, `reproduce/dataset/`, `main.py` | Recall@k + gold-answer parsing + the public multi-hop QA corpora. |
| `.claude/knowledge-base/references/lightrag/` | `lightrag/evaluation/`, `reproduce/` | The LLM-as-judge pairwise global-question eval protocol. |
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/evaluation/retrieval/` | The retrieval-metric taxonomy (which metrics need gold labels). |
| `.claude/knowledge-base/references/r2r/` | `docs/cookbooks/evals.md` | Production RAG eval integration (context only). |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/*/docs/` marketing/index pages (except the cited `docs/query/` + `docs/data/`) | Not source of truth for methodology. |
| `.claude/knowledge-base/references/*/build/`, `dist/`, `.venv/`, `node_modules/` | Build artifacts. |
| Neo4j / graph-DB backends in any ref | v8 is pgvector-native (locked, `theo-rag/CLAUDE.md`); graph-store internals are out of scope. |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a feature without reading its source. |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** graphrag 3h (primary), hipporag 1h, lightrag 1h, llama-index 0.5h, r2r 0.5h.

**Rationale:** graphrag is THE reference whose thesis v8 tests (global search + community reports + cost
profiling); hipporag/lightrag carry the two competing measurement designs (recall vs LLM-judge);
llama-index is the metric-taxonomy cross-check; r2r is context only.

**Alternatives considered:** equal split (rejected — graphrag deserves the depth); single-project deep-dive
(rejected — the measurement-design decision needs both hipporag and lightrag).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3
consecutive retries with different query variants, mark the question BLOCKED with reason "Fase A exhausted"
and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's budget is exhausted with questions pending,
mark them BLOCKED with reason "budget exhausted" and continue. If every remaining question is `done` or
honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` with the honest report — never
`BLUEPRINT_COMPLETE` from a blocked state.

**Anti-pattern:** NEVER fabricate Fase B answers to close a Fase-A-exhausted question (Rule 3).

**Consequences:** the loop stops on a project at budget exhaustion; blocked questions surface in the
blueprint's `## Blocked questions` section as next-discovery seed.

### D2 — Investigation depth

**Decision:** Read the cited files end-to-end for the methodology questions (Q1–Q5, Q7); for the
corpus-inventory question (Q6) inspect dataset headers + provenance docs only (do NOT read multi-MB corpus
JSON bodies — Glob/head the structure).

**Rationale:** methodology needs full-file intent; corpus inventory needs shape + license + doc-count, not
the payload. Reading a 12MB corpus JSON end-to-end wastes the budget.

**Consequences:** Q6 answers on structure/provenance, not corpus content; sufficient for the corpus choice.

### D3 — Measurement-design is a PER-STRATUM decision, not a single choice (EC-1 absorbed, v1.1)

**Decision:** The blueprint MUST recommend a PER-STRATUM measurement design, not force one metric. The two
families measure different question types: `recall_at_k` (gold passage ids) applies where gold exists —
the FACTOID strata (`local_fact`, `multi_hop`); LLM-as-judge pairwise (comprehensiveness/diversity/
empowerment) OR a provably-non-fallback community-report-hit proxy applies to `global_sensemaking`, which
has NO single gold passage set. The blueprint states the metric per stratum + how global-vs-vector is
compared apples-to-apples for each.

**Rationale:** Path-mapping surfaced (Q2 lightrag LLM-judge on open-ended global vs Q4 hipporag recall on
gold-passage factoid) that a single design mis-measures at least one stratum; the v8 north-star rests on
measuring these correctly. Forcing recall on open-ended global is unmeasurable; forcing LLM-judge on
factoid strata that already have gold is inconsistent.

**Consequences:** Q1, Q2, Q4, Q5 feed this; Recommendations must (a) give the per-stratum metric, (b)
reconcile with the ROADMAP-v8 M0 DoD "recall" wording — flagging a DoD refinement (e.g. "recall for factoid
strata; a provably-non-fallback global-hit / LLM-judge for global_sensemaking") if the single word "recall"
is too narrow. The v5-M3 GQSR "provably-non-fallback" proxy (a `strategy:'global'` retrieval returning a
`metadata.community_id`-tagged report, NOT a vector fallback) is a candidate gold-free global metric already
in theo-rag — the blueprint should evaluate reusing it.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep/grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does GraphRAG's global search produce an "overarching themes" answer (map-reduce over community reports), and what question form does it assume (open-ended vs gold-passage)? | techniques | `.claude/knowledge-base/references/graphrag/` | `grep -rn "class GlobalSearch" .claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/query/structured_search/global_search/` | Read `global_search/search.py`, `global_search/community_context.py`, `prompts/query/global_search_map_system_prompt.py`, `prompts/query/global_search_reduce_system_prompt.py`, `docs/query/global_search.md` | Prose: the map-reduce flow + the (open-ended, non-gold) question form it assumes + citations |
| Q2 | How does LightRAG compare TWO retrieval methods on global questions (the LLM-as-judge pairwise comprehensiveness/diversity/empowerment protocol)? | techniques | `.claude/knowledge-base/references/lightrag/` | SKIP Fase A (single known file) | Read `reproduce/batch_eval.py`, `lightrag/evaluation/eval_rag_quality.py` | The pairwise LLM-judge rubric + prompt shape + how a winner is declared |
| Q3 | How does GraphRAG generate the global QUESTION SET (LLM-generated vs hand-authored) and what inputs it needs? | techniques | `.claude/knowledge-base/references/graphrag/` | `grep -rn "class .*QuestionGen" .claude/knowledge-base/references/graphrag/packages/graphrag/graphrag/query/question_gen/` | Read `query/question_gen/local_gen.py`, `prompts/query/question_gen_system_prompt.py`, `docs/query/question_generation.md` | The question-generation protocol (LLM prompt + entity/context inputs) + whether it targets global vs local |
| Q4 | How does HippoRAG compute Recall@k and what gold structure does it require — i.e. is recall_at_k applicable to open-ended global questions? | tests | `.claude/knowledge-base/references/hipporag/` | `grep -rn "class RetrievalRecall\|def get_gold_answers" .claude/knowledge-base/references/hipporag/src/ .claude/knowledge-base/references/hipporag/main.py` | Read `src/hipporag/evaluation/retrieval_eval.py`, `src/hipporag/evaluation/base.py`, `main.py` (get_gold_answers) | Recall@k formula + the gold-passage-id structure it needs → verdict on applicability to global questions |
| Q5 | What retrieval metrics does llama-index provide (HitRate/MRR/NDCG/Precision/Recall/MAP) and which require gold-passage labels? | tests | `.claude/knowledge-base/references/llama-index/` | `grep -rn "class .*Metric" .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/evaluation/retrieval/metrics.py` | Read `evaluation/retrieval/metrics.py`, `evaluation/retrieval/base.py` | Table: metric → needs gold labels? → applicable to open-ended global? |
| Q6 | What public corpora do the refs ship (Operation Dulce; HotpotQA/2Wiki/MusiQue), with size, doc count, license, question TYPE — AND which to ADOPT/ADAPT for a scale global-sensemaking eval? (EC-2, v1.1) | deps | `.claude/knowledge-base/references/graphrag/`, `.claude/knowledge-base/references/hipporag/` | SKIP Fase A (text/data-shape). `ls -la` + `head` the dataset dirs | Read `graphrag/docs/data/operation_dulce/ABOUT.md`; `head` `hipporag/reproduce/dataset/*.json` (structure only, per D2); check licenses | Table (corpus → size/doc-count → license → question type → fit) PLUS a concrete RECOMMENDATION: which public corpus to adopt/adapt (bounded ~300–1000 docs) + how to derive `global_sensemaking` questions over it via the Q3 question-gen protocol. If none fit ready-made, recommend which to repurpose (e.g. a HotpotQA/Wikipedia passage SET as the document corpus) + the gap. |
| Q7 | How does GraphRAG bound/report extraction + community-build COST + time at scale (WorkflowProfiler, MetricsAggregator, GlobalSearchConfig.max_data_tokens)? | tools | `.claude/knowledge-base/references/graphrag/` | `grep -rn "class WorkflowProfiler\|class MetricsAggregator\|max_data_tokens" .claude/knowledge-base/references/graphrag/packages/` | Read `packages/graphrag/graphrag/index/run/profiling.py`, `packages/graphrag-llm/graphrag_llm/metrics/metrics_aggregator.py`, `packages/graphrag/graphrag/config/models/global_search_config.py` | The cost/time profiling pattern + token-budget knob to mirror for M0's cost/time budget |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4, Q5 | Covered |
| Dependencies | Q6 | Covered |
| Tools | Q7 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | every `.claude/knowledge-base/references/{...}` path declared in Qx exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 retries empty, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Measurement-design (D3) | Blueprint states a PER-STRATUM metric recommendation with citations from BOTH hipporag (Q4) and lightrag (Q2) | Refuse to close Q2/Q4 until both cited |
| Corpus bound (EC-3) | Q6's corpus recommendation includes a BOUNDED doc-count/size (~300–1000 docs, ≤ ~10MB committable, ingest cost estimable under a ceiling) with provenance | Refuse to close Q6 until the bound is stated (a full multi-thousand-passage corpus is rejected) |
| Per-project time budget | Project budget not exhausted | When exhausted, mark remaining Qx BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners have populated blueprint sections | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 7 research questions answered OR explicitly BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation points to a real `.claude/knowledge-base/references/{...}` path
- [ ] The blueprint resolves the recall-vs-LLM-judge measurement-design tension (D3) with a concrete M0 recommendation
- [ ] At least one ADR section in the blueprint synthesizes decisions taken
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/v8-m0-corpus-scale-eval-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one project rule (`testing.md`, `analysis-golden-rule.md`) or principle (KISS/YAGNI/DRY)
