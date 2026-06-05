# Cycle: DOGFOOD-RUN

Source of Truth for the post-`IMPLEMENTATION_COMPLETE` REST E2E executor. Wired BEFORE `/code-quality` inside `.claude/skills/implement/scripts/run_validation.py` as a **WARN-but-continue** sibling gate. Distinct from `cycle-dogfood` (which JUDGES evidence files; this cycle PRODUCES them).

## Purpose

Execute REAL end-to-end scenarios against `@usetheo/rag-api` after every `/implement` halt-loop completion, providing evolutive regression coverage that grows one folder per shipped slice. Specifically:

1. **Real HTTP + real Postgres + real OpenAI** — no mocks, no stubs in production paths. The user-as-real-user is the only signal that matters for "production-ready".
2. **Evolutive scenario catalog** — each new slice adds `packages/api/dogfood/scenarios/sN-{slug}/`. The runner glob-discovers them in lexicographic order; no manifest required (per blueprint ADR D7).
3. **Evidence file producer** — writes YAML-frontmatter evidence files at `knowledge-base/dogfood/evidence/{date-slice}/run.json` + `.md`. The existing `/dogfood` (judge) consumes these.
4. **WARN-but-continue policy** — verdicts other than `DOGFOOD_PASS` map to status `WARN` in the validation aggregator; NEVER to `FAIL`. The HARD gate is `/code-quality`. This cycle is observability, not enforcement.

## Pre-conditions

- After `/implement` emits `IMPLEMENTATION_COMPLETE`, before `/code-quality` in the same `run_validation.py` pass.
- Standalone manual run before merge / release.
- Periodic schedule (suggested daily via `/loop 24h pnpm --filter @usetheo/rag-api dogfood-run`).

Required environment:
- `OPENAI_API_KEY` exported (locally via `node --env-file=.env`; in CI via GitHub Actions secret).
- `THEORAG_PG_URI` exported AND `docker compose up -d pgvector` healthy (verified via `pg_isready`).
- `pnpm install` ran for `packages/api` (globby devDep present per plan T1.1).

Do NOT trigger when:
- The branch has uncommitted changes that mutate `packages/api/dogfood/` — run against a stable tree to ensure the verdict reflects the codebase that will be reviewed.
- Pre-code phase (`packages/api/src/server.ts` absent) — the runner aborts gracefully with `DOGFOOD_BLOCKED` reason `"server entrypoint missing"`.

## Chain

```
/dogfood-run [plan-slug]
     ↓ validate preconditions (OPENAI_API_KEY, Postgres reachable, manifests present)
     ↓ boot server via @hono/node-server on PORT=0 (kernel-assigned)
     ↓ capture actual port from serve() callback
     ↓ glob-discover packages/api/dogfood/scenarios/s*/scenario.ts (lexicographic)
     ↓ import + invoke each scenario with { baseUrl, fetch }
     ↓ detect regressions vs last evidence with matching slice_invoked_from
     ↓ write evidence file (frontmatter per dogfood-golden-rule § 5 + dogfood-run extensions)
     ↓ emit verdict JSON between markers === DOGFOOD-RUN VERDICT === ... === END VERDICT ===
     ↓ ALWAYS exit 0 (WARN-but-continue policy — never signals failure to shell)
```

## Phase contracts

| Phase | Input | Output | Hard gate |
|---|---|---|---|
| preflight | env + repo tree | OK / BLOCKED | `OPENAI_API_KEY` set AND Postgres reachable AND `packages/api/dogfood/runner.ts` exists |
| boot | port=0 | actualPort captured | `serve()` callback fired within startup budget (default 30s) |
| discover | `packages/api/dogfood/scenarios/s*/scenario.ts` glob | sorted scenario list | ≥ 1 scenario discovered (else `DOGFOOD_BLOCKED` reason `"no scenarios"`) |
| execute | per-scenario `default({ baseUrl, fetch })` | per-scenario result with `outcome` ∈ pass/partial/fail | scenario module imports cleanly (else marked `fail` with import error) |
| regression | current results + last evidence file (same `slice_invoked_from`) | regression list | comparison is same-slice-only; cross-slice comparison is FORBIDDEN |
| evidence | aggregated results | YAML+JSON files at `knowledge-base/dogfood/evidence/{date-slice}/` | 5 required frontmatter fields present (per dogfood-golden-rule § 5) |
| verdict | results + regressions | JSON between markers | one of 4 tokens; per WARN-only invariant, downstream consumer NEVER maps to FAIL |

## Verdicts

