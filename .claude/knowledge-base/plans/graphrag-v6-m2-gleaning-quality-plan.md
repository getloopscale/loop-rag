---
slug: graphrag-v6-m2-gleaning-quality
milestone_id: M2
created_at: 2026-07-12
goal: Add bounded multi-round gleaning + persisted relationship descriptions to the LLM extractor, proven by a real-PG density-non-decreasing test + a non-empty edge description.
---

# Plan — ROADMAP-v6 M2: extraction quality (gleaning + relationship descriptions)

## Goal

Add bounded multi-round **gleaning** (MS-GraphRAG CONTINUE/LOOP prompts) + persist **relationship
descriptions** on `graph_edges` to the LLM extractor — **measured by a real-Postgres test that a
gleaning run lands ≥ the entity/edge count of a single-pass run on the same fixture AND persists a
non-empty `graph_edges.description`**.

## Context

Implements ROADMAP-v6 M2 (`ROADMAP-v6.md` § M2). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m2-gleaning-quality-blueprint.md` (gleaning
loop ported MIT; the `graph_edges.description` add deferred from M0 ADR-M0-2) and the v6 grill (quality
is the layer that makes communities form). Builds on M0 (the extractor + parser) + M1 (the cache +
onUsage metering). Cross-chunk LLM-summary merge + the eval gate stay deferred to M3/M4.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/domain/extraction/llm-entity-extractor.ts` | ~145 | v6/M1 | The pure module. M2 adds `CONTINUE_PROMPT`/`LOOP_PROMPT` constants + a helper to append a gleaning turn. |
| `packages/core/src/domain/extraction/llm-graph-extractor.ts` | ~95 | v6/M1 | The adapter. M2 turns the single `generate` into a bounded gleaning loop; accumulates tokens; threads edge descriptions. |
| `packages/core/src/domain/extraction/graph-extractor.ts` | ~200 | v6/M0 | `ExtractedEdge`. M2 adds `description?: string`. |
| `packages/core/src/domain/graph-store/graph-store.ts` | ~220 | v6/M1 | `GraphEdgeInput` + `upsertEdges`. M2 adds `description?` + persists it. |
| `packages/core/src/infrastructure/db/schema.ts` | ~500 | v6/M1 | `graph_edges`. M2 adds a `description` column. |
| `packages/core/src/infrastructure/db/migrations/00NN_*.sql` | 0 (NEW) | — | The `graph_edges.description` DDL. |
| `packages/api/src/worker.ts` | ~810 | v6/M1 | Wires `maxGleanings` (from `THEORAG_GRAPH_EXTRACTION_GLEANINGS`, default 1) into the extractor. |
| `packages/core/src/domain/pipeline/stages/extract-stage.ts` | ~120 | v6/M1 | Threads `ExtractedEdge.description` into `GraphEdgeInput`. |
| `CHANGELOG.md` | — | — | Rule 6 entry. |

### Current callers / dependents

- `createLlmGraphExtractor` — called at `worker.ts` (M0/M1 wiring). M2 adds the `maxGleanings` option there.
- `extractor.extract` — only production caller is `extract-stage.ts:55` (awaited). Signature unchanged; the loop is internal to the adapter.
- `ExtractedEdge` — consumed by `extract-stage.ts` (maps to `GraphEdgeInput`). Adding an OPTIONAL `description?` is backward-compatible.
- `upsertEdges` — called at `extract-stage.ts`; M2 threads the description through, defaulting `''` (mirror the M0 `type ?? 'entity'` pattern).

### Domain glossary

- **Gleaning** — MS-GraphRAG's multi-round "continue extracting" loop; `maxGleanings` bounds it (default 1 = one initial + one gleaning round).
- **CONTINUE_PROMPT / LOOP_PROMPT** — the re-prompt asking for missed entities + the Y/N "keep going?" check (ported MIT).
- **graph_edges.description** — the LLM's relationship-description text, persisted per edge (concatenated on conflict).

### Architecture boundaries affected

Domain change behind the existing ports + ONE additive migration (`graph_edges.description`, nullable/
defaulted → zero-downtime, mirror the M0 `graph_entities.type` add). The gleaning loop is internal to the
adapter (port shape unchanged). The stage/worker only thread the description + the maxGleanings config.
Determinism (temperature 0) preserved.

## Prior Art & Related Work

- Blueprint (above) + M0's blueprint (the gleaning research). Reference: `graphrag` (MIT) CONTINUE/LOOP
  prompts + loop mechanics.
- Internal: the M0 adapter + parser (the loop reuses `parseExtraction` over concatenated round output);
  the M0 `graph_entities.type` additive-column pattern (mirrored for `graph_edges.description`).

## ADRs

