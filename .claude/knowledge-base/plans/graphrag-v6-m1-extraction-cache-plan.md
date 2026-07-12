---
slug: graphrag-v6-m1-extraction-cache
milestone_id: M1
created_at: 2026-07-12
goal: Cache LLM extraction by content-sha so an unchanged chunk costs zero new LLM calls, with a fail-closed token ceiling, proven by a zero-new-call re-ingest integration test.
---

# Plan — ROADMAP-v6 M1: extraction cost control (sha cache + fail-closed ceiling)

## Goal

Add a content-sha extraction cache + a fail-closed per-run token ceiling to M0's LLM extraction —
**measured by an integration test that re-ingests an unchanged corpus and asserts ZERO new LLM calls**
(`generated == 0`, `reused == chunk_count`), mirroring the v5 M1 report-cache pattern.

## Context

Implements ROADMAP-v6 M1 (`ROADMAP-v6.md` § M1). Grounded in the blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m1-extraction-cache-blueprint.md` (mirror the
v5 M1 `graph_community_reports` sha-cache + fail-closed ceiling) and the v6 grill's cost posture (opt-in
+ sha-cache + fail-closed ceiling). M0 shipped the LLM extractor (unbounded cost); M1 makes it
affordable and re-ingest-safe. Gleaning (M2), edge-description persistence (M2), and the eval gate
(M3/M4) stay deferred.

## Baseline Context

### Files that will be touched

| File | LoC (today) | Last touch | Why it exists / what it does |
|---|---|---|---|
| `packages/core/src/infrastructure/db/schema.ts` | ~470 | v5 | Drizzle schema. M1 adds `graph_extraction_cache` (mirror `graph_community_reports`). |
| `packages/core/src/infrastructure/db/migrations/00NN_*.sql` | 0 (NEW) | — | The `graph_extraction_cache` DDL (mirror migration 0020). |
| `packages/core/src/domain/graph-store/graph-store.ts` | ~167 | v5/M19 | The graph store. M1 adds `getCachedExtraction`/`putCachedExtraction` (or a sibling `ExtractionCacheStore`). |
| `packages/core/src/domain/extraction/llm-entity-extractor.ts` | ~127 | v6/M0 | The pure module. M1 adds `extractionSha(text, entityTypes, model)`. |
| `packages/core/src/domain/extraction/llm-graph-extractor.ts` | ~90 | v6/M0 | The adapter. M1 adds an `onUsage?(usage)` callback invoked after each `generate` (ADR-M1-2). |
| `packages/core/src/domain/pipeline/stages/extract-stage.ts` | ~90 | v6/M0 | The stage. M1 makes it cache-aware: sha lookup, token accounting, fail-closed halt (ADR-M1-1). |
| `packages/api/src/worker.ts` | ~810 | v6/M0 | Wires the cache store + `THEORAG_GRAPH_EXTRACTION_TOKEN_CAP` (fail-fast parse) + metrics. |
| `CHANGELOG.md` | — | — | Rule 6 entry. |

### Current callers / dependents

- `extractStage` — the only production caller of `extractor.extract` (`extract-stage.ts:52`), invoked by `worker-stage-executor.ts:281` + `ingest.ts:133`. M1 changes the stage internals (cache lookup) without changing its signature to callers.
- `createLlmGraphExtractor` — called at `worker.ts` (M0 wiring). M1 adds the `onUsage` option there.
- The v5 M1 reports-stage (`community-reports-stage.ts`) — the pattern being mirrored; NOT modified.

### Domain glossary

- **extraction_sha** — `sha256(text + '\0' + entityTypes.join(',') + '\0' + (model ?? ''))`; the cache key (deterministic under temperature 0).
- **ExtractionCacheStore** — the port `getCachedExtraction(scope, sha)` / `putCachedExtraction(scope, sha, extraction, tokens)`.
- **tokenCap** — per-run token ceiling; extraction halts fail-closed once `tokensUsed >= tokenCap`.
- **onUsage** — the adapter callback reporting `res.usage` per generate, so the stage accumulates tokens.

### Architecture boundaries affected

Domain change behind the existing ports + ONE new migration (`graph_extraction_cache`). The cache/ceiling
live in the extract-stage (which owns `scope`), not a decorator (ADR-M1-1). The adapter stays pure
(reports usage via callback, does not own I/O — DIP). Composition root (`worker.ts`) wires the cache
store + cap. No change to the `GraphExtractor` port shape.

## Prior Art & Related Work

- Blueprint (above) — the v5 M1 report-cache pattern, cited in-tree.
- Internal pattern mirrored exactly: `community-store.ts` (getCachedReport/putCachedReport),
  `community-reports-stage.ts` (tokenCap/tokensUsed/halted), `graph_community_reports` table +
  migration 0020, `worker.ts` fail-fast cap parse.

## ADRs

- **ADR-M1-1 — cache + ceiling in the extract-stage, not a decorator.** The `GraphExtractor` port carries no `scope`; the stage does. *Rejected:* a decorator (can't key the cache by scope without widening the port — churns M0 + the heuristic); threading `scope` into `extract(text, scope)` (wider than needed, YAGNI).
- **ADR-M1-2 — expose tokens via an `onUsage` callback on the adapter.** *Rejected:* widen `Extraction` to carry usage (pollutes the shape for an LLM-only concern); a separate `MeteredExtractor` type (duplicates the port). The callback is minimal and also closes the M0 architecture-review observability LOW.
- **ADR-M1-3 — new `graph_extraction_cache` table + migration (mirror `graph_community_reports`).** *Rejected:* reuse an existing table (none stores per-chunk extraction). M1's one migration; edge-description persistence stays deferred to M2.
- **ADR-M1-4 — fail-closed ceiling + fail-fast cap parse.** `THEORAG_GRAPH_EXTRACTION_TOKEN_CAP` parsed fail-fast at boot (typo throws; 0 = extract nothing; unset = no cap). *Rejected:* silent disable on bad value — the exact v5 M1 review bug.

## Dependency Graph

```
Phase 0 (schema + store) ─→ Phase 1 (sha + onUsage) ─→ Phase 2 (stage cache+ceiling) ─→ Phase 3 (wiring + integration)
                                                                                            └─→ Final (validation)
