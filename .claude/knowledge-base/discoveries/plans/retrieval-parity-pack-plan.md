# Discovery Plan: Retrieval Parity Pack — recency bias, per-document diversity, chunk content-type

> **Version 1.0** — Investigate how the two cloned RAG reference projects that actually implement these techniques (**llama-index**, **r2r**) model (a) recency/time-decay retrieval scoring, (b) per-document diversity / MMR, and (c) chunk/node content-type, so the M10 blueprint can lock: the exact decay formula + knob to port for `recency_bias`, whether `max_chunks_per_document` should be a simple per-doc cap or MMR (and where it sits vs `top_k`/rerank), and the field-name/default/values for a forward-compatible `chunk_content_type` response field. Blueprint output: `retrieval-parity-pack-blueprint.md`.

**Slug:** `retrieval-parity-pack`
**Owner:** paulohenriquevn
**Created:** 2026-07-03
**Time budget:** 5h (per-project breakdown in ADR D1)

## Context

M10 (Retrieval parity pack, `ROADMAP.md`) activates two retrieval knobs that already exist in the library contract (`packages/core/src/contract/retrieval/retrieve-params.ts` — `recency_bias`, `max_chunks_per_document`) but are **fail-fast-rejected** in the vector retriever (`packages/core/src/domain/retrievers/vector-retriever.ts`), and adds a forward-compatible `chunk_content_type` field to `ScoredChunkSchema` (`packages/core/src/contract/chunk/scored-chunk.ts`). The milestone was surfaced by the hands-on Ragie competitive analysis (`.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`): Ragie's Playground exposes `recency_bias` + `max_chunks_per_document`, and its `/retrievals` response carries `chunk_content_type`. Before locking the M10 ADRs (decay formula, cap-vs-MMR, column-vs-metadata for content-type), we need the field's prior art. This plan respects `.claude/rules/testing.md` (deterministic unit tests — § 6 "time/randomness in unit tests: inject a clock"), `.claude/rules/architecture.md` (DIP — a recency re-weighter should be a pure, injectable step), and `.claude/rules/parsimony-ladder.md` (zero new runtime deps — confirm the references use only stdlib/numpy).

## Objective

Decide, with cited prior art, the exact algorithm + wiring for `recency_bias`, `max_chunks_per_document`, and `chunk_content_type` in theo-rag.

- [ ] All research questions in this plan answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for llama-index + r2r
- [ ] Recommendations section provides at least one concrete decision proposal per research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/postprocessor/`, `.../indices/query/`, `.../schema.py`, `.../tests/postprocessor/`, `.../tests/indices/query/` | Only reference implementing ALL THREE techniques (time-weight postprocessor, MMR, ObjectType/mimetype node typing) |
| `.claude/knowledge-base/references/r2r/` | `py/shared/abstractions/document.py`, `py/tests/integration/test_retrieval.py`, `py/pyproject.toml` | Reference for content-type modeling (`DocumentType` enum) + a second retrieval-settings shape; confirms recency/MMR are NOT universal (negative evidence) |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/anythingllm/` | Verified negative — no recency/MMR/content-type modeling in its VectorDatabase layer; a full app, not a retrieval library. Citing it would add noise, not signal (recorded as a negative in D2). |
| `.claude/knowledge-base/references/{langgraph,bullmq,inngest-js,pg-boss,openai-node,anthropic-sdk,stripe-node,mcp-typescript-sdk}/` | Not retrieval-scoring libraries — irrelevant to the three techniques |
| `.claude/knowledge-base/references/*/{dist,build,.venv,node_modules}/` | Build artifacts |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** llama-index: 3.5h (primary — all three techniques), r2r: 1.5h (content-type + negative confirmation).

**Rationale:** llama-index is the only reference with concrete implementations of all three techniques, so it gets the deepest dive; r2r contributes one strong signal (`DocumentType`) + confirms the negative (no recency/MMR), which is a quick read.

**Alternatives considered:** equal split (wastes budget on r2r where little exists); llama-index-only (loses the r2r content-type contrast that informs the column-vs-metadata ADR).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants, mark it BLOCKED with reason "Fase A exhausted" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with questions pending, mark them BLOCKED with reason "budget exhausted" and continue. If every remaining question is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` — never `BLUEPRINT_COMPLETE` from a state with blocked questions.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted (Unbreakable Rule 3).

**Consequences:** the loop stops on budget exhaustion; blocked questions surface in the blueprint's `## Blocked questions` section.

### D2 — Investigation depth + the anythingllm negative

**Decision:** Read each cited file end-to-end at the hotspot (Fase B), not grep-only — the decay formula + MMR trade-off need their surrounding comments to port faithfully. Record the anythingllm/r2r **negatives** explicitly (recency + MMR + per-doc cap absent) rather than silently omitting them.

**Rationale:** the value of the negative (llama-index is the *only* one with a per-technique impl) directly justifies M10's ADR that `max_chunks_per_document` is a theo-rag-original simple cap, not a ported MMR. Silently dropping the negative would hide that reasoning.

