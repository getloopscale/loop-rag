# Discovery Plan: Evaluation harness for theo-rag (golden set + per-stage metrics)

> **Version 1.0** — Investigate how the two cloned reference RAG stacks that ship an evaluation
> layer — **llama-index** (rich native `evaluation/` module) and **r2r** (Ragas cookbook + retrieval
> test suite) — build a RAG evaluation harness: the golden-dataset format + generation technique, the
> exact retrieval-metric formulas (hit-rate / MRR / precision / recall), the LLM-judge answer metrics
> (faithfulness / correctness), how each is tested deterministically without a live model, and the
> build-vs-buy line (reuse Ragas/DeepEval vs implement the handful of deterministic formulas in-house
> reusing our own BYOK provider). Output blueprint decides theo-rag's eval-harness architecture — the
> #1 gap from `rag-maturity-gap-analysis-2026-07-10.md` and a ROADMAP-v3 M0 candidate.

**Slug:** `eval-harness`
**Owner:** paulohenriquevn
**Created:** 2026-07-10
**Time budget:** 6h (per-project breakdown in ADR D1)

## Context

The maturity gap analysis (`.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`)
identified a **formal evaluation harness** as theo-rag's highest-leverage gap: we have retrieval
(hybrid + pre-filter + rerank) and answer quality (Self-RAG/CRAG) but **no golden-set, per-stage
failure harness** — so we cannot say whether PDF-layout, scale, or chunking is our biggest recall
loss. The Manzke source's central lesson is *"< 30% of RAG deployments included systematic evaluation
from day one; teams optimize on gut feeling instead of evidence."* Building evaluation is cheap (no
GPU, no new service — the opposite of the demand-gated docling backend) and it turns every subsequent
gap decision into an evidence-backed call.

Baseline in this repo (verified 2026-07-10):
- `packages/core/eval/run-fixtures.ts` + `packages/core/eval/fixtures/dataset.json` — a minimal fixture
  runner, NOT a metric harness.
- `scripts/dogfood-retrieval.sh` — one aggregate signal (`retrieval_top1_identity_recall`), stub +
  OpenAI gated; no hit-rate/MRR/faithfulness, no golden set, no regression baseline.

This discovery closes the "how do mature stacks structure a real eval harness?" gap BEFORE we plan the
build. Must respect `rules/testing.md` (deterministic tests, no time/randomness in unit tests — the
eval's LLM-judge tier is the archetypal non-determinism to isolate) and `rules/architecture.md` (DIP —
the judge LLM is injected, reusing our existing provider seam) and Unbreakable Rule 9 (don't reinvent
what Ragas/DeepEval already ship).

## Objective

Enable us to decide theo-rag's eval-harness architecture: dataset format, which metrics we implement
in-house (deterministic) vs consume from a library (LLM-judge), how the harness runs deterministically
in CI, and where the regression baseline lives.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for llama-index + r2r
- [ ] Recommendations section provides ≥ 1 concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/evaluation/` (incl. `retrieval/`), `llama-index-core/tests/evaluation/` | PRIMARY — richest native eval module: metric formulas, evaluators, dataset generation, deterministic tests |
| `.claude/knowledge-base/references/r2r/` | `docs/cookbooks/evals.md`, `py/tests/integration/test_retrieval.py`, `py/tests/unit/retrieval/` | SECONDARY — the "consume Ragas" build-vs-buy path + how a peer RAG API tests retrieval |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/anythingllm/` | No eval/benchmark/golden module found (grep returned empty 2026-07-10) — nothing to learn here. See ADR D2. |
| `llama-index/docs/`, `llama-index/llama-index-integrations/` (except where a metric is defined) | Marketing/examples; the source of truth is `llama-index-core/.../evaluation/` |
| `r2r/py/core/`, `r2r/js/` | The eval learning is the Ragas cookbook + retrieval tests, not r2r's own engine |
| Any `.venv/`, `dist/`, `node_modules/`, `__pycache__/` | Build artifacts |
| Any project NOT cloned into `.claude/knowledge-base/references/` (e.g. ragas source, DeepEval) | Cross-Project Rule: never claim a feature without reading cloned source. Ragas is studied only via r2r's cookbook usage. |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** llama-index: 4h (PRIMARY — native eval module). r2r: 2h (SECONDARY — Ragas cookbook +
retrieval tests). anythingllm: 0h (excluded, D2).

