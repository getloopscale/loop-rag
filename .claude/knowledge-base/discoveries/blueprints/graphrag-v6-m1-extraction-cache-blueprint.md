# Blueprint — ROADMAP-v6 M1: extraction cost control (sha cache + fail-closed ceiling)

> Discover deliverable for ROADMAP-v6 M1. The reference is INTERNAL: the v5 M1 community-report
> sha-cache + fail-closed token ceiling, which already ships and works. M1 mirrors it exactly for
> LLM extraction so an unchanged chunk costs zero new LLM calls and a per-run cost ceiling halts
> fail-closed. No external references needed (parsimony) — the pattern is proven in-tree.

## Goal (M1)

Make M0's LLM extraction affordable + re-ingest-safe: a sha-keyed extraction cache (unchanged chunk →
zero new LLM calls) + a per-run token/cost ceiling that halts fail-closed, mirroring v5 M1.

## The reference pattern (v5 M1 community reports) — cited in-tree

- **Cache table** `graph_community_reports` (`schema.ts`): `(workspace_id, collection_id, report_sha)`
  UNIQUE index; stores the cached content. Survives the M0 community wipe because it is keyed by a
  content sha, not by a community id.
- **Store methods** (`community-store.ts:80,82,260,292`): `getCachedReport(scope, sha)` /
  `putCachedReport(scope, record)`.
- **sha** = sha256 over the community's stable inputs (sorted member ids + sorted chunk ids) —
  deterministic, so an unchanged community hits the cache.
- **Fail-closed ceiling** (`community-reports-stage.ts:7,32,35,44,77`): `tokenCap?`, `tokensUsed`,
  `halted`; generation halts FAIL-CLOSED once `tokensUsed >= tokenCap` (already-written rows intact).
- **Metrics**: `graph_community_reports_generated` / `_reused` / `_tokens`.
- **Fail-fast cap parse** (`worker.ts:761-770`): a typo in the cap env throws at boot (never silently
  disables the ceiling) — the v5 M1 review fix.

## Architecture findings

- **The cache needs `scope`; the `GraphExtractor` port does not carry it.** `extract(text): Extraction`
  has no workspace/collection. The extractor is constructed ONCE at worker startup, not per-doc. So a
  cache keyed by `(scope, sha)` cannot cleanly be a `GraphExtractor` decorator (the port lacks scope).
  **ADR-M1-1:** the cache + ceiling live in the **extract-stage** (which has `scope` per doc), mirroring
  the v5 M1 reports-stage — NOT a decorator. The stage, when given a cache store + the LLM path, does the
  sha lookup, the token accounting, and the fail-closed halt.
- **The extractor must report token usage.** `extract` returns `Extraction` (no tokens). **ADR-M1-2:**
  add an optional `onUsage?(usage)` callback to `LlmGraphExtractorOptions` — the adapter invokes it after
  each `generate` with `res.usage`. The stage accumulates it for the ceiling + the `_tokens` metric. This
  ALSO closes the M0 architecture-review LOW (per-chunk LLM observability) — the swallowed-chunk / token
  signal now surfaces.
