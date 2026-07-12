# Review: graphrag-v5-m1-community-reports (ROADMAP-v5 M1)

**Date:** 2026-07-12
**Cycle:** cycle-review
**Reviewers (spawned agents):** 2 fresh-eyes (backend/LLM-integration + test-quality/cross-validation)
**Commits under review:** bce8fe3 (schema) · 784c948 (store) · a9622ca (pure module) · 22914ca (stage+wiring) · 119d079 (review fixes) on `develop`
**Plan:** `.claude/knowledge-base/plans/graphrag-v5-m1-community-reports-plan.md` (SHIPPABLE 97.6)
**Blueprint:** `.claude/knowledge-base/discoveries/blueprints/graphrag-v5-m1-community-reports-blueprint.md`

## Verdict: READY_TO_MERGE

Two reviewers raised real findings; all actionable ones were fixed in 119d079. The one BLOCKER
(flaky stage test) was a false positive from concurrent review-agent DB contention.

## Scope

M1 of ROADMAP-v5: generate a metered LLM community report (title + summary + findings, MS-GraphRAG
prompt) + embedding per community, persisted onto the community + cached by content sha in
`graph_community_reports` (surviving M0's community wipe → zero-LLM reuse on unchanged communities).
Behind `LOOPKNOWLEDGE_GRAPH_COMMUNITY_REPORTS` (off by default), best-effort, with a fail-closed token
ceiling. First ingest-path LLM caller (relaxes the worker-never-LLM convention).

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| F1 | HIGH (backend) | `LOOPKNOWLEDGE_GRAPH_REPORTS_TOKEN_CAP` parsed with `Number()` → a typo (NaN) silently DISABLED the fail-closed ceiling (reintroducing the F-inf-4 bug class) | **FIXED** 119d079 — fail-fast parse throws at boot; unset=no cap; 0=generate-nothing valid |
| F2 | HIGH (test/cross-val) | Report context fed entity NAMES only; plan Goal promised members + intra-community edges | **FIXED** 119d079 — `listCommunitiesForReport` now fetches intra-community relationships; `buildReportContext` emits a weight-sorted Relationships section. Descriptions genuinely absent from M19 schema → reconciled in plan ADR-M1-5 (not an overclaim) |
| F3 | BLOCKER (test/cross-val) | Stage integration test flaky ~50% | **FALSE POSITIVE** — 10/10 green in isolation; the reviewer's failures were two review agents hitting the same DB concurrently (same class as pre-existing #105). Not an M1 defect |
| F4 | MEDIUM (both) | No mid-run partial-halt test (only the vacuous 0-cap case) | **FIXED** 119d079 — `halts_mid_run_with_partial_reports_intact_at_a_small_cap` (cap=30 → generate 1, halt, 1 row intact) |
| F5 | MEDIUM (test) | Embed-failure branch untested + behavior divergence (code dropped the community; plan says save with null embedding) | **FIXED** 119d079 — embed failure now persists the report with null embedding; `embed_failure_persists_report_with_null_embedding` added |
| F6 | LOW (backend) | `updateCommunityReport` outside the per-community best-effort try | **FIXED** 119d079 — wrapped update + cache-put per community |
| F7 | LOW (both) | Plan said USD cap; code ships token cap | **RECONCILED** — plan ADR-M1-2 amended (token cap, provider-agnostic; USD deferred); CHANGELOG already accurate |
| F8 | INFO (backend) | Stale worker-never-LLM docstring in `llm-provider-selection.ts` | **FIXED** 119d079 — updated to reflect ADR-M1-4 |

## Confirmed correct (both reviewers, positively verified)

- **Cache reuse (ADR-M1-3, headline):** `report_sha` = sha256 over sorted member ids + sorted chunk ids (order-independent); the separate sha-keyed `graph_community_reports` table survives M0's DELETE+INSERT; `second_run_reuses_cache_with_zero_new_llm_calls` re-runs detection between passes and asserts the fake LLM call count is unchanged + generated=0 + reused≥2. No path for the sha to differ for an unchanged community.
- **Cost ceiling (ADR-M1-2):** `tokenCap:0`→0 calls/halted; unbounded run never halts; `tokensUsed += usage.totalTokens ?? 0` safe; stop-before-next-call semantics (bounded overshoot, honest).
- **Best-effort:** malformed LLM → per-community skip (no garbage row); worker outer try/catch → never aborts ingest; flag off by default → ingest byte-identical; guard requires all four deps present.
- **Model-B tenancy + SQL:** all methods scoped by workspace+collection; unique index (ws, coll, report_sha) → same sha in two workspaces = two rows (isolation test); pgvector 1536 roundtrip; ON CONFLICT DO NOTHING idempotent; fully parameterized (no injection).
- **Wiring triad:** caller (`worker-stage-executor.ts` after communitiesStage) + integration tests + metrics (`graph_community_reports_generated/_reused/_tokens/_halted`).
- **ADRs honored:** D1 (MIT prompt), D2 (metered fail-closed — token cap), D3 (sha cache), D4 (worker LLM relaxation), D5 (members+relationships context; roll-up deferred). Embed full report text (ADR-M1-1/Q2). Typed errors (Rule 8): `CommunityStoreError` + `CommunityReportError`.

## Quality gates (final, post-fix)

- `pnpm --filter looprag test`: **787/787** unit green, 0 type errors.
- M1 unit (community-report): 8/8. M1 integration (store 7 + stage 7 = ... 13 shown together): **3/3 stable runs**; stage file 10/10 in isolation.
- Full `test:integration` (single run earlier): 322 passed / 9 skipped (cross-file flake = pre-existing #105).
- `typecheck` (core + api) clean; `lint` core clean, api 6 pre-existing warnings (unrelated).
- `/deps-audit`: no new deps in M1 (reuses `LlmProvider` + `Embedder` + `node:crypto`).

## Handoff

READY_TO_MERGE on `develop`. Queued behind the release train (M23 PR #102 open; v5 boxes flip via `--roadmap ROADMAP-v5.md`). Next: ROADMAP-v5 M2 (`strategy:'global'` map-reduce over reports, GATED on the eval-harness global-sensemaking stratum).
