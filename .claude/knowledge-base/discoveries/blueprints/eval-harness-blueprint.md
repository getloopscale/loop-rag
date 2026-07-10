# Blueprint: Evaluation harness for theo-rag

**Slug:** `eval-harness`
**Discovery plan:** `.claude/knowledge-base/discoveries/plans/eval-harness-plan.md`
**Executed:** 2026-07-10
**`/discover-confidence` verdict:** SHIPPABLE (97.6)
**References investigated:** `llama-index` (primary), `r2r` (secondary). anythingllm excluded (ADR D2 — no eval module).

## Context

theo-rag's #1 maturity gap (`.claude/knowledge-base/competitive/rag-maturity-gap-analysis-2026-07-10.md`)
is the absence of a **formal, per-stage evaluation harness**: we have hybrid retrieval + pre-filter +
rerank and Self-RAG/CRAG answer quality, but no golden set + metrics to say whether a recall loss comes
from ingestion, retrieval, or answer generation. This discovery investigates how the two cloned
references that ship an eval layer (`llama-index`, `r2r`) structure theirs, to decide theo-rag's harness
architecture before we plan the build. Current baseline: `packages/core/eval/run-fixtures.ts` (a fixture
runner, not a metric harness) + `scripts/dogfood-retrieval.sh` (one aggregate signal, no golden set).

## Objective

Decide theo-rag's eval-harness architecture: which metrics we implement in-house (deterministic) vs
consume from a library (LLM-judge), the golden-dataset format, how the harness runs deterministically in
CI, and where the regression baseline lives.

## Executive summary

Both mature stacks converge on the **same two-tier structure** the plan's ADR D4 predicted:

1. **DETERMINISTIC tier — retrieval metrics** (hit-rate / MRR / precision / recall / NDCG). Pure
   set/rank math over `retrieved_ids` vs `expected_ids`. **Zero LLM, zero API key, zero new
   dependency, fully CI-runnable.** llama-index implements them in ~40 lines each and tests them with
   plain parametrized assertions — **no mock at all** (`test_metrics.py`). This is the strongest
   determinism evidence in either repo.
2. **LLM-JUDGE tier — answer metrics** (faithfulness / correctness / relevancy). A model grades the
   answer against contexts/reference. Binary `1.0/0.0` (faithfulness, relevancy) or graded `1–5` with
   a `≥ 4.0` passing threshold (correctness). Tested by **mocking the LLM** with canned concatenation
   responses (`MockLLM` via a `patch_llm_predictor` fixture).

**Build-vs-buy recommendation (Rule 9 + KISS):**
- **DETERMINISTIC tier → implement in-house.** The formulas are ~10 lines each, pure TS, zero dep,
  zero non-determinism. Copying a library here would violate KISS. This tier ships first and gives us
  the golden-set regression signal that the gap analysis said we lack.
- **LLM-JUDGE tier → reuse our own provider seam, do NOT adopt Ragas as a runtime dep.** r2r itself
  proves the point: Ragas is **cookbook-only** — it is NOT in `r2r/py/pyproject.toml` (`ragas` count =
  0). The judge prompts are simple YES/NO or 1–5 templates; our existing BYOK LLM provider already
  covers the model call. Adopting Ragas/DeepEval would pull a heavy transitive tree (langchain-openai
  et al.) for what is a ~3-prompt feature.
- **Golden dataset → the `QueryResponseDataset` shape** (`{queries:{id→q}, responses:{id→a}}` JSON) is
  a clean, minimal on-disk format to copy; generation can be human-curated first (YAGNI on the
  synthetic `DatasetGenerator` until we need scale).

---

## Coverage Corner 1 — Integration Tests

**How the references test the eval boundary deterministically.**

### llama-index (Q1)

- **Retrieval metrics need NO mock — pure-math parametrized tests.** `test_metrics.py` imports only the
  metric classes and calls `.compute()` directly with explicit expected values (e.g. MRR case asserts
  `(1/1 + 1/2 + 1/3)/3`). No `patch_llm_predictor` dependency. Citation:
  `llama-index/llama-index-core/tests/evaluation/test_metrics.py` (HitRate/MRR/Precision/Recall/NDCG +
  exception tests for `None`/empty ids). **This is the determinism model theo-rag should copy for its
  retrieval tier.**
- **LLM-judge tests mock the model.** A `MockLLM` is installed by monkeypatching `LLMPredictor.predict`
  / `apredict` (`llama-index/llama-index-core/tests/conftest.py:61-97`). The mock returns predictable
  concatenations keyed by `PromptType` (`llama-index/llama-index-core/tests/mock_utils/mock_predict.py:167-242`)
  so the assertion is deterministic without an API key.
- **Dataset-generation test** patches the same predictor and asserts the concatenation logic
  (`llama-index/llama-index-core/tests/evaluation/test_dataset_generation.py`).