- **ADR-M2-1 — gleaning in the adapter, bounded max-rounds (default 1).** *Rejected:* gleaning in the stage (extractor-agnostic; gleaning is LLM-specific); unbounded gleaning (cost runaway — MS-GraphRAG bounds it). Cites `rules/parsimony-ladder.md` (bounded, not speculative).
- **ADR-M2-2 — accumulate tokens across rounds, call `onUsage` once per chunk with the total.** *Rejected:* onUsage per round — the M1 stage reads `lastUsage` once → would under-meter the ceiling to the last round only.
- **ADR-M2-3 — add `graph_edges.description` via a migration + thread it (default `''`).** *Rejected:* keep deferring (M2 DoD requires it); a side table (over-engineered vs a column, mirrors `graph_entities.type`).
- **ADR-M2-4 — the Y/N loop check is a string compare (`trim().toUpperCase() === 'Y'`), fail-soft.** *Rejected:* logit-bias steering (MS-GraphRAG doesn't use it either; a string compare is simpler and deterministic at temperature 0).

## Dependency Graph

```
Phase 0 (schema + edge description) ─→ Phase 1 (gleaning loop) ─→ Phase 2 (wiring + integration)
                                                                     └─→ Final (validation)
```

## Phase 0 — `graph_edges.description` + threading

### Task T0.1 — migration + `ExtractedEdge.description` + `GraphEdgeInput.description` + upsert

#### Why this step
Action: add a `description` column to `graph_edges` (migration, default `''`), add `description?` to
`ExtractedEdge` + `GraphEdgeInput`, and persist it in `upsertEdges` (concatenate distinct on conflict).
Reasoning: the described-relationships DoD needs a place to store the text; an additive defaulted column
mirrors the proven M0 `type` add (zero-downtime, no backfill), and threading through the existing
optional-field pattern keeps every caller backward-compatible.

#### Files to edit
- `packages/core/src/infrastructure/db/schema.ts` + a new migration
- `packages/core/src/domain/extraction/graph-extractor.ts` (`ExtractedEdge.description?`)
- `packages/core/src/domain/graph-store/graph-store.ts` (`GraphEdgeInput.description?` + upsert)
- `packages/core/src/domain/pipeline/stages/extract-stage.ts` (thread description)

#### TDD
- RED: `test_upsert_edges_persists_description` — an edge with a description lands in `graph_edges.description` (integration, real PG).
- RED: `test_extract_stage_threads_edge_description` — an `ExtractedEdge{description}` reaches `GraphEdgeInput.description` (unit, stub store).
- GREEN: migration + fields + upsert threading.
- REFACTOR: none beyond the mirror.

#### Concurrency tests
(none — single-threaded; the unique-pair index + ON CONFLICT is the race guard)

#### Acceptance criteria
- `test_upsert_edges_persists_description` asserts `SELECT description FROM graph_edges` is the LLM text for a described edge.
- `test_extract_stage_threads_edge_description` asserts the description reaches `GraphEdgeInput`.
- The migration applies cleanly; existing edge tests pass (additive, backward-compatible).

#### DoD
- Typecheck clean; the edge-description integration test green (real PG).

## Phase 1 — gleaning loop

### Task T1.1 — bounded multi-round gleaning in the adapter + cumulative tokens

#### Why this step
Action: turn the adapter's single `generate` into a bounded loop — initial extraction, then up to
`maxGleanings` rounds (append CONTINUE_PROMPT → generate → accumulate; between rounds append LOOP_PROMPT →
generate → break on non-'Y'); parse the concatenated output; accumulate tokens across ALL rounds and call
`onUsage` once with the total (ADR-M2-2). Reasoning: gleaning is the density lever that makes communities
form; bounding it + metering cumulatively keeps the M1 cost ceiling honest.

#### Files to edit
- `packages/core/src/domain/extraction/llm-entity-extractor.ts` (CONTINUE/LOOP constants + a gleaning-turn helper)
- `packages/core/src/domain/extraction/llm-graph-extractor.ts` (the loop + cumulative tokens + `maxGleanings` option)

#### TDD
- RED: `test_gleaning_accumulates_entities_across_rounds` — a scripted stub provider returns entity A in round 1 and entity B in the CONTINUE round; `extract` (maxGleanings=1) returns BOTH.
- RED: `test_gleaning_stops_on_no_answer` — the LOOP check returning 'N' stops further rounds.
- RED: `test_gleaning_accumulates_tokens_once` — `onUsage` is called ONCE with the SUM of all rounds' tokens.
- RED: `test_gleaning_zero_rounds_is_single_pass` — `maxGleanings=0` behaves exactly like M0 (one generate).
- GREEN: implement the loop.
- REFACTOR: SRP — the prompt-turn helper in the pure module; the loop orchestration in the adapter.

#### Failure scenarios
See `## Failure scenarios` — a gleaning-round LLM failure degrades to the rounds already accumulated (best-effort), never a throw.

#### Acceptance criteria
- `test_gleaning_accumulates_entities_across_rounds` asserts the union of round-1 + gleaning-round entities is returned.
- `test_gleaning_stops_on_no_answer` asserts a LOOP 'N' response stops the loop (call count bounded).
- `test_gleaning_accumulates_tokens_once` asserts `onUsage` total == sum of per-round `usage.totalTokens`.
- `test_gleaning_zero_rounds_is_single_pass` asserts maxGleanings=0 makes exactly one `generate` call.

#### DoD
- Unit tests green (scripted stub, zero real tokens); typecheck clean.

## Phase 2 — wiring + real-boundary integration

### Task T2.1 — worker maxGleanings config + density + description integration

#### Why this step
Action: in `worker.ts`, parse `THEORAG_GRAPH_EXTRACTION_GLEANINGS` (default 1, fail-fast non-negative
integer via `parseTokenCap`-style) and pass `maxGleanings` to `createLlmGraphExtractor`; add the
integration test. Reasoning: the wiring triad — production caller (worker), real-boundary integration
(density non-decreasing + description persisted over real PG+OpenAI), config observability — proves
gleaning actually enriches the graph in production.

#### Files to edit
- `packages/api/src/worker.ts` (maxGleanings config → extractor)
- `packages/core/tests/integration/pipeline/llm-extract-gleaning.integration.test.ts` (NEW)

#### TDD
- RED (integration, real PG + real OpenAI): ingest an entity-rich text with maxGleanings=1; assert the entity/edge count is ≥ a single-pass (maxGleanings=0) run on the same text, AND at least one `graph_edges.description` is non-empty.
- GREEN: wire the config.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded ingest per document)