- **The extraction_sha key.** `sha256(text + '\0' + entityTypes.join(',') + '\0' + (model ?? ''))` — the
  inputs that determine the extraction output (chunk text + the prompt's variable bits). Deterministic
  (temperature 0), so an unchanged chunk with the same config hits the cache. Cache stores the PARSED
  extraction (entities + edges as JSONB) + the token count.
- **The cache saves the LLM CALL, not the upsert.** On a hit, the stage skips `extractor.extract` but
  still upserts the cached entities/edges (idempotent, cheap). The expensive axis (the OpenAI call) is
  what the cache eliminates.
- **Only the LLM path caches.** The heuristic is cheap/deterministic — caching it is pointless. The
  cache+ceiling engage only when `graphExtractionLlm` + a cache store are present (mirrors how M1 reports
  engaged only under their flag).

## ADRs

- **ADR-M1-1 — cache + ceiling in the extract-stage, not a decorator.** The port lacks `scope`; the stage
  has it. *Rejected:* a `GraphExtractor` decorator — cannot key the cache by scope without widening the
  port (churns the M0 contract + the heuristic). *Rejected:* threading scope through `extract(text, scope)` —
  a wider port change than M1 needs (YAGNI); the stage already owns scope + the upsert loop.
- **ADR-M1-2 — expose tokens via an `onUsage` callback on the adapter.** *Rejected:* widen `Extraction`
  to carry usage — pollutes the shape every consumer sees for an LLM-only concern; *rejected:* a separate
  `MeteredExtractor` type — duplicates the port. The callback is the minimal seam + closes the M0 LOW.
- **ADR-M1-3 — new `graph_extraction_cache` table + migration.** Mirror `graph_community_reports`:
  `(workspace_id, collection_id, extraction_sha)` UNIQUE, `entities`/`edges` JSONB, `tokens` int.
  *Rejected:* reuse an existing table — none stores per-chunk extraction; a dedicated table is the clean
  mirror. This is M1's ONE migration (edge-description persistence stays deferred to M2).
- **ADR-M1-4 — fail-closed token ceiling, fail-fast parse.** `LOOPKNOWLEDGE_GRAPH_EXTRACTION_TOKEN_CAP` parsed
  fail-fast at boot (typo throws; 0 = extract nothing; unset = no cap), halts extraction fail-closed once
  `tokensUsed >= cap`. *Rejected:* silent disable on bad value — the exact v5 M1 review bug; never repeat.

## Coverage Corner 1 — Integration Tests

- **Zero-LLM re-ingest** (the headline): ingest an entity-rich text with the LLM extractor + a cache
  store, then re-ingest the SAME text; assert the second ingest makes ZERO new LLM calls (a spying/counting
  provider shows `generated == 0`, `reused == chunk_count`) and the graph is identical. Real PG; the LLM
  provider can be a call-counting stub for determinism, plus a real-OpenAI smoke.
- **Fail-closed ceiling**: with `tokenCap` set below one chunk's cost, assert extraction halts (some
  chunks unextracted) and ingest still succeeds (fail-closed, best-effort).
- **Cache survives re-ingest** across new chunk ids (the sha is content-keyed, not chunk-id-keyed).

## Coverage Corner 2 — Dependencies

- **No new runtime dependency** (parsimony). Reuses `node:crypto` (sha256, already used by
  `community-report.ts`), the existing pg pool, the `graph_extraction_cache` migration (drizzle, already
  the migration tool). deps-audit: zero new packages.

## Coverage Corner 3 — Tools

- Vitest (unit: the sha function + the stage cache branch with a counting stub provider; integration:
  real PG zero-LLM re-ingest). drizzle migration + `db:push`/migration SQL for the new table. Metrics via
  the existing logger shape (`community-reports-stage` mirror).

## Coverage Corner 4 — Techniques

- **Content-sha caching** (the v5 M1 technique): a deterministic sha over stable inputs keys a durable
  cache; the expensive LLM call is skipped on a hit. **Fail-closed budgeting**: accumulate token cost,
  halt once the cap is reached, leaving already-written rows intact (never a partial-corruption). **Metering
  via callback** (`onUsage`): the pure adapter reports usage without owning I/O (DIP). **Fail-fast config
  parse**: a bad cap value throws at boot, never silently disables the safety.

## What M1 explicitly does NOT do (deferred)

- Gleaning / multi-round density (→ M2).
- Relationship-description persistence + `graph_edges` migration (→ M2).
- The real eval corpus + gate re-run (→ M3/M4).
- Cross-chunk LLM-summary entity merge (→ M2).

## Citations resolve (in-tree references)

`packages/core/src/domain/graph-store/community-store.ts` (getCachedReport/putCachedReport),
`packages/core/src/domain/pipeline/stages/community-reports-stage.ts` (tokenCap/halted/tokensUsed),
`packages/core/src/infrastructure/db/schema.ts` (`graph_community_reports` table),
`packages/api/src/worker.ts` (fail-fast cap parse). M0 outputs:
`packages/core/src/domain/extraction/llm-graph-extractor.ts`,
`packages/core/src/domain/pipeline/stages/extract-stage.ts`.