### r2r (Q2)

- **Two-layer split.** Unit tests use mocked providers returning canned scored results
  (`r2r/py/tests/unit/retrieval/conftest.py` — `mock_providers` returns 5 results with scores
  0.95→0.75); integration tests hit a **live server** at `http://localhost:7272`
  (`r2r/py/tests/integration/conftest.py:79-82`, session-scoped `RetryableR2RClient`).
- **Assertions are existence + count + specific-id + threshold**, not fuzzy: `len(results)==0` for a
  nonsense query, `len(...chunk_search_results)==1` under `limit=1`, offset produces different results,
  collection-id filters yield exact counts (3 / 4 / 0) — `r2r/py/tests/integration/test_retrieval.py`.
- **Takeaway:** the deterministic assertions live in the unit tier with mocked providers; the live tier
  needs a running service. theo-rag already has this shape (`scripts/dogfood-retrieval.sh` stub tier vs
  OpenAI-gated tier) — the eval harness formalizes it with real metrics.

---

## Coverage Corner 2 — Dependencies

**What the eval actually costs in dependencies (Q3).**

- **r2r's eval is Ragas-based but Ragas is COOKBOOK-ONLY.** `r2r/docs/cookbooks/evals.md:17` installs
  it ad-hoc: `%pip install ragas langchain-openai -q` — **unpinned**, and **`ragas` does NOT appear in
  `r2r/py/pyproject.toml`** (grep count = 0). So even a Ragas-using peer does not take it as a runtime
  dependency. Strong evidence for the "reuse provider, don't adopt Ragas" recommendation.
- **llama-index's deterministic retrieval metrics import no LLM** — pure Python/set math
  (`llama-index/llama-index-core/llama_index/core/evaluation/retrieval/metrics.py`). Zero dependency
  footprint for the DETERMINISTIC tier.

### D4 tier classification of every metric found

| Metric | Source | Tier | Needs API key? |
|---|---|---|---|
| HitRate, MRR, Precision, Recall, NDCG | llama-index `retrieval/metrics.py` | **DETERMINISTIC** | No |
| BleuScore | r2r cookbook `evals.md:203-210` | **DETERMINISTIC** | No |
| Faithfulness | llama-index `faithfulness.py` / Ragas | **LLM-JUDGE** | Yes |
| Correctness | llama-index `correctness.py` | **LLM-JUDGE** | Yes |
| Relevancy / AnswerRelevancy | llama-index `relevancy.py` / Ragas | **LLM-JUDGE** | Yes |
| ContextPrecision, AspectCritic | r2r cookbook `evals.md:144,221` | **LLM-JUDGE** | Yes |

**For theo-rag:** the DETERMINISTIC tier is **zero new npm dep** (pure TS math, like the M4/M10 knobs).
The LLM-JUDGE tier reuses the **existing embedder/LLM provider seam** (`packages/api/src/server/providers/`)
— no ragas/deepeval.

---

## Coverage Corner 3 — Tools

**The dataset format + the runner flow (Q4, Q5).**

### Golden-dataset format (llama-index, Q4)