```

## Phase 0 — `graph_extraction_cache` table + store methods

### Task T0.1 — schema + migration + ExtractionCacheStore

#### Why this step
Action: add the `graph_extraction_cache` drizzle table (`(workspace_id, collection_id, extraction_sha)`
UNIQUE; `entities`/`edges` JSONB; `tokens` int) + its migration, and `getCachedExtraction` /
`putCachedExtraction` on the graph store (or a sibling store). Reasoning: this is the durable cache the
whole milestone hangs on — mirroring `graph_community_reports` (ADR-M1-3) means the shape is already
proven, so the risk is low and the pattern familiar.

#### Files to edit
- `packages/core/src/infrastructure/db/schema.ts` (NEW table)
- `packages/core/src/infrastructure/db/migrations/00NN_graph_extraction_cache.sql` (NEW)
- `packages/core/src/domain/graph-store/graph-store.ts` (store methods)

#### TDD
- RED: `test_extraction_cache_roundtrip` — `putCachedExtraction(scope, sha, ext, tokens)` then `getCachedExtraction(scope, sha)` returns the stored extraction + tokens (integration, real PG).
- RED: `test_extraction_cache_miss_returns_null` — an unknown sha returns null.
- GREEN: table + migration + methods.
- REFACTOR: none beyond mirroring the report-store shape.

#### Concurrency tests
(none — single-threaded per-chunk; the unique index + upsert ON CONFLICT is the race guard, mirror of the report cache)

#### Acceptance criteria
- `test_extraction_cache_roundtrip` asserts a stored extraction is returned verbatim (entities+edges+tokens) for the same `(scope, sha)`.
- `test_extraction_cache_miss_returns_null` asserts an unknown sha yields `null`.
- The migration applies cleanly (the table + unique index exist).

#### DoD
- `pnpm --filter @usetheo/rag typecheck` clean; the cache integration tests green (real PG).

## Phase 1 — extraction sha + token-usage callback

### Task T1.1 — `extractionSha` + `onUsage`

#### Why this step
Action: add `extractionSha(text, entityTypes, model)` to the pure module (sha256 over the stable
inputs) and an `onUsage?(usage)` callback to `LlmGraphExtractorOptions`, invoked after each `generate`.
Reasoning: the sha is the deterministic cache key; the callback is the minimal seam (ADR-M1-2) that lets
the stage meter tokens without the pure adapter owning I/O — and it closes the M0 observability LOW.

#### Files to edit
- `packages/core/src/domain/extraction/llm-entity-extractor.ts` (`extractionSha`)
- `packages/core/src/domain/extraction/llm-graph-extractor.ts` (`onUsage`)

#### TDD
- RED: `test_extraction_sha_is_deterministic` — same (text, types, model) → same sha; a changed text → a different sha.
- RED: `test_llm_extractor_reports_usage_via_callback` — the stub provider returns usage; `onUsage` is called with it.
- GREEN: implement both.
- REFACTOR: SRP — sha in the pure module, callback wiring in the adapter.

#### Acceptance criteria
- `test_extraction_sha_is_deterministic` asserts `extractionSha(t,ty,m) === extractionSha(t,ty,m)` and `!== extractionSha(t+'x',ty,m)`.
- `test_llm_extractor_reports_usage_via_callback` asserts `onUsage` receives `{totalTokens: 30}` from the stub.

#### DoD
- Unit tests green; typecheck clean.

## Phase 2 — cache + fail-closed ceiling in the extract-stage

### Task T2.1 — stage cache lookup + token accounting + halt

#### Why this step
Action: extend `extractStage` so that when a `cacheStore` (+ the LLM path) is present it computes
`extractionSha` per chunk, `getCachedExtraction` → hit: reuse the cached entities/edges (reused++, zero
LLM), miss: `extractor.extract` (with `onUsage` accumulating), `putCachedExtraction`, generated++; halt
fail-closed once `tokensUsed >= tokenCap`. Return `{entity_count, edge_count, generated, reused,
tokensUsed, halted}`. Reasoning: this is the milestone's core (ADR-M1-1) — the stage owns scope + the
upsert loop, so the cache lookup belongs here, exactly as v5 M1 put its cache in the reports-stage.

#### Files to edit
- `packages/core/src/domain/pipeline/stages/extract-stage.ts`

#### TDD
- RED: `test_extract_stage_reuses_cached_extraction_zero_llm` — a counting stub provider; first ingest extracts (generated=N), a second run over the same chunks reuses (generated=0, reused=N, zero new provider calls).
- RED: `test_extract_stage_halts_fail_closed_on_token_cap` — with `tokenCap` below one chunk's cost, extraction halts (`halted=true`) and the already-extracted rows remain.
- GREEN: implement the cache branch + accounting.
- REFACTOR: keep the heuristic path (no cacheStore) untouched.

#### Concurrency tests
(none — single-threaded per-chunk loop; cache upsert unique-index is the race guard)

#### Failure scenarios
See `## Failure scenarios`.

