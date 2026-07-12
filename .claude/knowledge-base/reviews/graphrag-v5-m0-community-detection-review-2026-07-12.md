# Review: graphrag-v5-m0-community-detection (ROADMAP-v5 M0)

**Date:** 2026-07-12
**Cycle:** cycle-review
**Reviewers (spawned agents):** 2 fresh-eyes (backend/data-layer + test-quality/cross-validation)
**Commits under review:** 13497d2 (impl) + 571fd2d (review fixes) on `develop`
**Plan:** `.claude/knowledge-base/plans/graphrag-v5-m0-community-detection-plan.md` (SHIPPABLE 95.6)
**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/graphrag-v5-m0-community-detection-blueprint.md`

## Verdict: READY_TO_MERGE

No BLOCKER (the one raised was a false positive — see below), no unresolved HIGH. One real bug and two test-gaps found by review were fixed in 571fd2d; the pre-existing integration-harness flake is filed as #105.

## Scope

M0 of ROADMAP-v5 (GraphRAG global-sensemaking): a purely-structural, no-LLM community-detection
pass that clusters the entity/edge graph (per workspace+collection) into hierarchical Louvain
communities and persists them to new pgvector `graph_communities` + `graph_community_members`
tables, behind the `LOOPKNOWLEDGE_GRAPH_COMMUNITIES` flag (off by default → ingest byte-identical),
best-effort, emitting `graph_communities_detected`. Foundation for M1 (LLM reports) + M2
(`strategy:'global'`).

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| F1 | BLOCKER (backend) | `graph-communities.integration.test.ts` reported ~50% flaky (FK 23503) | **FALSE POSITIVE** — the reviewer ran during a working-tree reset it self-reported; re-verified 8/8 isolated + 3/3 both-files + whole graph-store dir green. Not flaky. |
| F2 | HIGH (test-quality) | Coverage Matrix row 3 claimed a "scale note in integration test" that didn't exist | **FIXED** 571fd2d — added `scale_note_clusters_a_larger_graph_correctly_and_deterministically` (100-entity/20-clique → 20 communities, deterministic) + amended the matrix wording (M0 = correctness; 1M ceiling deferred). No CHANGELOG scale overclaim (confirmed). |
| F3 | LOW→bug (test-quality) | Untested defensive branches (self-edge, unknown-entity, singleton-fallback) | **FIXED** 571fd2d — negative-case test added; it caught a REAL bug: the provenance rollup counted self-edges (src===dst) even though graph construction skips them. Fixed `community-detection.ts` to skip src===dst in provenance. |
| F4 | MEDIUM (both) | Full `test:integration` suite flaky (truncateAll vs in-flight inserts, SQLSTATE 23503) | **FILED #105** — proven pre-existing (fails 2/3 at HEAD~1 too); not an M0 regression. Not blocking. |
| F5 | LOW (backend) | `louvain as unknown as {...}` cast is sound but redundant | Kept — harmless; the cast documents the CJS-interop narrowing. |

## Confirmed correct (both reviewers, positively verified)

- **Transaction correctness:** `replaceCommunities` runs on ONE pinned client (`pool.connect()`), avoiding the Pool-spreads-BEGIN/COMMIT bug; `client.release()` in `finally` on all paths (success/failure/connect-failure); ROLLBACK on error; typed `CommunityStoreError` (Rule 8).
- **Concurrency:** per-scope `pg_advisory_xact_lock` is transaction-scoped + keyed to workspace+collection → last-writer-wins holds under READ COMMITTED with disjoint keys (a reviewer proved the lock bites by removing it and observing the mixed 3-row state).
- **Model-B tenancy:** every write/read carries `workspace_id`+`collection_id`; FK cascade to workspaces/graph_entities; isolation integration test real.
- **SQL:** the multi-row VALUES insert is parameterized/injection-safe and correctly avoids the `unnest($::text[][])` flatten bug (each `source_chunk_ids` is a per-row `text[]`); migration 0019 matches `schema.ts`.
- **Algorithm:** seeded Louvain, level 0 = coarsest, singleton levels filtered, keep-all-components (ADR D3, no `use_lcc`), intra-community-edge provenance (ADR D5), deterministic.
- **Wiring triad:** caller (`worker-stage-executor.ts`, flag-gated, best-effort, after extract) + integration test + `graph_communities_detected` metric.
- **All 5 ADRs honored** (D1 spine, D2 Louvain, D3 keep-all-components, D4 no-LLM, D5 provenance); edge + negative lenses both covered; honest M1/M2 scope (`summary`/`embedding` nullable placeholders).

## Quality gates (final, post-fix)

- `pnpm --filter looprag test`: **779/779** unit green, 0 type errors.
- M0 integration (`graph-communities` + `communities-stage`): **8/8**, stable 3/3 + 8/8 isolated runs.
- Full `test:integration` (single run): 322 passed / 9 skipped (the cross-file flake is #105, pre-existing).
- `typecheck` + `lint` (core + api): clean (api has 6 pre-existing warnings unrelated to M0).
- `/deps-audit`: `graphology` + `graphology-communities-louvain` + `seedrandom` — all MIT, 0 CVE.
- code-quality sanity: no dead exports (all 3 new public factories have production callers); no symbol fabrication.

## Handoff

READY_TO_MERGE on `develop`. Queued behind the release train (M23 PR #102 open). Next: ROADMAP-v5 M1 (community reports).
