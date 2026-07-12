# Review: graphrag-v6-m1-extraction-cache

**Date:** 2026-07-12
**Reviewers (spawned agents):** 2 fresh-eyes (architecture/cross-validation, test-quality/wiring) + re-verification pass
**Findings:** both NEEDS_FIXES (2 HIGH + 4 MEDIUM + LOW across the two) — **all actionable findings resolved**
**Verdict:** READY_TO_MERGE

## Milestone

ROADMAP-v6 M1 — extraction cost control (sha cache + fail-closed ceiling). Plan
`.claude/knowledge-base/plans/graphrag-v6-m1-extraction-cache-plan.md` (SHIPPABLE 92.0), blueprint
`.claude/knowledge-base/discoveries/blueprints/graphrag-v6-m1-extraction-cache-blueprint.md`. Commits
`82529f5` (T0.1 table) → `8a29e50` (T1.1 sha+onUsage) → `c7bb6b6` (T2.1 stage cache+ceiling) →
`d2ff049` (T3.1 wiring) → `7fdb441` (NUL escape) → `ddeff8f` (review fixes).

## Cross-validation — clean

Every task T0.1–T3.1 + Coverage Matrix rows 1–8 implemented (file:line verified). All ADRs honored:
ADR-M1-1 (cache/ceiling in the stage, port has no scope), ADR-M1-2 (onUsage callback, Extraction not
widened), ADR-M1-3 (new table mirror), ADR-M1-4 (fail-closed + fail-fast parse). No scope creep
(gleaning/edge-desc deferred to M2). CHANGELOG present. `parseTokenCap` DRY-shared with the v5 reports cap.

## Findings → resolutions

| Sev | Finding | Resolution (commit ddeff8f) |
|---|---|---|
| HIGH | `lastUsage` worker-lifetime shared ref (race-free only by the single-sequential-worker invariant) | Reset per-chunk + a comment binding the pg-boss single-worker invariant + a flag that batchSize>1 must switch to a per-call sink. Latent (not live). |
| HIGH | reused run never asserted the cached entities reach the graph | `test_extract_stage_reuses_cached_extraction_zero_llm` asserts `entity_count>0`; integration asserts `countByWorkspace().entities>0` on reuse |
| HIGH | no "changed text → cache miss → re-extract" negative test | `test_changed_chunk_text_is_a_cache_miss_and_re_extracts` (unit) + `..._over_real_pg` (integration, UPDATE chunks text) |
| MEDIUM | empty-extraction cache poisoning (a failed LLM result was cached) | Skip `putCachedExtraction` when the extraction is empty; `test_empty_extraction_is_not_cached` |
| MEDIUM | model axis not in the sha (provider flip → stale cross-provider hit) | cacheKey folds `LOOPKNOWLEDGE_LLM_PROVIDER` into the sha (provider-scoped cache) |
| MEDIUM | untested provider-omits-usage branch (could disable the ceiling) | `test_llm_extractor_reports_zero_tokens_when_usage_absent` |
| MEDIUM | cap=0 stage halt untested; ceiling boundary thin | `test_token_cap_zero_halts_before_the_first_extraction` |
| MEDIUM | parseTokenCap silently accepts fractional | `Number.isInteger` guard + `test_fractional_value_is_rejected` |
| LOW | `graph_extraction_cache` not in truncateAll | added to the TRUNCATE list |
| LOW | per-doc vs per-run cap wording | clarified in the stage comment |

## Evidence (100% functional)

- Unit: extract-stage 9/9 (M0 await 2 + M1 cache 7), adapter 11/11, parser 6/6 (incl. sha determinism),
  parseTokenCap 6/6.
- **Integration over REAL Postgres: 6/6** — cache roundtrip/miss/idempotency (3) + zero-new-LLM-call
  re-ingest (counting provider, exact delta 0) + reused-run graph populated + changed-text cache miss.
- Core full unit suite: 1026 pass, 0 fail. Typecheck (core+api) + lint clean.
- Wiring triad: caller (worker cacheKey/lastUsage/tokenCap), real-boundary integration (counting
  provider), metrics (generated/reused/tokens/halted emitted + asserted).
- Bonus hygiene: raw NUL bytes in the sha separator + the pre-existing graph-store edge-key delimiter
  replaced with the `\x00` escape (byte-identical runtime, proper-text source).

## Known non-blocking

- `packages/api/dogfood/runner.test.ts` — 3 pre-existing failures (harness flake #105), unrelated to M1.

## Handoff decision

**READY_TO_MERGE.** All actionable review findings (2 HIGH + 4 MEDIUM + LOW from both agents) resolved
with tests exercising the exact production branches, re-verified. The headline "zero new LLM calls on
unchanged re-ingest" is proven over real PG with an exact call-count delta of 0; the negative twin
(changed text → miss) and the no-poisoning contract are now proven too. M1 DoD satisfied.