**Consequences:** the blueprint's comparison table has explicit "NOT FOUND" cells — honesty over false completeness.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What is llama-index's `TimeWeightedPostprocessor` decay formula, its tunable knob + default, the metadata key it reads, and does it apply BEFORE or AFTER retrieval (postprocessor vs query-mode)? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/postprocessor/node_recency.py` | `ast-grep run -p 'class $N(BaseNodePostprocessor): $$$' --lang python .../core/postprocessor/` to list postprocessor classes | Read `node_recency.py:163-224` end-to-end: capture the `time_similarity = (1 - time_decay) ** hours_passed` formula (line ~205), `time_decay` default (line ~171), `last_accessed_key` (line ~172), and that it subclasses `BaseNodePostprocessor` (post-retrieval) | Formula + knob(default) + metadata key + "post-retrieval postprocessor" verdict, each with `references/llama-index/.../node_recency.py:line` |
| Q2 | How does llama-index implement diversity (MMR) — the scoring trade-off + `mmr_threshold`, and where does it sit relative to `top_k`? And is there ANY per-document cap / max-chunks-per-document postprocessor anywhere in llama-index or r2r? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/indices/query/embedding_utils.py`, `.claude/knowledge-base/references/r2r/py/shared/` | `ast-grep run -p 'def get_top_k_mmr_embeddings($$$): $$$' --lang python`; then Grep `per_document|max.*per.*doc|diversity` across both projects | Read `embedding_utils.py:101-168`: capture the MMR score `threshold*sim - (1-threshold)*overlap` (lines ~156-161), `mmr_threshold` default 0.5 (line ~108); confirm per-doc cap NOT FOUND (negative) | MMR formula + threshold(default) + "applied as a query-mode over the candidate set (before final top_k truncation)"; explicit "per-doc cap NOT FOUND in either project → theo-rag original" |
| Q3 | How do llama-index and r2r model content-type on a chunk/node/document — the field name, the value set (enum vs MIME string), and the default? | techniques | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/schema.py`, `.claude/knowledge-base/references/r2r/py/shared/abstractions/document.py` | `ast-grep run -p 'class $N(TextNode): $$$' --lang python` on schema.py; `ast-grep run -p 'class DocumentType($$$): $$$' --lang python` on document.py | Read `schema.py:227-232` (ObjectType enum), `schema.py:765-808` (TextNode `mimetype` default `"text/plain"`, line ~779), `schema.py:852-864` (ImageNode); read `document.py:18-108` (`DocumentType` enum + `document_type` field line ~99) | Side-by-side: llama-index (`mimetype: str = "text/plain"` + `ObjectType`) vs r2r (`document_type: DocumentType`), each cited; a recommendation on field-name + default for theo-rag's `chunk_content_type` |
| Q4 | How is the time-weighted postprocessor (and MMR) unit-tested DETERMINISTICALLY — fixed inputs, controlled time, no wall-clock? | tests | `.claude/knowledge-base/references/llama-index/llama-index-core/tests/postprocessor/test_base.py`, `.../tests/indices/query/test_embedding_utils.py` | `ast-grep run -p 'def test_$N($$$): $$$' --lang python .../tests/postprocessor/` filtered to `time`/`recency` | Read `test_base.py:258-300` (`test_time_weighted_postprocessor`, `time_decay` extremes 0.99999 / 2e-12) + `test_embedding_utils.py:10-74` (`test_get_top_k_mmr_embeddings`, `mmr_threshold` 0.8/0.5): capture how time + inputs are fixed | Test-shape recipe: fixed `__last_accessed__` metadata + fixed decay → asserted ordering; the deterministic pattern theo-rag will mirror (inject clock), with citations |
| Q5 | Do the time-weight + MMR implementations pull ANY extra runtime dependency, or only stdlib + numpy? | deps | `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/postprocessor/node_recency.py`, `.../indices/query/embedding_utils.py`, `.../pyproject.toml` | SKIP Fase A (text-shape). Read import blocks (`node_recency.py:1-7`, `embedding_utils.py:1-9`) + `grep numpy` in `pyproject.toml` | Read the import headers + the numpy dependency line | Dep list: "stdlib (heapq/math) + numpy only, no extra runtime dep" → confirms M10's zero-new-dep constraint is achievable, cited |
| Q6 | What test runner + config do llama-index and r2r use to run these postprocessor/retrieval tests (so theo-rag's test-shape expectations align)? | tools | `.claude/knowledge-base/references/llama-index/llama-index-core/pyproject.toml`, `.claude/knowledge-base/references/r2r/py/pyproject.toml` | SKIP Fase A (text-shape). Glob + Read the `[tool.pytest]` / `dependencies` sections | Read `llama-index-core/pyproject.toml:19` (`pytest>=7.2`), `r2r/py/pyproject.toml:99` (`pytest>=8.2`) | Runner + version per project, cited; note theo-rag uses vitest (mapping the pattern, not the tool) |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q5 | Covered |
| Tools | Q6 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `references/{project}/{path}` declared in the row exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥1 hotspot OR 3 query-variant retries attempted | After 3 retries empty, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has ≥1 citation | Re-iterate Qx (1 retry max) |
| Per-project time budget | llama-index ≤ 3.5h, r2r ≤ 1.5h | On exhaustion, mark remaining Qx BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners have populated sections | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR section in the blueprint synthesizes decisions (decay formula choice; cap-vs-MMR; content-type field name/default/storage)
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/retrieval-parity-pack-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules — `testing.md` (deterministic tests), `architecture.md` (DIP), `parsimony-ladder.md` (YAGNI/zero-dep)
