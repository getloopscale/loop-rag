# Implementation summary — v8-m0-corpus-scale-eval (ROADMAP-v8 M0)

**Date:** 2026-07-13 · **Branch:** develop · **Plan:** `knowledge-base/plans/v8-m0-corpus-scale-eval-plan.md`
(SHIPPABLE_WITH_CAVEATS) · **Blueprint:** `knowledge-base/discoveries/blueprints/v8-m0-corpus-scale-eval-blueprint.md`

## Commits

| Task | Commit | What |
|---|---|---|
| T2.1 | `b267ba0` | `communityReportHitRate` gold-free global metric (pure, deterministic) |
| T1.1 | `b963572` | deterministic 2Wiki-slice builder + committed factoid corpus (400 docs / 159 cases, Apache-2.0) |
| T1.2 | `650d3bc` | Operation Dulce global corpus (122 docs) + 18 authored global-sensemaking questions (MIT) |
| T3.1 | `0a99cb8` | measurement orchestrator `run-v8-scale-eval.ts` (injected retrieve seam) + `eval:v8-scale` script |
| T3.1 fixes | `1b306c6` | real-run bug fixes + bounded ingest/measurement (see below) |

## Wiring triad per task

| Task | (a) Caller | (b) Integration/boundary test | (c) Runtime metric |
|---|---|---|---|
| T2.1 metric | consumed by T3.1 orchestrator + re-exported from `@usetheo/rag/eval` barrel | `community-hit.test.ts` (4 pure tests) | n/a (pure metric) |
| T1.1 builder | committed datasets consumed by T3.1 | `build-2wiki-slice.test.ts` (gold-resolves, strata, determinism, id-collision) | n/a (build artifact) |
| T1.2 corpus | committed datasets consumed by T3.1 | `global-questions.test.ts` (≥15 cases, no-gold, unique ids) | n/a |
| T3.1 orchestrator | `eval:v8-scale` command (real retrieve) + the routing unit test | `v8-scale-eval.integration.test.ts` (per-stratum report shape, injected fakes) | ingest counts + cost.elapsed_ms surfaced in the report (asserted in the integration test) |

## Automated proof (100% green)

- Contract suite `pnpm --filter @usetheo/rag test`: **872 passed** (was 858 → +14 new tests).
- Integration `test:integration`: **203 passed** (incl. `v8_scale_eval_emits_per_stratum_report`).
- `typecheck`: 0 errors. `lint`: clean.
- The load-bearing correctness — stratum→metric routing (recall for factoid, community-hit for global) — is proven DETERMINISTICALLY by the injected-fake unit/integration tests (no OpenAI/Postgres needed).

## Real-run evidence + 4 production-path bugs the real run surfaced

Running `eval:v8-scale` against real Postgres + OpenAI proved the full pipeline (ingest → LLM extraction →
community build → retrieval) works end-to-end: a real run formed **73 entities + 111 communities** from a
bounded corpus. The real run surfaced 4 bugs the injected-fake tests could not (the value of real-infra
evidence — mirrors the earlier dogfood fallback-422 lesson), all fixed in `1b306c6`:

1. **`makeId('chunk')`** — "chunk" is 5 chars, violates the 2-4 char prefix rule → `makeId('chk')`.
2. **Fixed collection name** collided on `UNIQUE(workspace_id, name)` across re-runs → unique per-run name.
3. **Per-doc `communitiesStage`** re-clustered the whole graph + `replaceCommunities` on every call =
   O(docs²) redundant → build communities ONCE after extraction (O(docs)). Found by the run degenerating.
4. **Fixed corpus doc ids** collided on `chunks(document_id, index)` across runs → idempotent clean-slate
   delete (chunks/embeddings cascade), making the harness re-runnable.

Plus 2 harness knobs the M1 scale-law + M2 need anyway: `V8_MAX_DOCS` (bound ingest per corpus) +
`V8_MAX_CASES` (bound measured cases).

## Latency blocker — DIAGNOSED, HARDENED, and RESOLVED (M4-resilience brought forward)

A completed real run initially STALLED indefinitely: `communityReportsStage` makes O(communities) LLM
report-generation calls with no per-request timeout, so a slow/hanging OpenAI request blocked the whole run
(observed: node proc idle at 0% CPU, no active DB query, blocked on network I/O). Per the owner's decision
("harden the harness first — move M4 forward"), the eval harness was hardened (commit `bbcd1d0`):

1. **Per-request LLM timeout decorator** (`packages/core/eval/with-llm-timeout.ts`, 4 tests) — each
   `generate` gets an `AbortController` signal aborting after `V8_LLM_TIMEOUT_MS` (default 30s); combines a
   caller signal via `AbortSignal.any`. The community-reports stage already isolates per-community `generate`
   failures (`try/catch/continue`), so a timed-out call skips one community and the loop proceeds.
2. **Bounded community-reports** — the eval passes `tokenCap` (default 20000, `V8_REPORT_TOKEN_CAP`) to
   `communityReportsStage`, halting O(communities) generation fail-closed.

**Result — the bounded real run now COMPLETES (~191s, exit 0)** and emits a real per-stratum report
(evidence: `knowledge-base/dogfood/evidence/2026-07-13-v8-m0-scale-eval/report.md`): `global_sensemaking`
global_hit_rate=1 vs vector_hit_rate=0 (the global path reaches community reports vector can't), 19
communities built, factoid recall=0 (a V8_MAX_DOCS=3 bound artifact — the rigorous full-corpus recall is
M1's job). This hardening makes M1/M2's repeated real runs viable.

## DoD status

| M0 DoD | Status |
|---|---|
| Committed public corpus + provenance | ✅ 2Wiki slice (Apache-2.0) + Operation Dulce (MIT) + PROVENANCE.md |
| Committed global question set (≥15) + strata labels | ✅ 18 global cases (no-gold) + 159 factoid cases (gold ids) |
| Corpus ingests into a dedicated eval collection within a budget; counts recorded | ✅ pipeline proven (73 entities/111 communities real); counts surfaced in the report; ⏳ completed-artifact latency-bound |
| Repeatable measurement script emits per-stratum recall for global AND vector | ✅ harness + `eval:v8-scale` (per-stratum: recall factoid + community-hit global, per blueprint D1); routing proven deterministically |
| Wiring triad | ✅ caller + integration test + runtime-metric (see table) |
| Gold-free global metric (blueprint D1) | ✅ `communityReportHitRate` pure + tested |
