---
name: dogfood-run
description: Execute REAL end-to-end scenarios against @usetheo/rag-api via real HTTP + real Postgres + real OpenAI. Invoked by /implement post-IMPLEMENTATION_COMPLETE as WARN-but-continue gate (NEVER blocks downstream — that's /code-quality's job). Writes evidence files compatible with the /dogfood judge. Scenarios live in packages/api/dogfood/scenarios/sN-{slug}/ — evolutive (one folder per slice). Usage `pnpm --filter @usetheo/rag-api dogfood-run` (set `DOGFOOD_WRITE_EVIDENCE=0` env to suppress evidence file write — per EC-5, NOT a CLI flag).
user-invocable: true
allowed-tools: Read Glob Grep Bash Write Edit
argument-hint: "[plan-slug]  (env: DOGFOOD_WRITE_EVIDENCE=0 suppresses evidence file)"
---

# Skill: dogfood-run

REST E2E executor for `@usetheo/rag-api` that wraps the slice-level smoke pattern from `packages/api/scripts/smoke.sh` and EVOLVES it into a multi-scenario regression suite that grows one folder per shipped slice.

**This skill is the PRODUCER of evidence files; `/dogfood` is the JUDGE that consumes them.** The two cycles are complementary, not overlapping.

## Cycle contract

This skill implements `cycle-dogfood-run`. The cycle rule is the **source of truth** for:

- Chain order (preflight → boot → discover → execute → regression → evidence → verdict)
- Verdict tokens (`DOGFOOD_PASS` / `DOGFOOD_PASS_WITH_CAVEATS` / `DOGFOOD_REGRESSION` / `DOGFOOD_BLOCKED`)
- Hard caps (pre-condition gates that map to `DOGFOOD_BLOCKED`, not severity findings)
- WARN-only invariant (downstream consumer NEVER maps any verdict to status `FAIL`)
- Anti-patterns (mocks/stubs in production paths, cross-scenario regression comparison, hardcoded ports, evidence theatre)

**Read `.claude/rules/cycle-dogfood-run.md` and `.claude/rules/dogfood-run-golden-rule.md` before invoking this skill.** This SKILL.md retains phase-specific detail (invocation contract + workflow only).

## When to Trigger

- After `/implement` halt-loop emits `IMPLEMENTATION_COMPLETE`, as one of the checks inside `.claude/skills/implement/scripts/run_validation.py` (programmatic invocation via `df_invoke.invoke()`).
- Standalone manual invocation by an operator before merge or release.
- Periodic (e.g., daily via `/loop 24h pnpm --filter @usetheo/rag-api dogfood-run`).
- Locally during development to validate a new scenario against existing baselines.

Do NOT invoke when:
- `OPENAI_API_KEY` is not set in env AND no `.env` is present → emits `DOGFOOD_BLOCKED` reason `dogfood_run_openai_key_missing` and exits 0 (WARN-only — never fails).
- Postgres is unreachable at `THEORAG_PG_URI` → emits `DOGFOOD_BLOCKED` reason `dogfood_run_postgres_unreachable`.
- The tree has uncommitted changes that mutate `packages/api/dogfood/` (run against a stable tree).

## Workflow

### Step 1 — Preflight (pre-condition gates per dogfood-run-golden-rule § 3)

```bash
# (1) golden rule exists
test -f .claude/rules/dogfood-run-golden-rule.md
# (2) OPENAI_API_KEY exported (Node --env-file=.env loads it)
[ -n "$OPENAI_API_KEY" ]
# (3) Postgres reachable
psql "$THEORAG_PG_URI" -c "SELECT 1" >/dev/null
# (4) at least one scenario discoverable
ls packages/api/dogfood/scenarios/s*/scenario.ts | head -1
# (5) server entrypoint present
test -f packages/api/src/server.ts
```

If any check fails → emit `DOGFOOD_BLOCKED` verdict JSON between markers; exit 0.

### Step 2 — Boot the real HTTP server (port 0, kernel-assigned)

The runner invokes `serve()` from `@hono/node-server` (already a runtime dep of `packages/api`) on `PORT=0`. The kernel assigns a free port; the runner captures it from the `serve()` callback at `packages/api/src/server.ts:13-15` (`({ port: actualPort }) => ...`).

Per plan ADR D3, port 0 prevents collisions with smoke.sh defaults (8787) and parallel runs.

### Step 3 — Discover scenarios via globby

```ts
import { globby } from 'globby';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
const runnerDir = dirname(fileURLToPath(import.meta.url));
const scenarios = (await globby('dogfood/scenarios/s*/scenario.ts', { cwd: runnerDir })).sort();
```

Plan EC-2 absorbed: `cwd` MUST be relative to `runner.ts` (via `import.meta.url`), NOT workspace-root-relative — because `pnpm --filter @usetheo/rag-api dogfood-run` sets cwd to `packages/api/`.

### Step 4 — Execute scenarios in lexicographic order

```ts
for (const scenarioPath of scenarios) {
  const mod = await import(`${runnerDir}/${scenarioPath}`);
  const result = await mod.default({ baseUrl, fetch });  // signature locked by plan T3.2
  results.push(result);
}
```

Each scenario imports its default async function, invokes it with `{ baseUrl, fetch }`, collects the `ScenarioResult`. Plan T3.2 locks the signature.

### Step 5 — Regression detection (per dogfood-run-golden-rule § 5 + plan EC-3)

