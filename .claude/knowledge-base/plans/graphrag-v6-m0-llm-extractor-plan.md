---
slug: graphrag-v6-m0-llm-extractor
milestone_id: M0
created_at: 2026-07-12
goal: Ship an LlmGraphExtractor behind the GraphExtractor port that lands typed LLM entities + weighted edges, off by default, proven by a real-OpenAI integration test.
---

# Plan — ROADMAP-v6 M0: LLM graph extractor (walking skeleton)

## Goal

Add `createLlmGraphExtractor` implementing the existing `GraphExtractor` port — one metered OpenAI call
per chunk that extracts typed entities + weighted relationships (Microsoft-GraphRAG method, ported MIT) —
selectable via `THEORAG_GRAPH_EXTRACTION_LLM` (off by default), **measured by a real-Postgres+real-OpenAI
integration test asserting `graph_entities` carry LLM names + a non-default `type` and `graph_edges`
connect them**.

## Context

Implements ROADMAP-v6 M0 (`ROADMAP-v6.md` § M0). Grounded in the discover blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m0-llm-extractor-blueprint.md` (MS-GraphRAG
method ported MIT, migration-free) and the v6 inception grill decisions
(`.claude/knowledge-base/grills/graphrag-llm-extraction-v6-roadmap-grill.md`): full-spine v6, cost posture
opt-in + (later) cache, LSP-safe port evolution. This is the walking skeleton: prove the end-to-end LLM
extraction path with the smallest correct slice; gleaning (M2), cost cache/ceiling (M1), edge-description
persistence (M2), and the eval gate (M3/M4) are explicitly deferred.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/domain/extraction/graph-extractor.ts` | ~190 | v5/M19 (`git log -1`) | The heuristic `GraphExtractor` + `Extraction`/`ExtractedEntity`/`ExtractedEdge` types + `normalizeEntityName`. M0 widens the port return to allow async and adds `type?` to `ExtractedEntity`. |
| `packages/core/src/domain/extraction/llm-entity-extractor.ts` | 0 (NEW) | — | The PURE ported module: MS-GraphRAG prompt constant + deterministic fail-soft tuple parser + prompt render. Mirrors `graph-store/community-report.ts`. |
| `packages/core/src/domain/extraction/llm-graph-extractor.ts` | 0 (NEW) | — | `createLlmGraphExtractor({llmProvider, model?, entityTypes?})` — the async `GraphExtractor` adapter: render → generate → parse → map to `Extraction`. |
| `packages/core/src/domain/extraction/index.ts` | ~9 | v5/M19 | Barrel — export the new factory + types. |
| `packages/core/src/domain/pipeline/stages/extract-stage.ts` | ~80 | v5/M19 | `async extractStage` calls `deps.extractor.extract(chunk.text)` at line ~55 (sync). M0 changes it to `await`. |
| `packages/api/src/worker.ts` | ~800 | v5 | Env→flags→deps. Lines 749-776 select `createHeuristicExtractor()`. M0 selects the LLM extractor when `THEORAG_GRAPH_EXTRACTION_LLM=true`. |
| `CHANGELOG.md` | — | — | Rule 6 entry. |

### Current callers / dependents