#### Acceptance criteria
- `test_gleaning_density_non_decreasing_over_real_openai` asserts `entities(glean≥1) >= entities(glean=0)` on the same fixture.
- At least one persisted `graph_edges.description` is non-empty after a gleaning ingest.
- `maxGleanings` is configurable via env (default 1); a bad value fails fast at boot.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration` green; wiring triad complete.

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG
- `pnpm --filter @usetheo/rag typecheck && test` + `@usetheo/rag-api typecheck && test` green.
- The gleaning density + description integration test green (real PG+OpenAI).
- Lint clean; coverage ≥ 90% changed / 100% on the gleaning loop.
- `CHANGELOG.md [Unreleased] § Added` entry (Rule 6).
- Wiring triad verified.

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v6 M2 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | Multi-round gleaning, bounded max-rounds, idempotent-additive | T1.1 | CONTINUE/LOOP loop, dedupe vs prior rounds |
| 2 | Entity normalization/dedup across rounds | T1.1 | entity map keyed by normalizedName across rounds |
| 3 | Relationship descriptions persisted on edges | T0.1 | `graph_edges.description` migration + threading |
| 4 | Measured density improvement over single-pass | T2.1 | density-non-decreasing integration assertion |
| 5 | Gleaning respects the M1 cost ceiling | T1.1, T2.1 | cumulative tokens → stage ceiling |
| 6 | Deterministic (temperature 0 + seed) | T1.1 | temp 0 across rounds |
| 7 | maxGleanings configurable (default 1) | T2.1 | `THEORAG_GRAPH_EXTRACTION_GLEANINGS` fail-fast |
| 8 | maxGleanings=0 == M0 single-pass (backward-compat) | T1.1 | exactly one generate when 0 |

**Coverage: 8/8 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Gleaning multiplies LLM cost (N+1 generates + Y/N per chunk) | HIGH | Bounded maxGleanings (default 1); the M1 fail-closed ceiling caps cumulative tokens; the M1 sha-cache means re-ingest is still zero-LLM | T1.1, T2.1 |
| 2 | A gleaning round hallucinates duplicate/near-duplicate entities | MEDIUM | Dedupe by normalizedName across rounds (same identity as M0); orphan-edge filter still applies | T1.1 |
| 3 | The Y/N loop model answer is unparseable (not a clean Y/N) | MEDIUM | Fail-soft: treat anything not starting with 'Y' as 'N' (stop) — bounds cost, never loops forever | T1.1 |
| 4 | Migration on a large `graph_edges` table | LOW | Additive defaulted column (no backfill, no lock-heavy rewrite) — mirrors the M0 `type` add | T0.1 |

## Unresolved Questions

- Whether to concatenate or replace `graph_edges.description` on conflict (an edge seen in 2 chunks) — resolved at T0.1: concatenate distinct (mirror `source_chunk_ids` union), bounded. No blocker.
- Whether density should be asserted strictly-greater or non-decreasing — non-decreasing (LLM variance could tie); the fixture is chosen entity-rich so gleaning realistically adds. (none blocking)

## Failure scenarios

External I/O = the OpenAI calls (multiple per chunk now) + Postgres. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| A gleaning-round `generate` fails | stub throws on round 2 (unit) | Best-effort: return the rounds accumulated so far (round 1), never a throw; the chunk is still extracted (degraded density) |
| The LOOP check returns garbage (not Y/N) | stub returns 'maybe' (unit) | Treated as 'N' → stop (fail-soft, bounds cost) |
| Cumulative tokens exceed the M1 cap mid-gleaning | low `tokenCap` (unit/integration) | The stage halts fail-closed on the NEXT chunk (the per-chunk gleaning completes; the ceiling is a per-chunk pre-check) |
| Migration fails | (n/a — additive defaulted column) | Zero-downtime; no backfill |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck|test` + `@usetheo/rag-api typecheck|test|test:integration` green.
- Gleaning density non-decreasing + description persisted (real PG+OpenAI).
- Cumulative-token metering respects the M1 ceiling.
- Wiring triad complete; maxGleanings=0 is byte-identical to M0.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated.