**Rationale:** llama-index ships the deepest first-party eval module (metric classes + evaluators +
dataset generation + deterministic tests), so it earns the deepest dive; r2r shows the alternative
"consume Ragas" path + peer retrieval-test patterns in a compact cookbook.

**Alternatives considered:** equal 3h/3h split (rejected — r2r's eval surface is one cookbook + tests,
does not need 3h); llama-index-only (rejected — misses the build-vs-buy Ragas signal r2r gives).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3
consecutive retries with different query variants, mark the question BLOCKED with reason "Fase A
exhausted — no hotspots found" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N
questions pending, mark all remaining questions for that project BLOCKED with reason "budget
exhausted" and continue. If every remaining project is `done`/`blocked`, emit
`<promise>BLUEPRINT_BLOCKED</promise>` with the honest report — never `BLUEPRINT_COMPLETE` from a
blocked state.

**Anti-pattern:** NEVER fabricate Fase B answers to close a Fase-A-exhausted question (Rule 3).

**Consequences:** the halt-loop stops on budget exhaustion; blocked questions surface in the
blueprint's `## Blocked questions` section as next-discovery seed.

### D2 — anythingllm excluded from eval scope

**Decision:** anythingllm contributes zero questions; it is out-of-scope for this discovery.

**Rationale:** a filesystem scan for `eval|benchmark|golden|groundtruth` under
`.claude/knowledge-base/references/anythingllm/` returned no evaluation module (2026-07-10). anythingllm
is a chat-UI product, not an eval-instrumented RAG library. Including it would violate "no premature
conclusions" — there is nothing to read.

**Alternatives considered:** force a question about anythingllm's manual QA (rejected — no source
artifact to cite; would risk a fabricated citation).

**Consequences:** the four corners are covered by llama-index + r2r alone; the blueprint's cross-cutting
table has two columns, not three.

### D3 — Investigation depth: read eval module files end-to-end

**Decision:** Read each in-scope eval file end-to-end (they are small, ~100–250 LoC), not grep-only.

**Rationale:** the core value is the exact metric formula, the evaluator's pass/fail threshold, and the
deterministic test seam — all of which require reading the method body + its test, not just a symbol
name. Per `rules/testing.md`, we specifically need to see HOW they isolate LLM non-determinism.

**Consequences:** deeper per-file cost, bounded by D1 budgets; blueprint citations are line-exact.

### D4 — The load-bearing distinction: deterministic metrics vs LLM-judge metrics (build-vs-buy)

**Decision:** Every question must classify what it finds as either the DETERMINISTIC tier (retrieval
metrics: hit-rate / MRR / precision / recall — pure set/rank math, no model, CI-runnable without an API
key) or the LLM-JUDGE tier (faithfulness / correctness — needs a model). The blueprint MUST decide, per
tier: implement in-house (reusing our own embedder/LLM provider seam) vs consume a library
(Ragas/DeepEval).

**Rationale:** this is the parsimony-ladder decision (Rule 9 + Rule 10). The deterministic formulas are
~5–10 lines each and add zero dependency + zero non-determinism — implementing them in-house is likely
KISS-correct. The LLM-judge tier is where a library might pay off OR where our existing BYOK provider
seam already suffices. Conflating the two tiers is how RAG evals become flaky, API-key-gated, and
un-runnable in CI.