#### Acceptance criteria
- `test_extract_stage_reuses_cached_extraction_zero_llm` asserts the counting provider is called `chunk_count` times on the first ingest and `0` times on the second, with identical graph output.
- `test_extract_stage_halts_fail_closed_on_token_cap` asserts `halted === true` and no partial-row corruption when the cap is hit mid-run.
- The heuristic path (no cacheStore) is unchanged (existing extract-stage tests green).

#### DoD
- Unit tests green (counting stub, zero real tokens); typecheck clean.

## Phase 3 — wiring + real-boundary integration

### Task T3.1 — worker wiring (cache store + cap, fail-fast parse) + metrics + integration

#### Why this step
Action: in `worker.ts`, when `graphExtractionLlm` is on, construct the cache store + parse
`THEORAG_GRAPH_EXTRACTION_TOKEN_CAP` fail-fast (mirror the reports cap parse) + pass `onUsage` + emit
`graph_extraction_llm_generated`/`_reused`/`_tokens` + `cost_per_1k_chunks`; add the integration test.
Reasoning: the wiring triad — production caller (worker), real-boundary integration (zero-LLM re-ingest),
runtime metric — proves the cache actually saves calls in production, not just in a unit stub.

#### Files to edit
- `packages/api/src/worker.ts` (cache store + cap parse + wiring)
- `packages/api/src/worker-stage-executor.ts` (emit generated/reused/tokens metrics)
- `packages/core/tests/integration/pipeline/llm-extract-cache.integration.test.ts` (NEW)

#### TDD
- RED (integration, real PG + counting provider): ingest an entity-rich text, then re-ingest the same text; assert the provider is called only on the first ingest (`generated>0` then `generated=0, reused>0`), and the graph is identical.
- RED (integration): a real-OpenAI smoke that a second ingest of the same text records `reused == chunk_count` (zero new OpenAI cost).
- GREEN: wire the flag branch + metrics.
- REFACTOR: none.

#### Failure scenarios
See `## Failure scenarios`.

#### Concurrency tests
(none — single-threaded ingest per document)

#### Acceptance criteria
- `test_reingest_unchanged_makes_zero_new_llm_calls` asserts the counting provider's call count is `chunk_count` after the first ingest and unchanged after the second (delta 0).
- The worker emits `graph_extraction_llm_generated`/`_reused`/`_tokens` observable in the integration run.
- A bad `THEORAG_GRAPH_EXTRACTION_TOKEN_CAP` value throws at boot (fail-fast parse), asserted by a unit test.

