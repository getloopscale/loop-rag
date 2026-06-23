# Discovery Plan: Metadata-filter → SQL parity ($ne / $nin / $or / $not), NULL-safe negation

> **Version 1.1** (edge-cases absorbed 2026-06-23) — Investigate how mature metadata-filter→SQL translators (r2r, llama-index) implement Mongo-style `$ne`/`$nin`/`$not`/`$or` against a JSONB/text column, focused on the SQL NULL-semantics of negation (do absent-key rows wrongly drop from a `$ne`?) and empty-array `$in`/`$nin` handling. Blueprint output: a NULL-safe negation pattern recommendation for our `filter-composer.ts`, feeding the M4 implementation plan.

**Slug:** `filter-parity-sql`
**Owner:** paulohenriquevn
**Created:** 2026-06-23
**Time budget:** 2.25h (per-project breakdown in ADR D1)

## Context

M4 (ROADMAP) adds `$not` to our `filter-composer.ts` and exposes `$ne`/`$nin`/`$or` (already in the lib, `filter-composer.ts:182-225`) over the HTTP API (today the handler rejects them at `retrievals.ts:64-72`). The single genuine technical risk is **SQL NULL-semantics of negation**: `NOT (c.metadata->>'k' = 'v')` evaluates to `NULL` (→ row dropped) when the key `k` is absent, contradicting the Mongo `$ne`/`$nin`/`$not` intent (a row LACKING the key should usually MATCH a `$ne`). Our existing `$ne` (`filter-composer.ts:182-184`) uses `<>` with the same latent footgun. Per `rules/architecture.md` the composer is domain infra behind the retriever port (DIP); per `rules/testing.md` integration tests against real pgvector are the proof for SQL semantics. r2r is already cited as our composer's design source (`filter-composer.ts:19`). Triggered by the Meilisearch feature cross-check (2026-06-23) → ROADMAP M4.

## Objective

Enable the M4 implementation plan to adopt a proven, NULL-safe negation pattern for `$ne`/`$nin`/`$not` over a JSONB-text column. Success criteria for the blueprint:

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for r2r and llama-index
- [ ] Recommendations section provides a concrete negation SQL pattern (NULL-safe) for our composer
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/providers/database/filters.py`, `py/tests/unit/retrieval/test_database_filters.py`, `py/tests/integration/test_filters.py`, `py/pyproject.toml` | Our composer's documented design source (`filter-composer.ts:19`); raw-SQL JSONB translator — direct dialect match |
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/vector_stores/types.py`, `.../vector_stores/utils.py`, `llama-index-core/tests/vector_stores/test_metadata_filters_logic.py` | Independent operator MODEL (`FilterOperator`/`FilterCondition.NOT`) — informs our API shape for `$not` |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/` everything except the 4 files above | Ingestion, auth, API, embeddings — irrelevant to filter→SQL |
| `.claude/knowledge-base/references/llama-index/llama-index-integrations/` | Provider-specific translators are non-JSONB-text dialects (per ADR D3) |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a feature without reading source |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r: 1.5h, llama-index: 0.75h (total 2.25h).

**Rationale:** r2r is the closest analog (raw-SQL JSONB translator, already our design source) so it gets the deepest dive; llama-index only contributes the operator model, a quick read.

**Alternatives considered:** equal split (wastes budget on llama-index's narrow contribution), single-project (loses the independent operator-model cross-check).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants, mark the question BLOCKED with reason "Fase A exhausted" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's budget is exhausted with questions pending, mark them BLOCKED with reason "budget exhausted" and continue. If every remaining question is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` (never `BLUEPRINT_COMPLETE`) with the blocked report.

**Anti-pattern:** NEVER fabricate Fase B answers to close an exhausted question (Unbreakable Rule 3).

**Consequences:** the loop stops on budget exhaustion; blocked questions surface in the blueprint as next-discovery seed.

### D2 — Investigation depth

**Decision:** Read the cited files end-to-end (they are small, focused translator + test files), not Grep-only.

**Rationale:** SQL NULL-semantics live in the exact emit lines + their surrounding comments; a Grep-only pass would miss the `IS NULL OR` wrapping (or its absence). Alternatives: Grep-only (too shallow for the anchor question), full-repo read (over budget).

**Consequences:** deeper but slower per file; justified by the 2-file core scope.

### D3 (EC-2) — llama-index core is an operator MODEL, not a SQL translator

**Decision:** Use llama-index `types.py` for the API-shape question (is `$not` a value-op or a condition-wrapper?) only; the SQL emit pattern comes from r2r.

**Rationale:** llama-index core defines the enums; the SQL translation lives in `llama-index-integrations/` provider packages (out of scope, non-JSONB dialects). Hunting for SQL in llama-index core would burn budget for nothing.