- **On-disk schema** (`llama-index/llama-index-core/llama_index/core/evaluation/dataset_generation.py:52-110`):
  ```json
  { "queries":   { "<id>": "<query text>" },
    "responses": { "<id>": "<reference answer>" } }
  ```
  `QueryResponseDataset` with `save_json`/`from_json` and `from_qr_pairs(list[(q,a)])`. Minimal, keyed
  by shared id. **theo-rag can copy this exact shape** (extend with `expected_chunk_ids` per query for
  the retrieval tier — llama-index's retrieval evaluator carries expected ids separately).
- **Synthetic generation** (`DatasetGenerator`, same file, lines 117-322): per node → build a
  SummaryIndex → LLM generates N questions from the node's text (prompt: "generate only questions based
  on the context") → optional second LLM pass generates answers. **YAGNI note:** start human-curated;
  add synthetic generation only when the golden set must scale.

### Runner flow (r2r cookbook, Q5)

Ordered flow from `r2r/docs/cookbooks/evals.md`:
1. Prepare dataset — `questions[]` + `references[]` (ground-truth) — `evals.md:80-90`.
2. Collect RAG responses from the `/rag` endpoint into `r2r_responses[]` — `evals.md:98-107`.
3. Transform to eval format — `transform_to_ragas_dataset(user_inputs, r2r_responses, references)` →
   `EvaluationDataset(features=[user_input, retrieved_contexts, response, reference])` — `evals.md:115-125`.
4. Score — instantiate metrics with an injected judge LLM (`ChatOpenAI(gpt-4o-mini)` wrapped) and call
   `evaluate(dataset, metrics=[AnswerRelevancy, ContextPrecision, Faithfulness])` — `evals.md:142-149`.
5. Report — `results.to_pandas()` → columns = the four dataset fields + one column per metric —
   `evals.md:164-172`.

**Regression baseline: NONE in either repo** — both are notebook/suite runs with no persisted baseline.
This is a **genuine gap to design ourselves**: theo-rag should persist each run as a JSON baseline
(reuse the existing `.claude/knowledge-base/dogfood/evidence/{...}.json` evidence pattern already wired
in `scripts/dogfood-retrieval.sh`) and diff against the last same-dataset run — the regression signal
the gap analysis said we lack.

---

## Coverage Corner 4 — Techniques

**The exact metric math + judge shapes (Q6, Q7).**

### DETERMINISTIC — retrieval-metric formulas (llama-index `retrieval/metrics.py`)

Inputs everywhere: `expected_ids` (relevant set) and `retrieved_ids` (ranked list).

| Metric | Class @ line | Formula |
|---|---|---|
| **HitRate** | `metrics.py:16` | default: `1.0` if any retrieved ∈ expected else `0.0`; granular: `|hits| / |expected|` |
| **MRR** | `metrics.py:83` | default: `1/(rank of first hit)` (1-indexed), else `0.0`; granular: mean of `1/rank` over all hits |
| **Precision** | `metrics.py:161` | `|retrieved ∩ expected| / |retrieved|` |
| **Recall** | `metrics.py:219` | `|retrieved ∩ expected| / |expected|` |
| **NDCG** | `metrics.py` (NDCG class) | binary rel; `DCG = Σ rel_i/log₂(i+1)`; `NDCG = DCG/IDCG` |

All return a float `[0,1]`; all raise `ValueError` on `None`/empty ids (negative-case coverage).
**These port to ~10 lines of TS each — the whole DETERMINISTIC tier is a single small module.**

### LLM-JUDGE — answer-metric shapes (llama-index)

| Evaluator | @ line | Inputs | Judge asks | Score | Threshold |
|---|---|---|---|---|---|
| **FaithfulnessEvaluator** | `faithfulness.py:98` | response + contexts | "is this supported by the context? YES/NO" | `1.0` if "yes" else `0.0` | implicit YES |
| **CorrectnessEvaluator** | `correctness.py:69` | query + generated + reference | "score 1–5, worst→best, + reasoning" | float 1–5 | `≥ 4.0` (`correctness.py:93`) |
| **RelevancyEvaluator** | `relevancy.py:42` | query + response + contexts | "is the response in line with the context? YES/NO" | `1.0` if "yes" else `0.0` | implicit YES |

**Per-stage decomposition** the harness gives us: retrieval-tier metrics answer *"did we fetch the
right chunks?"* (hit-rate/MRR) independently of answer-tier metrics *"did we answer faithfully &
correctly?"* (faithfulness/correctness). That separation is exactly what lets us localize whether a
recall loss is an ingestion/retrieval problem or an answer-generation problem — the gap analysis's core
ask.

---

## Cross-cutting Comparison

| Dimension | llama-index | r2r | Implication for theo-rag |
|---|---|---|---|
| Retrieval metrics | Native, pure-math (`retrieval/metrics.py`) | Delegated to Ragas (`ContextPrecision`) | Implement in-house (zero dep) |
| Answer metrics | Native evaluators (faithfulness/correctness/relevancy) | Ragas (AnswerRelevancy/Faithfulness) | Reuse our provider seam, ~3 prompts |
| Metric library dep | none for retrieval; LLM for judge | Ragas — **cookbook-only, unpinned, absent from `pyproject.toml`** | Do NOT adopt Ragas as runtime dep |
| Golden dataset | `QueryResponseDataset` JSON + synthetic `DatasetGenerator` | Python lists in a notebook | Copy the JSON shape; human-curate first |
| Deterministic tests | mock-free retrieval tests (`test_metrics.py`) + `MockLLM` for judge | mocked providers (unit) + live server (integration) | Mirror: pure-math unit tier + gated live tier |
| Regression baseline | none | none | **Design ourselves** (extend dogfood evidence JSON) |
| Judge score shape | binary 1/0 (faith/relevancy), 1–5 ≥4 (correctness) | Ragas 0–1 floats | Binary + threshold is simplest to start |

## ADRs

### D1 — Two-tier harness; deterministic tier ships first (KISS, Rule 9)
**Decision:** Build the DETERMINISTIC retrieval-metric tier (hit-rate/MRR/precision/recall, ±NDCG) as a
zero-dep pure-TS module first; add the LLM-JUDGE tier second, reusing our provider seam.
**Rationale:** both references separate the tiers; the deterministic formulas are trivially small and
give the CI-runnable regression signal the gap analysis prioritized — without any API key. Evidence:
`llama-index/.../retrieval/metrics.py` + its mock-free `test_metrics.py`.
**Alternatives rejected:** single uniform tier (forces an LLM dep onto pure-math metrics); adopt Ragas
wholesale (rejected — see ADR-2).

### D2 — Reuse our LLM provider for the judge tier; do NOT take Ragas/DeepEval as a runtime dep
**Decision:** Implement the ~3 judge prompts (faithfulness YES/NO, correctness 1–5≥4, relevancy YES/NO)
against the existing BYOK provider seam.
**Rationale:** r2r — a Ragas-using peer — keeps Ragas **cookbook-only** (`ragas` absent from
`r2r/py/pyproject.toml`; installed unpinned in `evals.md:17`). The judge templates are simple
(`faithfulness.py`, `correctness.py:93`, `relevancy.py`). Rule 9 says consume existing tools — here the
"existing tool" is our own provider, not a heavy transitive Ragas tree.
**Alternatives rejected:** Ragas dep (heavy, unpinned even where used); DeepEval (same class).

### D3 — Copy the `QueryResponseDataset` JSON shape; human-curate first (YAGNI)
**Decision:** Golden set = `{queries:{id→q}, responses:{id→ref}}` + `expected_chunk_ids` per query for
the retrieval tier; start human-curated, defer synthetic generation.
**Rationale:** minimal, proven format (`dataset_generation.py:52-110`); synthetic `DatasetGenerator`
adds an LLM dependency and only pays off at scale (YAGNI until the set is large).

### D4 — Persist a per-run baseline (the gap neither reference fills)
**Decision:** Each run writes a JSON baseline (reuse the `dogfood/evidence/*.json` pattern) and diffs
against the last same-dataset run to emit a regression signal.
**Rationale:** both references are notebook-only with **no baseline** — this is ours to design. The
dogfood evidence-file pattern (`scripts/dogfood-retrieval.sh`) is the precedent to extend.

## Recommendations

Prioritized, one concrete proposal per question, for the eventual `/to-plan` (ROADMAP-v3 M0 candidate):

1. **Ship the DETERMINISTIC retrieval-metric module first** (Q6) — pure-TS `hitRate/mrr/precision/recall`
   over `retrieved_ids` vs `expected_ids`, zero new npm dep, mock-free unit tests (copy `test_metrics.py`
   discipline). This alone gives the CI-runnable regression signal the gap analysis prioritized.
2. **Golden set = `QueryResponseDataset` JSON shape** (Q4) `{queries, responses}` + `expected_chunk_ids`
   per query; human-curated first, defer synthetic `DatasetGenerator` (YAGNI).
3. **LLM-JUDGE tier = ~3 prompts on our existing provider seam** (Q7), NOT Ragas/DeepEval (Q3) — binary
   faithfulness/relevancy + correctness 1–5 ≥ 4.0; reuse `packages/api/src/server/providers/`.
4. **Runner mirrors r2r's flow** (Q5): dataset → collect responses → score per tier → report; but ADD a
   **persisted per-run baseline** (Q5 gap) by extending the `dogfood/evidence/*.json` pattern for
   same-dataset regression diffing.
5. **Test tiers mirror both refs** (Q1, Q2): pure-math unit tier (no key) + an OpenAI-gated live tier —
   the split `scripts/dogfood-retrieval.sh` already models.

## Blocked questions

(none — all 7 questions answered with verified citations)

## Sources

All under `.claude/knowledge-base/references/`:
- `llama-index/llama-index-core/llama_index/core/evaluation/retrieval/metrics.py` (HitRate:16, MRR:83, Precision:161, Recall:219, NDCG)
- `llama-index/llama-index-core/llama_index/core/evaluation/faithfulness.py` (FaithfulnessEvaluator:98)
- `llama-index/llama-index-core/llama_index/core/evaluation/correctness.py` (CorrectnessEvaluator:69, threshold:93)
- `llama-index/llama-index-core/llama_index/core/evaluation/relevancy.py` (RelevancyEvaluator:42)
- `llama-index/llama-index-core/llama_index/core/evaluation/dataset_generation.py` (QueryResponseDataset:52, DatasetGenerator:117)
- `llama-index/llama-index-core/tests/evaluation/test_metrics.py` (mock-free retrieval tests)
- `llama-index/llama-index-core/tests/conftest.py` (patch_llm_predictor:61) + `tests/mock_utils/mock_predict.py` (MockLLM:167)
- `llama-index/llama-index-core/tests/evaluation/test_dataset_generation.py`
- `r2r/docs/cookbooks/evals.md` (Ragas flow, unpinned install:17, metrics:142-149, report:164-172)
- `r2r/py/tests/integration/test_retrieval.py` + `r2r/py/tests/integration/conftest.py` (live-server, session client:79) + `r2r/py/tests/unit/retrieval/conftest.py` (mock_providers)
- `r2r/py/pyproject.toml` (ragas absent — cookbook-only)