**Alternatives considered:** treat all metrics uniformly (rejected — forces an LLM dependency onto
retrieval metrics that need none); adopt Ragas wholesale (rejected pre-evidence — Rule 9 says evaluate,
not assume; r2r's cookbook is exactly the evidence to weigh).

**Consequences:** the blueprint's recommendation is split by tier; determinism + zero-dep is preserved
for the retrieval tier regardless of the judge-tier decision.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — map) | Fase B (deep — Read) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does llama-index test its evaluators **deterministically** without a live LLM? (mock/patch of the LLM call, canned responses, fixture datasets) | tests | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/evaluation/` | `Grep -nE "Mock\|patch\|MockLLM\|def test_" llama-index/llama-index-core/tests/evaluation/test_base.py test_dataset_generation.py` | Read each test + its fixture/mocking setup; capture how the LLM call is stubbed and what is asserted | Table: test → mocking technique → assertion, with `path:line` per row |
| Q2 | How does r2r test retrieval quality and structure its retrieval test fixtures/conftest? | tests | `.claude/knowledge-base/references/r2r/py/tests/` | `Grep -nE "def test_\|fixture\|conftest\|expected\|assert" r2r/py/tests/integration/test_retrieval.py r2r/py/tests/unit/retrieval/conftest.py` | Read the retrieval test bodies + conftest fixtures; capture the deterministic vs live split | Table: test → fixture → assertion type + citations |
| Q3 | What does the eval add in **dependencies** — do the retrieval metrics need ANY lib (or are they pure math), and does the answer-judge tier reuse a provider vs pull Ragas/DeepEval? | deps | `.claude/knowledge-base/references/r2r/`, `.claude/knowledge-base/references/llama-index/` | `Grep -nE "import\|ragas\|from ragas\|langchain" r2r/docs/cookbooks/evals.md` AND `head -20 llama-index/llama-index-core/llama_index/core/evaluation/retrieval/metrics.py` (imports) | Read the import blocks; classify each metric as pure-math (zero dep) vs LLM-judge (provider/lib dep) | Dependency table per tier (deterministic vs judge) + versions + citations |
| Q4 | What is the golden-**dataset** format and generation technique? (human-curated JSON vs synthetic Q-from-nodes) | tools | `.claude/knowledge-base/references/llama-index/` | `Grep -nE "class QueryResponseDataset\|class DatasetGenerator\|def generate\|from_json\|to_json" llama-index/llama-index-core/llama_index/core/evaluation/dataset_generation.py` | Read `QueryResponseDataset` + `DatasetGenerator`; capture the JSON schema + the synthetic-generation prompt/flow | Dataset JSON schema + generation flow (synthetic vs curated) + citations |
| Q5 | What is the harness **runner** shape end-to-end + where does the regression baseline live? (r2r's Ragas cookbook flow: dataset → collect responses → score → report) | tools | `.claude/knowledge-base/references/r2r/docs/cookbooks/evals.md` | SKIP Fase A — text-shape. Read `evals.md` fully; cross-ref our `packages/core/eval/run-fixtures.ts` | Read the cookbook end-to-end; extract the runner steps + output/report shape | Step-by-step runner flow + baseline storage shape + citations |
| Q6 | What are the exact **deterministic retrieval-metric formulas**? (HitRate, MRR, Precision, Recall — the `.compute()` bodies) | techniques | `.claude/knowledge-base/references/llama-index/` | `Grep -nE "class HitRate\|class MRR\|class Precision\|class Recall\|def compute" llama-index/llama-index-core/llama_index/core/evaluation/retrieval/metrics.py` | Read each metric class `.compute()` body; transcribe the formula + inputs (retrieved_ids vs expected_ids) | Per-metric formula table (inputs → math → score) + citations |
| Q7 | What is the **LLM-judge answer-metric** shape + per-stage decomposition? (FaithfulnessEvaluator / CorrectnessEvaluator / RelevancyEvaluator — the prompt + the pass/fail threshold + score) | techniques | `.claude/knowledge-base/references/llama-index/` | `Grep -nE "class .*Evaluator\|def evaluate\|passing\|score=\|PASSING" llama-index/llama-index-core/llama_index/core/evaluation/faithfulness.py correctness.py relevancy.py` | Read each evaluator's `evaluate()` + its prompt template; capture the score (binary 1.0/0.0 vs graded) + threshold | Per-evaluator table: input → judge prompt → score/threshold + citations |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1, Q2 | Covered |
| Dependencies | Q3 | Covered |
| Tools | Q4, Q5 | Covered |
| Techniques | Q6, Q7 | Covered |

**Coverage: 4/4 corners covered (100%)** — 7 questions total (within 5–10 budget); max 2 per corner.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | The `.claude/knowledge-base/references/{project}/{path}` in the question's Fase A/B exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 empty retries, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | Blueprint section for Qx has ≥ 1 `references/` citation | Re-iterate Qx (1 retry max) |
| D4 tier tag | Every metric/technique found is tagged DETERMINISTIC or LLM-JUDGE | Re-read the metric body to classify before closing Qx |
| Per-project time budget | Budget not exhausted | On exhaustion, mark remaining Qx for that project BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners have populated sections | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] Q1–Q7 answered OR explicitly BLOCKED with reason
- [ ] All four coverage corners have populated blueprint sections
- [ ] Every citation points to a real `.claude/knowledge-base/references/{...}` path
- [ ] Each metric/technique tagged DETERMINISTIC vs LLM-JUDGE (D4)
- [ ] ≥ 1 ADR in the blueprint synthesizes the build-vs-buy decision per tier
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/eval-harness-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference ≥ 1 project-rule principle (Rule 9 Don't-Reinvent + KISS in D4; `testing.md` determinism in D3)