#### DoD
- `pnpm --filter @usetheo/rag-api test:integration` green; wiring triad complete.

## Final Phase — Integration Validation

### Task TF.1 — full-suite green + CHANGELOG
- `pnpm --filter @usetheo/rag typecheck && test` green; `@usetheo/rag-api typecheck && test` green.
- The zero-LLM re-ingest integration test green (real PG); real-OpenAI smoke green.
- Lint clean; coverage ≥ 90% changed / 100% on the sha function + the cache branch.
- `CHANGELOG.md [Unreleased] § Added` entry (Rule 6).
- Wiring triad verified for the cache path (caller in worker, integration test, metrics).

## Coverage Matrix

| # | Gap / Requirement (ROADMAP-v6 M1 DoD) | Task(s) | Resolution |
|---|---|---|---|
| 1 | `extraction_sha` keys a cache; sha hit REUSES (zero LLM) | T0.1, T1.1, T2.1 | table + sha + stage cache branch |
| 2 | Cache survives re-ingest of unchanged chunks | T0.1, T2.1, T3.1 | content-keyed sha, not chunk-id |
| 3 | Per-run token ceiling halts FAIL-CLOSED | T2.1, T3.1 | tokensUsed >= cap → halt |
| 4 | Fail-fast cap parse (typo throws at boot) | T3.1 | mirror v5 M1 parse |
| 5 | Metrics generated/reused/tokens + cost_per_1k_chunks | T2.1, T3.1 | stage returns + worker logs |
| 6 | Zero-new-LLM-call proof on unchanged re-ingest | T3.1 | counting-provider integration test |
| 7 | Token usage exposed from the adapter (onUsage) | T1.1 | callback; also closes M0 observability LOW |
| 8 | Heuristic path unchanged (no cacheStore) | T2.1 | cache branch is LLM-only |

**Coverage: 8/8 functional requirements covered (100%)**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation | Owner |
|---|---|---|---|---|
| 1 | Cache staleness — a corpus edit that keeps the same chunk text reuses a stale extraction | MEDIUM | The sha includes the chunk text; identical text → identical extraction is correct (temperature 0). A prompt/model change is captured in the sha (entityTypes+model included) | T1.1 |
| 2 | Token ceiling too low silently truncates the graph | MEDIUM | Fail-closed halt is metered + surfaced (`halted` + `_tokens`); off by default (no cap unless set); fail-fast parse | T2.1, T3.1 |
| 3 | Cache table growth (one row per distinct chunk) | LOW | Bounded by corpus size; keyed by content sha (dedupes identical chunks); a future TTL/eviction is out of M1 scope (YAGNI) | (deferred) |
| 4 | onUsage callback not invoked when the provider omits usage | LOW | `res.usage` is optional; the stage treats missing usage as 0 tokens (never crashes the ceiling) | T1.1, T2.1 |

## Unresolved Questions

- Whether `cost_per_1k_chunks` for extraction reuses the M3 GQSR satellite helper or a local computation — resolved at T3.1 (reuse the dogfood `costPer1kChunks` shape). No blocker.
- Whether to store the token count per cache row or only accumulate per-run — store per row (T0.1) so a reused chunk contributes 0 new tokens transparently. (none blocking)

## Failure scenarios

External I/O = the OpenAI call (via the adapter) + Postgres (the cache table). Per `rules/error-handling.md`:

| Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|
| LLM failure on a cache miss | stub provider throws (unit) | Best-effort: empty extraction for that chunk (M0 contract), NOT cached (no poisoning); ingest succeeds |
| Cache-store failure (PG error) on get/put | stub store rejects (unit) | Degrade to extracting without cache (best-effort) OR surface a typed `GraphStoreError` the best-effort stage swallows — never a crashed ingest |
| Token cap reached mid-run | `tokenCap` below one chunk cost (unit T2.1) | Halt fail-closed (`halted=true`); already-extracted+cached rows intact; ingest succeeds |
| Provider omits `usage` | stub returns no `usage` (unit) | Treat as 0 tokens; the ceiling never crashes; the `_tokens` metric reflects only reported usage |

## Global DoD

- All phase DoDs met; Coverage Matrix 100%.
- `pnpm --filter @usetheo/rag typecheck|test` + `@usetheo/rag-api typecheck|test|test:integration` green.
- Zero-new-LLM-call re-ingest proven (counting provider) + real-OpenAI smoke.
- Fail-closed ceiling + fail-fast cap parse verified.
- Wiring triad complete; heuristic path unchanged.
- No new runtime dependency (deps-audit clean).
- CHANGELOG `[Unreleased]` updated.