**Consequences:** Q3 answers "how negation is modeled", not "how it's translated to SQL".

### D4 (EC-3) — a negative finding on Q4 is a valid answer

**Decision:** If r2r's filter tests do not cover absent-key negation, record "r2r does not test this" with the proving grep.

**Rationale:** a null finding is itself the signal that M4 must add that integration test. An empty Q4 is not a halt-loop failure.

**Consequences:** the executor treats a proven-negative as `done`, not `blocked`.

## Research Questions

- **Fase A (broad, ast-grep)** — hotspot map. Skipped for text-shape questions (mark SKIP).
- **Fase B (deep, Read)** — reads each hotspot, capturing intent + line-exact citation.

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does r2r translate `$ne`/`$nin` to SQL, and does the emitted negation preserve rows where the **key is absent** (NULL), e.g. via `IS NULL OR …`? | techniques | `.claude/knowledge-base/references/r2r/` | `ast-grep run -p 'def _build_standard_column_condition($$$): $$$' --lang python .claude/knowledge-base/references/r2r/py/core/providers/database/filters.py` to map the emit fn | Read `filters.py:350-424` (the standard-column condition) + grep `IS NULL OR`; distinguish filter-value-NULL (l.357-363) from row-key-absent | Snippet + the exact negation SQL + statement on absent-key match behavior |
| Q2 | How does r2r handle `$or`/`$and`, including **empty**-array vacuous truth (`$and []`→TRUE, `$or []`→FALSE)? | techniques | `.claude/knowledge-base/references/r2r/` | `ast-grep run -p 'def _process_filter_dict($$$): $$$' --lang python .claude/knowledge-base/references/r2r/py/core/providers/database/filters.py` | Read `filters.py:87-171` (esp. l.107/119/132/144) | Snippet + the vacuous-truth rule applied |
| Q3 | How does llama-index MODEL negation/operators (`NE`/`NIN`/`FilterCondition.NOT`)? Operator vs condition-wrapper? | techniques | `.claude/knowledge-base/references/llama-index/` | `ast-grep run -p 'class FilterOperator($$$): $$$' --lang python .claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/vector_stores/types.py` | Read `types.py:63-148` (FilterOperator, FilterCondition, MetadataFilter) | Enum list + whether `$not` is an operator or a wrapper |
| Q4 | How does r2r TEST these operators against a real DB — negation, absent-key rows, empty-array `$in`/`$nin`? | tests | `.claude/knowledge-base/references/r2r/` | SKIP Fase A — text-shape; Glob `r2r/py/tests/integration/test_filters.py` + `py/tests/unit/retrieval/test_database_filters.py` | Read both test files; grep for absent-key / empty-array cases | List of cited test cases to mirror, OR proven "not tested" (per D4) |
| Q5 | Does r2r use raw parameterized SQL or an ORM for filters, and what provides param binding (its `param_helper`)? | deps | `.claude/knowledge-base/references/r2r/` | `ast-grep run -p 'class $NAME($$$): $$$' --lang python .claude/knowledge-base/references/r2r/py/core/providers/database/filters.py` to find the param-helper class | Read `filters.py:72-85` (param helper) + `r2r/py/pyproject.toml` deps | Raw-SQL vs ORM statement + the param-binding mechanism (parity with our `ParamBuilder`) |
| Q6 | What test tooling/config runs r2r's filter tests (pytest config, markers, real-DB fixture)? | tools | `.claude/knowledge-base/references/r2r/` | SKIP Fase A — text-shape; Glob `r2r/py/pyproject.toml` + the fixture setup in `test_filters.py` | Read pytest config/markers + fixture provisioning | Test command + how the real-DB fixture is provisioned |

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
| **(EC-1, anchor) Before answering Q1** | Blueprint explicitly separates filter-value-NULL (`filters.py:357-363`) from row-key-ABSENT (`metadata->>'k'` is NULL → bare `<>`/`NOT IN` drops the row), AND states whether r2r wraps with `IS NULL OR …` (grep proof), AND recommends the NULL-safe pattern for our JSONB-text composer | Re-iterate Q1; refuse to mark done while the two NULL cases are conflated |
| Before answering Qx | `.claude/knowledge-base/references/{project}/{path}` declared in Fase A exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 retries empty, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Per-project time budget | Project budget not exhausted | When exhausted, mark remaining Qx BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners have populated sections | Refuse promise, continue |

## Acceptance Criteria

- [ ] All research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR section in the blueprint synthesizes decisions taken
- [ ] The blueprint states a concrete NULL-safe negation pattern for our composer (EC-1 anchor)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/filter-parity-sql-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one principle from project rules (DIP/KISS/YAGNI in `architecture.md`, real-DB integration in `testing.md`)