Comparator MUST filter by `slice_invoked_from` from prior evidence frontmatter. Selection: most recent evidence directory under `knowledge-base/dogfood/evidence/` whose `run.json` carries matching `slice_invoked_from`. Sort by directory name descending (dir name format `YYYY-MM-DD-HHMMSS-{slice}` makes lex = chronological).

First run for a given slice has no baseline → returns `{baseline: null, regressions: []}`.

Cross-scenario comparison is FORBIDDEN.

### Step 6 — Write evidence file

Two files per run, under `.claude/knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/`:
- `run.json` — structured per-scenario results + verdict
- `run.md` — human-readable companion with YAML frontmatter satisfying `dogfood-golden-rule § 5` (5 required fields) + `dogfood-run-golden-rule § 5` extensions (`dogfood_run_version`, `slice_invoked_from`, `duration_ms`, `openai_tokens_in/out`, `openai_cost_usd`, `scenarios[]`, `regression_vs_last_run`)

Plan EC-5 absorbed: writing controlled via `DOGFOOD_WRITE_EVIDENCE` env var (default `"1"`; set to `"0"` to suppress for CI dry-runs). NOT a CLI flag — env var keeps SKILL.md, runner, pnpm script, and `df_invoke.py` consistent.

### Step 7 — Emit verdict JSON between markers + ALWAYS exit 0

```
=== DOGFOOD-RUN VERDICT ===
{"verdict": "DOGFOOD_PASS", "score_cap": 100, "hard_caps_triggered": [], "scenarios_run": 1, "regression_count": 0}
=== END VERDICT ===
```

Consumed by `.claude/skills/dogfood-run/scripts/df_invoke.py`, which in turn is called by `.claude/skills/implement/scripts/run_validation.py:check_dogfood_run()` (added in plan T4.1).

**WARN-only invariant (LOCKED in `dogfood-run-golden-rule.md § 4`):** exit code is ALWAYS 0. The shell exit code is reserved for "the runner itself crashed". Verdict is in stdout JSON.

## Invocation paths

### Programmatic (the main path)

```python
# Inside .claude/skills/implement/scripts/run_validation.py
def check_dogfood_run(project_root, plan_slug, *, skip=False):
    df_invoke_dir = Path(__file__).resolve().parent.parent.parent / "dogfood-run" / "scripts"
    sys.path.insert(0, str(df_invoke_dir))
    import df_invoke
    summary = df_invoke.invoke(plan_slug, project_root)
    verdict = summary.get("verdict", "UNKNOWN")
    # LOCKED per dogfood-run-golden-rule.md § 4 — WARN-only
    status = "PASS" if verdict == "DOGFOOD_PASS" else "WARN"
    return {...}
```

### Manual / CLI

```bash
pnpm --filter @usetheo/rag-api dogfood-run
# Suppress evidence write (dry-run for CI smoke):
DOGFOOD_WRITE_EVIDENCE=0 pnpm --filter @usetheo/rag-api dogfood-run
```

## Hard caps (mirror `dogfood-run-golden-rule.md § 3`)

These are pre-condition gates, NOT severity findings. All map to `DOGFOOD_BLOCKED` → status `WARN` (per § 4).

| # | Check | Flag |
|---|---|---|
| 1 | `dogfood-run-golden-rule.md` exists | `dogfood_run_golden_rule_missing` |
| 2 | `OPENAI_API_KEY` exported | `dogfood_run_openai_key_missing` |
| 3 | Postgres reachable | `dogfood_run_postgres_unreachable` |
| 4 | ≥ 1 scenario discovered | `dogfood_run_no_scenarios` |
| 5 | Server boot within 30s | `dogfood_run_server_boot_timeout` |

## Anti-patterns specific to dogfood-run

1. **Mocks or stubs in scenario code** — defeats the entire purpose. Stubs are reserved for `runner.test.ts` (which tests orchestration, not scenarios).
2. **Hardcoded port** — collision-prone; use port 0 + capture from `serve()` callback (plan ADR D3).
3. **Cross-scenario regression comparison** — same-slice only (plan EC-3 + golden rule § 5).
4. **Mapping any verdict to `FAIL`** in `check_dogfood_run()` — violates WARN-only invariant (golden rule § 4).
5. **Editing past evidence files** — they are immutable audit trail; new runs write new files.
6. **Forgetting `process.exit(0)`** — the runner ALWAYS exits 0 (golden rule § 4 mandate).

## Related

- Cycle SoT: `.claude/rules/cycle-dogfood-run.md`
- Golden rule (LOCKED): `.claude/rules/dogfood-run-golden-rule.md`
- Subprocess wrapper: `.claude/skills/dogfood-run/scripts/df_invoke.py` (plan T2.2)
- Runner entrypoint: `packages/api/dogfood/runner.ts` (plan T3.1)
- Scenario s001 (first evolutive entry): `packages/api/dogfood/scenarios/s001-collection-crud/scenario.ts` (plan T3.2)
- pnpm script: `packages/api/package.json` `scripts.dogfood-run` (plan T3.3)
- Validation gate integration: `.claude/skills/implement/scripts/run_validation.py:check_dogfood_run()` (plan T4.1)
- JUDGE (consumer of evidence): `.claude/skills/dogfood/SKILL.md`
- Frontmatter contract (source): `.claude/rules/dogfood-golden-rule.md § 5`
- Sibling pattern (HARD-gate sibling): `.claude/skills/code-quality/SKILL.md`
