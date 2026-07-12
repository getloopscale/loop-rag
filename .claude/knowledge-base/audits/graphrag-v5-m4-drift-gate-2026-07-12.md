# M4 DRIFT gate — decision audit

**Milestone:** ROADMAP-v5 M4 — DRIFT / incremental community maintenance (GATED on GQSR stall, stretch)
**Date:** 2026-07-12
**Decision:** **NOT-NEEDED-NOW** (evidence-backed completion — the audit IS the deliverable; no speculative code)
**milestone_id:** M4

## The gate (from ROADMAP-v5 M4)

> Recompute affected communities + reports incrementally as the corpus changes (DRIFT-style update)
> instead of a full batch re-index — **only if** GQSR stalls or the batch-recompute cost becomes the
> bottleneck. GATED: if the batch path is cheap enough and GQSR is healthy, close as an evidence-backed
> **not-needed-now**. The reopen trigger is a documented GQSR/cost signal.

BUILD requires at least ONE gate condition TRUE:
1. **GQSR stalls** (global-sensemaking quality degrades / plateaus below target), OR
2. **Batch-recompute cost is the bottleneck** (full re-index dominates ingest latency/cost).

## Evidence

### Gate condition 1 — GQSR stall? → **FALSE (no stall signal)**

> Precision note (n=1): GQSR=1.00 is a single global query on the s017 corpus — it says "at ceiling on
> this query", not "proven healthy at scale". The gate turns on the *absence of a downward stall trend*,
> which n=1 supports (there is no trend to react to); it does not require a large-n health proof. A
> broader GQSR trend needs more global scenarios (M3 already notes this) — that is future instrumentation,
> not a DRIFT trigger.


- M3 live dogfood (`.claude/knowledge-base/dogfood/evidence/2026-07-12-134616-graphrag-v5-m3/`):
  **GQSR = 1.00 (1/1)**, `DOGFOOD_PASS`, 0 regressions across 17 scenarios / 106 sub-cases.
- The accept signal is provably-non-fallback (M3 review `f58e095`): GQSR credits a global answer only
  when a `strategy:'global'` retrieval returns a `community_id`-tagged community report — not a vector
  fallback. So the 1.00 is a real global-sensemaking success, not theatre.
- There is no stall to react to: the metric is at ceiling on the entity-rich corpus, and where it reads
  0 (M2 stage-1 thematic-prose corpus) the cause is *no communities form* — an extraction/corpus-shape
  issue, NOT an incremental-maintenance one. DRIFT would not move that number.

### Gate condition 2 — Batch-recompute cost the bottleneck? → **FALSE (cheap)**

The batch recompute has two stages; the expensive axis is already incremental:

- **M0 community detection** (`community-detection.ts`, `community-store.ts`): **no-LLM**, seeded Louvain
  (`graphology-communities-louvain`), deterministic. Persistence is a scoped batch replace
  (`DELETE … WHERE workspace_id=$1 AND collection_id=$2` → set-based INSERT) under a transaction-scoped
  advisory lock. All in-memory graph work + cheap DB ops — no model calls on this path.
- **M1 community reports** (`community-reports-stage.ts`): the LLM axis (the only expensive one) is
  **already sha-cached**. Each community computes a `report_sha` over its stable inputs; a sha hit
  `REUSES a cached report on a sha hit (zero LLM)` (`community-reports-stage.ts:5`, `getCachedReport` →
  `reused++`). Only NEW or CHANGED communities trigger an LLM call, and a per-run token ceiling
  fail-closes. So an unchanged corpus re-ingest already costs ~zero LLM — the exact saving DRIFT would
  add, delivered by the cache.
- **Measured cost** (M3 live run): whole-run `openai_cost_usd = $0.00236`; `cost_per_1k_chunks = $2.36`
  is dominated by the answer/embedding calls, not by batch community recompute. The batch path is not
  the cost driver.

**Conclusion:** the LLM cost — the only part worth optimizing — is already incremental via the M1
sha-cache; the M0 batch is no-LLM and fast. A full-corpus re-index is not the bottleneck at current
scale, so DRIFT-style incremental maintenance would be **speculative expense** (Rules 10/11 — YAGNI/KISS)
with no measured problem to solve.

## Decision

**NOT-NEEDED-NOW.** Both gate conditions are FALSE. Per the M4 DoD, the audit is the deliverable and NO
speculative `updateCommunities()` code is written. This mirrors the valid evidence-backed completions of
v3 M3/M5 (a gated stretch milestone closed by evidence, not code).

## Reopen trigger (documented signal that flips this to BUILD)

Reopen M4 (BUILD `updateCommunities()`) when a released measurement shows EITHER:

1. **GQSR stall at scale** — GQSR trends DOWN across ≥2 releases while the corpus grows AND the cause is
   traced to stale community reports (communities detected but their reports lag corpus changes), not to
   extraction/corpus shape. i.e. the batch cadence, not the extractor, is the limiter.
2. **Batch recompute is a measured bottleneck** — ANY of:
   - ingest p95 becomes dominated by `communitiesStage` + `communityReportsStage` on a large graph
     (e.g. > ~30% of ingest wall-clock, or a hard SLA breach), OR
   - the M1 sha-cache **hit-rate collapses** (most communities churn every ingest → most reports
     regenerate → LLM cost scales with corpus size instead of with change size) — surfaced by the
     `graph_community_reports_generated` vs `_reused` metric ratio, OR
   - per-ingest community-recompute `cost_per_1k_chunks` on a real large corpus exceeds an agreed cost
     ceiling.

Until one of those fires, batch recompute + sha-cache is the correct, simpler design.

## Verification

- Evidence read: M3 dogfood evidence (GQSR + cost), `community-detection.ts` (no-LLM/deterministic),
  `community-store.ts` (batch-replace shape), `community-reports-stage.ts` (sha-cache / zero-LLM reuse).
- No code changed (NOT-NEEDED-NOW path). No new symbols, no dead code.
- Rules honored: 10 (KISS), 11 (YAGNI), 3 (honesty — a real gate run, not a rubber stamp).
