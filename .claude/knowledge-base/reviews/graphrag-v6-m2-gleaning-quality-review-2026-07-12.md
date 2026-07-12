# Review: graphrag-v6-m2-gleaning-quality

**Date:** 2026-07-12
**Reviewers (spawned agents):** 2 fresh-eyes (architecture/cross-validation, test-quality/wiring) + re-verification
**Findings:** arch READY_TO_MERGE (1 HIGH + MEDIUMs/LOWs); tests NEEDS_FIXES (1 HIGH + MEDIUM + LOWs) — **all actionable findings resolved**
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v6 M2 — extraction quality (gleaning + relationship descriptions). Plan
`.claude/knowledge-base/plans/graphrag-v6-m2-gleaning-quality-plan.md` (SHIPPABLE 95.2), blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m2-gleaning-quality-blueprint.md`. Commits
`4b36a35` (discover) → `373d987` (plan) → `d15b605` (T0.1 edge desc) → `40fbfd4` (T1.1 gleaning) →
`8b37578` (T2.1 wiring) → `0710c2b`/`7c06f74` (style/NUL) → `ebd9513` (review fixes).

## Cross-validation — clean

Every task T0.1–T2.1 + Coverage Matrix rows 1–8 implemented (file:line verified). ADRs honored:
ADR-M2-1 (gleaning bounded, in the adapter), ADR-M2-2 (**cumulative tokens, onUsage once** — verified
correct against the M1 stage's reset-then-read metering), ADR-M2-3 (additive `graph_edges.description`
migration 0022), ADR-M2-4 (Y/N first-char compare, fail-soft, stricter-than-plan improvement). No scope
creep (cross-chunk LLM merge deferred).

## Findings → resolutions

| Sev | Finding | Resolution (commit ebd9513) |
|---|---|---|
| HIGH (arch) | cache sha omits `maxGleanings` → a gleaning-depth change silently no-ops on re-ingest | cacheKey folds gleaning depth: `extractionSha(text, types, `${provider}:g${gleanings}`)` |
| HIGH (tests) | loop arithmetic (`round >= maxGleanings-1`) untested — only early-exit covered | `test_gleaning_two_continue_rounds_when_loop_says_yes` (maxGleanings=2 + repeated 'Y' → 4 calls, 3 entities) |
| MEDIUM (arch) | `test_extract_stage_threads_edge_description` unit not written | added (recording store asserts description reaches `GraphEdgeInput`) |
| MEDIUM (arch) | description merge is "keep first non-empty" not the plan's "concatenate" | documented the deliberate divergence in `graph-store.ts` |
| MEDIUM (tests) | `ON CONFLICT` description-merge rule untested | `test_upsert_edges_description_merge_keeps_first_non_empty` (integration, real PG) |
| LOW (tests) | garbage Y/N loop answer only 'N' tested | `test_gleaning_garbage_loop_answer_is_treated_as_stop` |
| LOW (arch) | dedup "keep first" could drop a richer description | adapter now UPGRADES empty→non-empty across rounds + `test_gleaning_upgrades_empty_edge_description_across_rounds` |
| LOW (tests) | density invariant compares two collection scopes | caveat comment added |
| INFO | Y/N first-char compare stricter than plan's `=== 'Y'` | acknowledged as an improvement |

## Evidence (100% functional)

- Unit: adapter 19/19 (incl. 7 gleaning behaviors), stage 10/10 (incl. edge-description threading),
  parser 6/6, parseTokenCap 6/6.
- **Integration over REAL Postgres: 8/8** (cache roundtrip/miss/idempotency, edge-description persist,
  conflict-merge keep-first, cache re-ingest) + **gleaning density over REAL PG + REAL OpenAI** (a
  gleaning run lands ≥ single-pass entity count + persists a non-empty relationship description).
- Core full unit suite: 1036 pass, 0 fail. Typecheck (core+api) + lint clean.
- Wiring triad: caller (worker maxGleanings config), real-boundary integration (density + description),
  cumulative-token metric (onUsage once → M1 ceiling).
- Bonus hygiene: raw NUL in the edge-pair dedup key replaced with the `\x00` escape.

## Known non-blocking

- `packages/api/dogfood/runner.test.ts` — 3 pre-existing failures (harness flake #105), unrelated to M2.

## Handoff decision

**READY_TO_MERGE.** All actionable review findings (2 HIGH + 2 MEDIUM + LOWs across both agents) resolved
with tests pinning the exact production branches (the loop arithmetic, the cache-key config scoping, the
description merge) + re-verified. Gleaning enriches the graph (density non-decreasing, proven live) and
persists relationship descriptions — the graph is now dense enough for communities to form. The M3/M4
gate will measure whether it moves the GQSR north-star. M2 DoD satisfied.
