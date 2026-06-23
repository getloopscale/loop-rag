# Review — M2 eval-harness (`@usetheo/rag/eval` — recall@k / MRR / faithfulness)

**Date:** 2026-06-23
**Slice:** M2 evaluation harness
**Implementation:** commit `c5eb10c` → absorption `56e9226`
**Reviewers:** 5 specialist agents (architecture, tests, cross-validation, domain/IR-metrics, wiring)

## Verdict matrix (initial)

| Reviewer | Verdict | BLOCKER | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| architecture | READY_TO_MERGE | 0 | 0 | 0 | 2 | 4 |
| tests | READY_TO_MERGE | 0 | 0 | 0 | 3 | 1 |
| cross-validation | READY_TO_MERGE | 0 | 0 | 0 | 1 | 3 |
| domain (IR-metrics) | READY_TO_MERGE | 0 | 0 | 1 | 2 | 2 |
| wiring | READY_TO_MERGE | 0 | 0 | 0 | 0 | 3 |

0 BLOCKER, 0 HIGH across all five. Every reviewer independently reached READY_TO_MERGE.

Key independent confirmations:
- **wiring** executed (not just inspected) every wiring item: `./eval` subpath resolves at runtime, `pnpm --filter @usetheo/rag eval` exits 0, `tsx` is a direct devDep in the lockfile, the runner is typechecked + linted, and `tsconfig.build.json` provably EXCLUDES `eval/` from the published dist (only the `src/domain/eval/*` library ships). Confirmed the "no API/SDK route" scope is correct per the plan, not a gap.
- **domain** verified the IR-metric math against textbook definitions: `recallAtK` dividing by `new Set(gold).size` (distinct relevant) is correct, NOT a bug; slice-then-dedup ordering is right; `mrr` first-hit-wins 1-based; faithfulness `null` (not measured) vs `0` (measured zero) is a sound distinction.
- **cross-validation** mapped every plan task (T1.1/T2.1/T3.1) and every ROADMAP M2 DoD item to evidence; all met.
- **tests** confirmed EC-1..EC-4 all covered or consciously documented; no hidden non-determinism (every test injects a clock).

## The convergent actionable finding (domain MEDIUM + arch LOW)

Three reviewers independently flagged the same issue: per-case fail-soft excluded `errored` cases from the means (statistically correct — an infra failure is "no measurement", not "score 0") **but** the report exposed no honest signal of the resulting bias, so a config that errors on its hard cases and succeeds on one easy case could report `recall_at_k: 1.0`. The `catch {}` also swallowed all diagnostics (Unbreakable Rule 8 — fail with context).

## Resolution (absorbed 2026-06-23 — commit `56e9226`)

| Finding | Sev | Action |
|---|---|---|
| domain + arch — errored cases excluded from means with no honest signal; perfect-looking means over a tiny surviving subset | MEDIUM | **FIXED** — added `ConfigReport.evaluated` (the means' denominator = `cases - errored`); JSDoc documents that a high `errored` INVALIDATES the means; runner renders an `evaluated/cases` column. |
| arch — `catch {}` swallowed the error with zero diagnostics (Rule 8 fail-loud-with-context) | LOW | **FIXED** — `catch (err)` now captures `{caseId}: {message}` into `error_samples` (capped at 3 so a fully-broken config does not flood the report). New test `test_error_samples_capped_at_three`. |
| cross-val — cost-delta column named in the literal ROADMAP M2 DoD but absent from `ConfigReport` | LOW | **FIXED (documented)** — deterministic fixtures incur no LLM cost; cost-delta belongs to live-mode wiring (deferred). Now stated explicitly in the evaluator JSDoc + runner output footer, not silently dropped. |
| tests — `test_per_case_failsoft...` mistagged `(EC-1)` (EC-1 is the all-errored NaN guard) | LOW | **FIXED** — retagged `(D3 fail-soft)`; added `evaluated` + `error_samples` assertions. |
| tests — latency test only asserted r1===r2 (would pass even if per-case timing broke) | LOW | **FIXED** — now asserts the exact `latency_ms === 10` (one clock span per config) AND determinism. |

### Accepted / non-issues

| Finding | Disposition |
|---|---|
| arch INFO — `mean` exported from the `./eval` barrel (generic util vs IR metric) | **ACCEPTED** — pure, harmless; consumed by the runner's sibling tests. Narrowing later is trivial if YAGNI bites. |
| arch/cross-val INFO — `ScoredChunk` factory duplicated between runner + test | **ACCEPTED** — test/fixture scaffolding, not business knowledge (Rule 12). Rule-of-3 not yet reached. |
| domain LOW — `k: number` not explicitly floored | **ACCEPTED** — `slice` semantics already truncate correctly; cosmetic. |
| cross-val INFO — `eslint.config.ts` + `tsconfig.contract.json` touched but not in plan Baseline table | **ACCEPTED** — necessary plumbing to satisfy the plan's own lint+typecheck Acceptance Criteria on the new `eval/` dir; in-scope, not creep. |
| cross-val INFO — smoke test landed in `tests/unit/eval/` not `eval/` | **ACCEPTED** — the repo's unit-test mirror tree is the correct convention; the plan path was wrong, the implementation is right. |
| `tsx` devDep added | **ACCEPTED** — dev-only build-time runner mirroring the api dogfood runner; plan promised zero new *runtime* deps (honored — no new `dependencies` entry). |

## Post-absorption gate state (re-run 2026-06-23)

- `pnpm --filter @usetheo/rag test` → **433 core tests green** (was 432; +1 for the error-samples cap test)
- `pnpm -r typecheck` → core + api + sdk **Done**, 0 errors
- `pnpm --filter @usetheo/rag lint` → exit 0 (3 pre-existing `import/order` warnings in untouched `pipeline/*` + `vector-retriever.ts`; none in the M2 slice)
- `pnpm --filter @usetheo/rag-api test` → **598 passed / 3 todo / 0 fail** (canonical per-package runner)
- `pnpm --filter @usetheo/rag eval` → prints the 3-config comparison report; exit 0
- `run_validation.py eval-harness` → exit 0 (4 pass / 1 warn dogfood PASS_WITH_CAVEATS / 2 skip); `code_quality` **PASS**
- Zero new runtime deps; `./eval` library ships, `eval/` runner excluded from dist.

### Note on `pnpm -r test` cross-package flakiness

Running all three packages concurrently via `pnpm -r test` intermittently surfaces 2 env-contamination failures in `packages/api/src/worker-stage-executor.test.ts` (`OPENAI_API_KEY` empty-string branch + parsing stage). These **pass deterministically** on the canonical per-package runner (`pnpm --filter @usetheo/rag-api test` → 0 fail) and in isolation. This is pre-existing cross-package parallel env-bleed in the recursive runner, NOT introduced by this core-only slice and NOT a defect in the API code. CI and `run_validation.py` use the per-package runners, which are all green.

**Verdict:** READY_TO_MERGE — 0 BLOCKER, 0 HIGH; the 1 MEDIUM (errored-means honesty) + convergent LOWs all fixed; IR-metric math textbook-correct; honest rigged-fixture labeling (Unbreakable Rule 3) enforced in 5 places; DIP-clean (`retrieve`/`answer`/`grader`/`clock`/`matchOn` injected); reuses the M0 `Grader` keystone with zero new runtime deps; the `@usetheo/rag/eval` library + `pnpm eval` script are fully wired and reachable.