- `GraphExtractor.extract` — called ONLY at `packages/core/src/domain/pipeline/stages/extract-stage.ts:55` (production) + the heuristic's own unit tests. Widening the return to `Extraction | Promise<Extraction>` + `await` at the one call site is the whole blast radius (verified: `grep -rn '.extract(' packages/core/src` shows the stage as the only production caller of the port).
- `createHeuristicExtractor` — called at `packages/api/src/worker.ts:776` and unit tests. Stays the default; M0 adds a sibling selection branch.
- `Extraction` / `ExtractedEntity` — consumed by `extract-stage.ts` (maps to `GraphEntityInput`/`GraphEdgeInput`). Adding an OPTIONAL `type?` is backward-compatible.

### Domain glossary

- **GraphExtractor** — the DIP port `extract(text): Extraction` the pipeline depends on; heuristic + (new) LLM implement it.
- **Extraction** — `{entities: ExtractedEntity[], edges: ExtractedEdge[]}`; `ExtractedEntity {name, normalizedName, mentionCount, type?}`, `ExtractedEdge {srcNormalizedName, dstNormalizedName, weight}`.
- **Gleaning** — MS-GraphRAG's multi-round "continue extracting" loop. OUT of M0 scope (→ M2).
- **LlmProvider** — the injected chat port: `generate(messages: Message[], opts?): Promise<{content, finishReason, usage?}>` (`packages/core/src/domain/llm-providers/types.ts`). Default model `gpt-4o-mini`.

### Architecture boundaries affected

Domain-only change behind the existing DIP ports (`GraphExtractor`, `LlmProvider`, `GraphStore`). No new
schema (entity `type` column exists at `schema.ts:373`; edge description deferred). Composition root
(`worker.ts`) wires the concrete extractor — no pipeline branching on which extractor runs (OCP).

## Prior Art & Related Work

- Discover blueprint (above) — MS-GraphRAG extraction method ported, with reference file:line citations.
- Internal pattern to mirror: v5 M1 `packages/core/src/domain/graph-store/community-report.ts` (pure ported-MIT-prompt module + parser) and `community-reports-stage.ts` (metered LLM stage). M0 is the same shape for extraction.
- References (read-only, MIT): `graphrag` (method), `lightrag`/`r2r` (pragmatic defaults: title-case names, model choice, fail-soft).

## ADRs

- **ADR-M0-1 — widen the `GraphExtractor` port to `extract(text): Extraction | Promise<Extraction>`; `extract-stage.ts` awaits.** Rationale: an LLM extractor is async; the heuristic is sync. `await` on a non-promise is a no-op, so the heuristic path is unchanged (LSP). Cites `rules/architecture.md` (DIP at the port). *Rejected:* (a) a separate `AsyncGraphExtractor` port — duplicates the seam and forces the stage to branch (violates OCP); (b) make the heuristic async — churns green tests for no benefit.
- **ADR-M0-2 — map to the existing graph shape; defer edge-description persistence to M2.** M0 emits typed entities (schema `type` column exists) + weighted edges (LLM strength→weight); relationship descriptions are parsed but not persisted. *Rejected:* migrate `graph_edges` now — speculative (YAGNI, `rules/parsimony-ladder.md`); Louvain detection uses edge structure+weight, not descriptions.
- **ADR-M0-3 — single pass, no gleaning in M0.** Gleaning is a density/quality lever = M2. *Rejected:* ship gleaning now — conflates walking skeleton with quality and multiplies cost before M1's cost control.
- **ADR-M0-4 — off by default, deterministic (temperature 0 + fixed seed).** `THEORAG_GRAPH_EXTRACTION_LLM` requires `THEORAG_GRAPH_EXTRACTION`; off → ingest byte-identical. *Rejected:* temperature 1.0 (LightRAG default) — trades reproducibility (Rule 3) for variety; our gate must be deterministic.

## Dependency Graph

```
Phase 0 (port widening + type field) ─→ Phase 1 (pure module) ─→ Phase 2 (adapter) ─→ Phase 3 (wiring + integration)
                                                                                          └─→ Final (integration validation)
```
Phase 1 (pure parser) can start in parallel with Phase 0 but Phase 2 depends on both.

## Phase 0 — Port evolution (async-capable + entity type)

### Task T0.1 — widen the port + add `ExtractedEntity.type`, `await` in the stage

#### Why this step
Action: change `GraphExtractor.extract` return to `Extraction | Promise<Extraction>`, add optional
`type?: string` to `ExtractedEntity`, and `await` the call in `extract-stage.ts`. Reasoning: this is the
minimal LSP-safe seam (ADR-M0-1) that lets an async LLM extractor plug into the existing pipeline without
touching how the stage upserts — the heuristic stays synchronous and green.

#### Files to edit
- `packages/core/src/domain/extraction/graph-extractor.ts` (port type + `ExtractedEntity.type?`)
- `packages/core/src/domain/pipeline/stages/extract-stage.ts` (`await deps.extractor.extract(...)`; pass `type` through to `GraphEntityInput`)

#### TDD
- RED: `extract-stage` integration/unit test with a stub async extractor (`extract` returns `Promise<Extraction>`) asserts entities+edges still land (proves the stage awaits). `test_extract_stage_awaits_async_extractor`.
- RED: a unit test asserts an `ExtractedEntity` with `type: 'person'` flows to `GraphEntityInput.type`.
- GREEN: widen the type union; `await` the call; thread `type`.
- REFACTOR: none beyond the minimal edit.

#### Concurrency tests
(none — single-threaded; the stage awaits sequentially per chunk)

#### Acceptance criteria
- `pnpm --filter @usetheo/rag test graph-extractor` reports the heuristic extractor's existing unit tests all pass with 0 failures (LSP preserved).
- `test_extract_stage_awaits_async_extractor` asserts a stub async extractor's returned entities+edges are upserted (row count > 0 in the stubbed graph store).
- `test_extract_stage_threads_entity_type` asserts an `ExtractedEntity{type:'person'}` produces a `GraphEntityInput.type === 'person'`.

#### DoD
- `pnpm --filter @usetheo/rag typecheck` clean; `pnpm --filter @usetheo/rag test` green.

## Phase 1 — Pure LLM-extraction module (no I/O)

### Task T1.1 — `llm-entity-extractor.ts`: prompt + deterministic fail-soft parser

#### Why this step
Action: create the pure module — the ported MS-GraphRAG extraction prompt constant, `entityTypes`
default `['organization','person','geo','event']`, `renderExtractionPrompt(text, entityTypes): Message[]`,
and `parseExtraction(raw): {entities: {name,type,description}[], relationships: {src,dst,description,weight}[]}`
(split on `##`, strip parens, split on `<|>`, entity if `"entity"`&len≥4, relationship if `"relationship"`&len≥5,
weight `parseFloat(last)` default 1.0 fail-soft, control-char clean). Reasoning: isolating the prompt+parser
as a pure, deterministic, LLM-free module (mirroring `community-report.ts`) makes the tricky parsing
100% unit-testable without spending a token — the correctness core.

#### Files to edit
- `packages/core/src/domain/extraction/llm-entity-extractor.ts` (NEW)

#### TDD
- RED: `parseExtraction` on a canonical MS-GraphRAG delimited response (fixture from the reference test shape) returns the expected typed entities + relationships. `test_parse_extraction_reads_entities_and_relationships`.
- RED: malformed records are skipped (fail-soft) and a non-numeric strength defaults to weight 1.0. `test_parse_extraction_fail_soft_on_malformed`.
- RED: `renderExtractionPrompt` injects entity types + text and is deterministic (same input → same messages). `test_render_prompt_injects_types_and_text`.
- GREEN: implement the constants + parser + render.
- REFACTOR: extract a small `cleanStr` helper (control-char strip) if it clarifies.

#### Failure scenarios
See `## Failure scenarios` — the parser is the fail-soft boundary for malformed LLM output.

#### Acceptance criteria
- `test_render_prompt_injects_types_and_text` asserts `renderExtractionPrompt(t, types)` returns byte-identical messages across 2 calls with identical input (determinism).
- `test_parse_extraction_fail_soft_on_malformed` asserts a malformed record is skipped, a non-numeric strength yields `weight === 1.0`, and empty input yields `{entities: [], edges: []}` — with 0 thrown exceptions.

#### DoD
- Unit tests green; 100% of the parser's branches (entity/relationship/malformed/empty) covered.

## Phase 2 — `LlmGraphExtractor` adapter

### Task T2.1 — `createLlmGraphExtractor` implementing `GraphExtractor` (async, metered)

#### Why this step
Action: create `createLlmGraphExtractor({llmProvider, model?, entityTypes?})` returning a `GraphExtractor`
whose async `extract(text)` renders the prompt, calls `llmProvider.generate(messages, {temperature:0, model})`,
parses the response, maps to `Extraction` (entities: name+`normalizeEntityName`+type+mentionCount 1; edges:
map src/dst names → normalized, weight from strength; drop relationship whose endpoints are not extracted
entities — orphan filter), and exposes token usage. Reasoning: this is the DIP adapter (ADR-M0-1) that
turns the pure parser into a drop-in extractor; temperature 0 makes it reproducible (ADR-M0-4); the
orphan filter (MS-GraphRAG `utils.py:13-53`) drops hallucinated edges.

#### Files to edit
- `packages/core/src/domain/extraction/llm-graph-extractor.ts` (NEW)
- `packages/core/src/domain/extraction/index.ts` (export factory + option types)

#### TDD
- RED: with a STUB `LlmProvider` returning a canned MS-GraphRAG response, `extract(text)` yields entities carrying `type` + edges with weight, normalized names matching `normalizeEntityName`. `test_llm_extractor_maps_response_to_typed_extraction`.
- RED: a relationship whose endpoint is not an extracted entity is dropped (orphan filter). `test_llm_extractor_drops_orphan_edges`.
- RED: an LLM error (stub throws) propagates as a typed error OR yields empty extraction fail-soft (per contract) — assert the chosen contract. `test_llm_extractor_fail_soft_on_llm_error`.
- GREEN: implement the adapter.
- REFACTOR: SRP — parsing stays in the pure module; the adapter only orchestrates + maps.

#### Failure scenarios
See `## Failure scenarios`.

#### Acceptance criteria
- `test_llm_extractor_maps_response_to_typed_extraction` asserts `extract(text)` resolves to an `Extraction` whose entities carry `type` and whose edges carry `weight`, with `normalizedName === normalizeEntityName(name)`.
- `test_llm_extractor_passes_temperature_zero` asserts the stub `generate` receives `{temperature: 0}` and no `model` override when unset.
- `test_llm_extractor_drops_orphan_edges` asserts an edge whose endpoint is absent from the entity set produces 0 edges in the returned `Extraction`.

#### DoD
- Unit tests green (stub provider, zero real tokens); typecheck clean.

## Phase 3 — Wiring + real-boundary integration

### Task T3.1 — flag selection in the worker + metric + real-OpenAI integration test

#### Why this step
Action: in `worker.ts`, when `THEORAG_GRAPH_EXTRACTION` is on AND `THEORAG_GRAPH_EXTRACTION_LLM==='true'`,
inject `createLlmGraphExtractor({llmProvider})` as `deps.extractor` instead of `createHeuristicExtractor()`;
emit a `graph_extraction_llm_*` metric/log from the stage; add the integration test. Reasoning: this is the
wiring triad — a production caller (worker), a real-boundary integration test (PG+OpenAI), and a runtime
metric — that proves the LLM path is actually reachable and lands data, not an orphan module.

#### Files to edit
- `packages/api/src/worker.ts` (flag branch selecting the LLM extractor)
- `packages/core/src/domain/pipeline/stages/extract-stage.ts` (emit `graph_extraction_llm_entities`/`_edges` when the extractor is the LLM one — via a returned count already present; add a log/metric line)
- `packages/api/test/**` integration test (NEW)

#### TDD
- RED (integration, real PG + real OpenAI): ingest an entity-rich text with `THEORAG_GRAPH_EXTRACTION_LLM=1`; assert `graph_entities` has ≥2 rows with a non-default `type` (e.g. `person`/`organization`) and `graph_edges` connects them. `test_llm_extraction_lands_typed_entities_over_real_openai`.
- RED (integration): with the flag OFF, ingest is byte-identical to the heuristic path (same entity count for a fixture). `test_flag_off_is_heuristic_byte_identical`.
- GREEN: wire the flag branch + metric.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios` — the integration test also asserts a fail-soft path (malformed/empty response → ingest still succeeds, graph simply sparser).

#### Concurrency tests
(none — single-threaded ingest per document)

#### Acceptance criteria
- `test_llm_extraction_lands_typed_entities_over_real_openai` asserts, after a real-OpenAI ingest with the flag on, `graph_entities` returns ≥2 rows with `type NOT IN ('entity')` and `graph_edges` returns ≥1 row linking them.
- `test_flag_off_is_heuristic_byte_identical` asserts, with the flag unset, the ingested entity count equals the heuristic path's count for the same fixture.
- The integration run logs a `graph_extraction_llm_entities` value > 0 (wiring pillar c observed).

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration` green (the new test); wiring triad complete (caller=worker, integration test, metric).

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG
- `pnpm --filter @usetheo/rag typecheck && pnpm --filter @usetheo/rag test` green.
- `pnpm --filter @usetheo/rag-api typecheck && test` green; the new integration test green over real OpenAI.
- Lint clean; coverage ≥ 90% on changed files, 100% on the pure parser (critical path).
- `CHANGELOG.md [Unreleased] § Added` entry (Rule 6).
- Wiring triad verified for `createLlmGraphExtractor` (caller in worker, integration test, metric).

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v6 M0 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | `LlmGraphExtractor` satisfies the `GraphExtractor` port (async-capable) | T0.1, T2.1 | port union widened + adapter |
| 2 | Typed entities carry `type` end-to-end (no migration) | T0.1, T2.1, T3.1 | `type?` added; schema column exists |
| 3 | MS-GraphRAG prompt + deterministic fail-soft parser (ported MIT) | T1.1 | pure module + parser unit-tested |
| 4 | Single LLM call/chunk, no gleaning (ADR-M0-3) | T2.1 | adapter one generate call |
| 5 | Off by default; flag-off byte-identical (ADR-M0-4) | T3.1 | worker flag branch + off-test |
| 6 | Temperature 0 deterministic | T2.1 | generate temperature 0 |
| 7 | Orphan-edge filter (hallucination cleanup) | T2.1 | drop edges without entity endpoints |
| 8 | Real-OpenAI integration proof (typed entities + edges land) | T3.1 | integration test over real PG+OpenAI |
| 9 | Runtime metric (wiring pillar c) | T3.1 | graph_extraction_llm metric |
| 10 | Edge-description persistence deferred to M2 (ADR-M0-2) | N/A — deferred | out of scope, documented |

**Coverage: 10/10 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Cost unbounded in M0 (one LLM call/chunk, no cache/ceiling yet) | HIGH | Off by default; integration test uses a tiny corpus; the cache+ceiling land in M1 before any real-corpus run | M1 |
| 2 | LLM hallucinated / malformed output (bad tuples, non-existent entities) | MEDIUM | Deterministic fail-soft parser (skip malformed, default weight) + orphan-edge filter + best-effort extract-stage (never crashes ingest) | T1.1 / T2.1 |
| 3 | Entity-name normalization mismatch (LLM title-case vs heuristic) splits nodes | MEDIUM | Reuse `normalizeEntityName` for node identity (same as heuristic); `type` is secondary | T2.1 |
| 4 | Determinism vs LLM variance (temperature 0 is not perfectly deterministic) | LOW | Integration test asserts a STRUCTURAL invariant (≥2 typed entities + an edge), not an exact entity set | T3.1 |

## Unresolved Questions

- Exact metric surface: reuse the existing extract-stage return counts vs a new counter. Resolved at T3.1 (mirror the M1 `_generated`/`_tokens` logging shape). No blocker.
- Whether to persist `token usage` from extraction in M0 or defer to M1's cost milestone — M0 exposes it on the return; persistence/ceiling is M1. (none blocking)

## Failure scenarios

External I/O = the OpenAI chat completion via `LlmProvider`. Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| LLM timeout / 5xx / connection reset | Stub `LlmProvider.generate` throws (unit T2.1); integration relies on the provider's own error | The extractor's `extract` fail-soft returns empty extraction OR propagates a typed error that the best-effort extract-stage swallows — ingest SUCCEEDS, graph simply not populated for that doc (never a crashed ingest; `extract-stage.ts:6-9` best-effort contract). |
| Malformed LLM response (bad tuples) | Fixture with broken records (unit T1.1) | Parser skips malformed records, defaults weight 1.0, returns whatever parsed — no throw. |
| Empty / no-entity response | Fixture with only `<|COMPLETE|>` (unit T1.1) | Empty `Extraction`; extract-stage `continue`s (no upsert) — byte-identical to a chunk the heuristic found nothing in. |
| Hallucinated relationship (endpoint not an entity) | Fixture with an orphan relationship (unit T2.1) | Orphan-edge filter drops it before upsert. |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck|test` + `@usetheo/rag-api typecheck|test|test:integration` green.
- Lint clean; coverage ≥90% changed / 100% pure parser.
- Wiring triad complete for `createLlmGraphExtractor`.
- Flag off → ingest byte-identical (no behavior change when disabled).
- CHANGELOG `[Unreleased]` updated.
- No new runtime dependency (deps-audit clean).
