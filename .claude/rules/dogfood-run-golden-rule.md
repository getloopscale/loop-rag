# Dogfood-Run Golden Rule

Locked contract that `/dogfood-run` (executor) honors and that `df_invoke.py` (consumer wrapper) enforces. Mirrors the structure of `dogfood-golden-rule.md` (which locks the JUDGE side) but locks the EXECUTOR side — specifically the **WARN-only invariant** that distinguishes this cycle from `cycle-code-quality`.

Without this file, `/dogfood-run` emits `DOGFOOD_BLOCKED` with reason `"dogfood_run_golden_rule_missing"`.

## § 1 — Verdict tokens (LOCKED — do not change without ADR)

The verdict tokens that `/dogfood-run` may emit are exhaustively:

| Token | Score cap | Meaning |
|---|---|---|
| `DOGFOOD_PASS` | 100 | All scenarios `outcome: pass`, zero regressions vs same-slice baseline. |
| `DOGFOOD_PASS_WITH_CAVEATS` | 89 | All scenarios pass but at least one soft signal fired (latency > p95 threshold OR per-run cost > ceiling). |
| `DOGFOOD_REGRESSION` | 49 | At least one scenario passing in the same-slice baseline is now `fail`. |
| `DOGFOOD_BLOCKED` | 0 | Precondition absent (env var missing, Postgres unreachable, OpenAI 429 sustained, zero scenarios discovered, this golden rule missing). |

Introducing a new verdict token requires an ADR + an updated row in `.claude/rules/cycle-rule-schema.md § Canonical verdict vocabularies`.

## § 2 — Severity rubric (LOCKED)

In order; first hit wins (smallest cap is the verdict). Note: NO cap reaches `FAIL_HARD` — see § 4 WARN-only invariant.

| Finding | Verdict cap | Stable identifier |
|---|---|---|
| At least one scenario regressed vs same-slice baseline | `DOGFOOD_REGRESSION` (49) | `dogfood_run_scenario_regression` |
| Evidence file missing required frontmatter field | `DOGFOOD_BLOCKED` (0) | `dogfood_run_evidence_frontmatter_invalid` |
| `OPENAI_API_KEY` absent at runtime | `DOGFOOD_BLOCKED` (0) | `dogfood_run_openai_key_missing` |
| Postgres unreachable at `LOOPKNOWLEDGE_PG_URI` | `DOGFOOD_BLOCKED` (0) | `dogfood_run_postgres_unreachable` |
| Zero scenarios discovered under `packages/api/dogfood/scenarios/s*/` | `DOGFOOD_BLOCKED` (0) | `dogfood_run_no_scenarios` |
| This golden rule missing | `DOGFOOD_BLOCKED` (0) | `dogfood_run_golden_rule_missing` |
| Latency above per-scenario p95 threshold | `DOGFOOD_PASS_WITH_CAVEATS` (89) | `dogfood_run_latency_high` |
| Per-run cost above `DOGFOOD_USD_CAP` env (default unset = no cap) | `DOGFOOD_PASS_WITH_CAVEATS` (89) | `dogfood_run_cost_high` |

## § 3 — Hard caps (LOCKED — pre-conditions, not failures)

In order; first failure short-circuits to `DOGFOOD_BLOCKED`. These are **pre-condition gates**, not severity findings. A blocked dogfood-run is operator-fixable infrastructure, not a code defect — that is why even hard caps map to WARN in the consumer (§ 4).

| # | Check | Flag |
|---|---|---|
| 1 | This file (`.claude/rules/dogfood-run-golden-rule.md`) exists and parses | `dogfood_run_golden_rule_missing` |
| 2 | `OPENAI_API_KEY` exported in process env (loaded via `node --env-file=.env` or shell export) | `dogfood_run_openai_key_missing` |
| 3 | `LOOPKNOWLEDGE_PG_URI` resolves to a Postgres accepting connections (`pg_isready` equivalent) | `dogfood_run_postgres_unreachable` |
| 4 | At least one scenario discovered by glob `packages/api/dogfood/scenarios/s*/scenario.ts` | `dogfood_run_no_scenarios` |
| 5 | Server boot via `@hono/node-server` `serve()` callback fires within 30s startup budget | `dogfood_run_server_boot_timeout` |

## § 4 — WARN-only invariant (LOCKED — the defining contract)

**MUST:** `check_dogfood_run()` in `.claude/skills/implement/scripts/run_validation.py` maps EVERY non-PASS verdict to status `WARN`, NEVER to status `FAIL`. Concretely:

```python
# In check_dogfood_run() — LOCKED per dogfood-run-golden-rule.md § 4
status = "PASS" if verdict == "DOGFOOD_PASS" else "WARN"
# NEVER:
#   if verdict == "DOGFOOD_REGRESSION": status = "FAIL"   ← FORBIDDEN
#   if verdict == "DOGFOOD_BLOCKED": status = "FAIL"      ← FORBIDDEN
```

**Rationale (LOCKED):**

