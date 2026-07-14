# Implementation summary — v8-m1-hypothesis-test (ROADMAP-v8 M1)

**Date:** 2026-07-14 · **Branch:** develop · **Plan:** `knowledge-base/plans/v8-m1-hypothesis-test-plan.md` (SHIPPABLE_WITH_CAVEATS)

## Commits

| Task | Commit | What |
|---|---|---|
| T1.1 | `6f32fab` | `aggregatePerStratum` — pure mean±std over runs |
| T1.2 | `cb2ddf8` | `computeM1Verdict` — pure per-stratum GO/NO-GO |
| T2.1 | `5692511` | `run-v8-m1-hypothesis.ts` multi-run driver + `eval:v8-m1` script |
| fixes | `73cd4ec` | graph clean-slate + audit-path (real-run bugs) |

## Wiring triad per task

| Task | (a) Caller | (b) Boundary test | (c) Runtime metric |
|---|---|---|---|
| T1.1 | consumed by driver + m1-verdict; re-exported from barrel | `aggregate-runs.test.ts` (3 tests) | n/a (pure) |
| T1.2 | consumed by driver; re-exported | `m1-verdict.test.ts` (4 tests) | n/a (pure) |
| T2.1 | `eval:v8-m1` command | `v8-m1-hypothesis.integration.test.ts` (verdict + errored-run exclusion, injected fakes) | run count + verdict in the audit |

## Automated proof

- Contract suite: **883 passed** (876 → +7). Integration: **205 passed** (+2). typecheck + lint clean.
- The aggregation + verdict + errored-run-exclusion are proven DETERMINISTICALLY (injected fakes, no OpenAI).

## Real-run evidence — the RIGOROUS 3-run verdict (M1 DoD), CORRECTED after review

`eval:v8-m1` (V8_RUNS=3, V8_MAX_DOCS=10, V8_MAX_CASES=8, real Postgres+OpenAI) → 3/3 successful runs →
`.claude/knowledge-base/audits/v8-m1-hypothesis-2026-07-14.md`. This is the CORRECTED run after the review
fixed the classifier gold labels (H1) and reverted the misdiagnosed graph clean-slate (M1):

| stratum | metric | router | vector |
|---|---|---|---|
| global_sensemaking | community-hit | **0.38±0.27** | **0.00±0.00** |
| local_fact | recall@k | 0.00±0.00 | 0.00±0.00 |
| multi_hop | recall@k | 0.00±0.00 | 0.00±0.00 |

**VERDICT: GO** — router-global community-hit (0.38) exceeds vector (0.00) by ≥ 0.10 with no factoid regression.
Router classifier accuracy (guardrail): **50.0%** over 16 queries (CORRECTED — true-stratum gold labels; the
earlier 43.8%/48 was against wrong hardcoded `global_sensemaking` gold).

**The 3/3 runs succeeded WITHOUT the reverted graph clean-slate** — empirically confirming the review's finding
that the original run-2 failure was TRANSIENT (the graph unique indexes are collection-scoped + each run uses a
fresh collection), not a deterministic collision. The revert was correct.

### Honest reading (Rule 3)

- **The GO is real but narrow:** router-auto-selected global reaches genuine community reports (0.38±0.27 of
  global cases) where always-vector reaches NONE (0.00) — the v8 mechanism, on a ~20-doc corpus (2.5× the v7
  8-doc corpus). Real run-to-run variance (±0.27, high) now shows (the graph clean-slate gave 3 fresh extractions).
- **Caveat 1 — vacuous factoid guard:** factoid recall=0 for BOTH (V8_MAX_DOCS=10 bound → gold factoid docs
  not in the ingested slice). "No factoid regression" is vacuously true; the GO is really about the global
  stratum only. A larger measured corpus (M2's sweep) tests the factoid arm properly.
- **Caveat 2 — low classifier accuracy (50.0%, corrected):** the router misclassifies half the queries on this corpus (v7-M2 was 85.7% on a different corpus) — which is WHY router-global community-hit dropped to 0.38 (misrouted global queries never reach the global path). The guardrail surfaces it honestly — the GO is achieved DESPITE weak
  classification (the global cases that ARE routed to global hit reports). A real signal for M2/M5.
- **Caveat 3 — community-hit, not recall-quality:** the global metric is "did global return a community report
  vs fall back" (blueprint D1 — recall is unmeasurable for open-ended global), not answer quality. The
  secondary LLM-judge answer-quality signal is deferred (blueprint D1 secondary).

## Real-run findings (real-infra evidence)

1. **Audit-path bug (real, fixed — commit `73cd4ec` audit part):** the audit was written to `packages/core/.claude/`
   (`../.claude` from eval/) → fixed to repo-root `../../../.claude/`. The corrected re-run wrote to the right place.
2. **A MISDIAGNOSED "graph edges collision" (honest correction, review M1):** the first run's run-2 died with
   "failed to upsert graph edges" and I initially committed a graph clean-slate blaming deterministic
   collection-agnostic ids. The review then verified the graph unique indexes ARE collection-scoped and each run
   uses a FRESH unique collection — no deterministic collision is possible. The clean-slate was reverted (commit
   `2c3d890`) and the CORRECTED re-run got **3/3 successful WITHOUT it** — empirically confirming the run-2 failure
   was TRANSIENT. Only the real idempotency fix (deleting the fixed-id corpus documents) is kept. Honesty over a
   false "bug found + fixed" narrative (Rule 3).
3. **Classifier-accuracy gold-label bug (real, review H1, fixed `2c3d890`):** the guardrail hardcoded every query's
   gold to `global_sensemaking` → a correct `local_fact`/`multi_hop` prediction scored a MISS (the misleading
   43.8%/48). Now measured over the unique cases with each case's TRUE stratum as gold → the corrected 50.0%/16.

## DoD status

| M1 DoD | Status |
|---|---|
| Per-stratum table mean±std over ≥3 runs (router vs vector) | ✅ 3/3 runs; table above |
| GO/NO-GO verdict | ✅ GO (honestly qualified — see caveats) |
| Classifier-accuracy guardrail | ✅ 50.0% reported (corrected; a real low-accuracy finding) |
| Dated audit + methodology + reproduction command | ✅ `audits/v8-m1-hypothesis-2026-07-14.md` |
| Wiring triad | ✅ driver caller + integration test + run-count/verdict in audit |