| Verdict | Score cap | Meaning | Downstream action |
|---|---|---|---|
| `DOGFOOD_PASS` | 100 | All scenarios `outcome: pass`, zero regressions vs same-slice baseline | `check_dogfood_run()` returns status `PASS`; aggregator unaffected |
| `DOGFOOD_PASS_WITH_CAVEATS` | 89 | All scenarios pass but latency above per-scenario threshold OR cost above ceiling | `check_dogfood_run()` returns status `WARN`; logged in report; no block |
| `DOGFOOD_REGRESSION` | 49 | At least one scenario passing in baseline is now `fail` for the same slice | `check_dogfood_run()` returns status `WARN`; surfaced prominently in report; `/review` MAY promote to HIGH severity at its discretion; never blocks the validation gate |
| `DOGFOOD_BLOCKED` | 0 | Precondition absent (no `OPENAI_API_KEY`, Postgres unreachable, OpenAI 429 sustained beyond retry budget, no scenarios discovered) | `check_dogfood_run()` returns status `WARN` (NOT FAIL — pre-condition issues are operator-fixable, not code defects); reason captured in JSON |

The WARN-only invariant is LOCKED in `.claude/rules/dogfood-run-golden-rule.md § 4`. Changing it requires an ADR.

## Hard gates (cycle-level, NOT pillar-level)

- **Evidence file MUST be written** when scenarios execute — even on partial failure. Absence of evidence file = `DOGFOOD_BLOCKED` (the evidence is the audit trail; no audit = no run, by definition).
- **Frontmatter MUST satisfy `dogfood-golden-rule § 5`** — 5 required fields (`scenario`, `date`, `operator`, `outcome`, `summary`). Missing any → file ignored by the judge.
- **Same-slice regression comparison only** — comparing s002 against s001 baseline produces nonsense. The runner reads `slice_invoked_from` frontmatter from prior evidence and matches by that field.

## Stop conditions

- Server boot fails after 30s startup polling → `DOGFOOD_BLOCKED` reason `"server boot timeout"`; runner exits 0.
- OpenAI 429 sustained for 3 consecutive retries → `DOGFOOD_BLOCKED` reason `"openai rate limit"`; runner exits 0.
- A scenario module raises during import → that scenario marked `outcome: fail` with import error; runner continues to next scenario.
- All scenarios complete → verdict computed and emitted; runner exits 0.

## Anti-patterns

- **Mapping `DOGFOOD_REGRESSION` to `FAIL`** in `check_dogfood_run()` — violates WARN-only invariant (D6 of the slice plan; locked in `.claude/rules/dogfood-run-golden-rule.md § 4`).
- **Using mocks or stubs** for OpenAI/Postgres in production scenario code — defeats the purpose. Stubs belong in `runner.test.ts` (which tests the runner orchestration, not the scenarios).
- **Committing the `.env` file** — gitignored at `.gitignore:18`; never override.
- **Cross-scenario regression comparison** — comparing s002 results against s001 baseline is meaningless; the comparator MUST filter by `slice_invoked_from`.
- **Forgetting `process.exit(0)`** — runner must ALWAYS exit 0; the shell exit code is reserved for "the runner itself crashed", not "scenarios regressed".
- **Hardcoded port 8787** — collision-prone; use `PORT=0` and capture the kernel-assigned port from the `serve()` callback.
- **Editing past evidence files** — they are audit trail; never mutate. New runs write new files.

## Output

- `knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/run.json` — structured verdict + per-scenario results
- `knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/run.md` — human-readable companion with frontmatter compatible with the `/dogfood` judge
- stdout — verdict JSON between markers `=== DOGFOOD-RUN VERDICT ===` and `=== END VERDICT ===` (consumed by `df_invoke.py` inside `run_validation.py`)
- exit code — ALWAYS 0 (WARN-only)

## Cross-references

- Schema for cycle rules: `.claude/rules/cycle-rule-schema.md` (`cycle-dogfood-run` row added by plan T0.3)
- Skill: `.claude/skills/dogfood-run/SKILL.md` (created by plan T2.1)
- Golden rule (LOCKED): `.claude/rules/dogfood-run-golden-rule.md` (created by plan T0.2)
- Helper for `run_validation.py` consumption: `.claude/skills/dogfood-run/scripts/df_invoke.py` (created by plan T2.2)
- Wired into: `.claude/skills/implement/scripts/run_validation.py:234-296` (check_code_quality pattern; check_dogfood_run inserted BEFORE per plan T4.1)
- Producer/consumer relationship: `.claude/skills/dogfood/SKILL.md` is the JUDGE that reads `knowledge-base/dogfood/evidence/` (frontmatter contract in `.claude/rules/dogfood-golden-rule.md § 5`)
- Runner entrypoint: `packages/api/dogfood/runner.ts` (created by plan T3.1)
- Scenario convention: `packages/api/dogfood/scenarios/s*/scenario.ts` with companion `expected.md` (created by plan T3.2 for s001)
- Upstream cycle: `.claude/rules/cycle-implement.md` (produces `IMPLEMENTATION_COMPLETE` that triggers this gate)
- Downstream cycle: `.claude/rules/cycle-code-quality.md` (the HARD gate that follows this WARN-only sibling)
- Architecture: `.claude/rules/architecture.md` (DIP at runner top — server, fetch, evidence writer all injected, not hard-coded)
- Testing pyramid placement: `.claude/rules/testing.md § 2` (this cycle owns the E2E lane that was previously empty)