1. **The HARD gate is `/code-quality`.** Doubling-up gates risks false positives blocking shipping on LLM flakiness, transient OpenAI 429s, or operator infrastructure hiccups.
2. **Regression detection has inherent noise.** Same-slice baselines depend on the LLM giving comparable answers across runs; real LLMs don't. The signal is valuable but not crisp enough for HARD gating.
3. **`DOGFOOD_BLOCKED` is operator-fixable** (start docker-compose, export the API key, raise the OpenAI rate-limit ceiling). It is NEVER a code defect. Mapping it to FAIL would block legitimate `/implement` cycles on environmental issues that are out of the cycle's scope.
4. **Visibility ≠ enforcement.** Regressions remain visible in: (a) the validation report's WARN line, (b) the persisted evidence file, (c) `/review`'s discretionary HIGH-severity promotion. That is the right level of friction.

**MUST NOT:** Any new code path in `check_dogfood_run()` that maps a dogfood-run verdict to status `FAIL` requires an ADR PLUS sign-off from the project owner (Unbreakable Rule 4 + § 6 of this golden rule).

## § 5 — Evidence file contract (LOCKED — extends `dogfood-golden-rule § 5`)

Every evidence file written under `.claude/knowledge-base/dogfood/evidence/{YYYY-MM-DD-HHMMSS}-{slice}/` MUST satisfy ALL of:

1. **Required frontmatter fields** (verbatim from `.claude/rules/dogfood-golden-rule.md § 5`, lines 55-65):
   - `scenario:` — matches the anchor slug or a declared sibling
   - `date:` — `YYYY-MM-DD` local date of the dogfood run
   - `operator:` — `dogfood-run` for automated runs (single-operator soft-cap per dogfood-golden-rule § 4 acknowledged + expected)
   - `outcome:` — `pass | partial | fail`
   - `summary:` — one-line human-readable

2. **dogfood-run extensions** (append below required fields; the JUDGE parser ignores unknown keys):
   - `dogfood_run_version:` — semver of `/dogfood-run` that produced the file
   - `slice_invoked_from:` — the plan slug being validated (used for same-slice regression matching)
   - `duration_ms:` — total wall-clock for all scenarios
   - `openai_tokens_in:` / `openai_tokens_out:` / `openai_cost_usd:` — ledger fields (zero for scenarios that don't call OpenAI, e.g., s001-collection-crud)
   - `scenarios:` — array of `{id, sub_cases, passed, failed, duration_ms}`
   - `regression_vs_last_run:` — `{baseline_evidence, new_failures, recovered}` or `{baseline: null}` for first-of-slice runs

3. **Companion run.md file** at the same directory contains the human-readable summary; never parsed automatically.

Missing any of the 5 required fields → evidence file ignored by the JUDGE (per `dogfood-golden-rule § 5`), and `/dogfood-run` itself emits `DOGFOOD_BLOCKED` reason `dogfood_run_evidence_frontmatter_invalid`.

## § 6 — When this rule may change

This file is LOCKED. Changes require ALL of:

1. An ADR proposing the change (in `.claude/knowledge-base/adrs/`).
2. CHANGELOG entry under `[Unreleased] § Changed`.
3. Re-running the slice's dogfood-run scenarios + verifying the modified policy does not silently break the JUDGE.
4. Sign-off from the project owner on PR review (mirrors `dogfood-golden-rule § 6`).

Specifically:
- Changing the WARN-only invariant in § 4 = downgrading the gate distinction (requires risk-assessment ADR).
- Adding a new verdict token = expanding the contract (requires ADR + `cycle-rule-schema.md` matrix update).
- Changing the evidence file required-fields list = breaking the JUDGE contract (requires coordinated change to `dogfood-golden-rule § 5` too).

## § 7 — Failure modes the rule guards against

- **Gate inflation.** Two HARD gates (CQ + dogfood-run) blocking validation on transient infrastructure = no slice ever ships.
- **Silent regression.** WARN-only ≠ silent. Regressions MUST surface in the validation report + evidence file + be available for `/review` promotion.
- **Operator infrastructure misclassified as code defect.** `OPENAI_API_KEY` missing is a developer environment issue, not a reason to fail `/implement`.
- **Stale evidence.** Comparing s002 against s001 baseline is meaningless; the regression comparator MUST filter by `slice_invoked_from`.
- **Evidence theatre.** Writing evidence files without scenarios actually running ≠ dogfood. Evidence MUST reflect a real `serve()`+`fetch()` cycle.
- **Dependency creep.** Adding new runtime deps (dotenv, axios, supertest) to bypass Node-native primitives violates Unbreakable Rule 9 — challenge any addition in the next slice.

## Cross-references

- Cycle SoT: `.claude/rules/cycle-dogfood-run.md`
- Skill: `.claude/skills/dogfood-run/SKILL.md` (created by plan T2.1)
- Schema row + addendum: `.claude/rules/cycle-rule-schema.md § Canonical verdict vocabularies` (added by plan T0.3)
- Producer/consumer with judge: `.claude/skills/dogfood/SKILL.md` reads the evidence files this golden rule locks the format of
- Sibling golden rule (judge side): `.claude/rules/dogfood-golden-rule.md` (the § 5 source for required frontmatter fields)
- Sibling golden rule (HARD-gate sibling): `.claude/rules/code-quality-golden-rule.md` (contrast: that one DOES map findings to FAIL)
- Unbreakable Rule 3 (Honestidade Extrema): `/home/paulo/.claude/CLAUDE.md § 3` — drives the never-fabricate-evidence stance
- Unbreakable Rule 4: `/home/paulo/.claude/CLAUDE.md § 4` — drives the locked-only-via-PR-review change protocol
