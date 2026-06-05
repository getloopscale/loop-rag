---
status: Accepted (retro-documented 2026-06-05)
date: 2026-06-05 (decision shipped earlier; document materialized this date)
deciders: project-owner
consulted: /implement skill maintainers, /code-quality skill maintainers
informed: cycle-plan ecosystem consumers
---

# ADR 0002 — `cq-gate-in-validate`: invoke `/code-quality` as a HARD gate INSIDE `run_validation.py`, not only as the entry to `/review`

## Context

`/implement` halt-loop emits `IMPLEMENTATION_COMPLETE` when all plan tasks reach `committed` status with their wiring triad pillars satisfied. Historically, the validation gate at Step 5 of `/implement` ran `npm test`, `npm run typecheck`, `npm run lint`, and `npm run coverage` — but did NOT invoke `/code-quality`. The `/code-quality` audit (which detects dead exported symbols, symbol fabrication, and wiring-triad gaps) only ran later, as the first phase of `cycle-review`.

This produced a class of failure where `IMPLEMENTATION_COMPLETE` was honored despite the slice containing dead public exports or fabricated symbol references — failures that `/code-quality` would have caught immediately if it had been part of the validation gate. The slice would proceed to `/review`, fail there, and loop back to `/implement` after wasting one `/review` cycle.

The fix shipped: invoke `/code-quality` directly from `run_validation.py:check_code_quality()` (lines 234-296) as one of the validation checks, gating `IMPLEMENTATION_COMPLETE` on its verdict.

## Decision Drivers

1. **`IMPLEMENTATION_COMPLETE` must mean what it says.** A "complete" slice that ships dead exports or fabricated symbols is not complete — it merely lacks the static-analysis pass that would prove it.
2. **The validation script already exists as the canonical post-halt-loop gate.** Adding a check function there is cheap; spinning up a separate gate would duplicate plumbing.
3. **`/code-quality` already has a subprocess-isolation primitive (`cq_invoke.py`).** Reusing it avoids reimplementing skill invocation from a Python script.
4. **WARN vs FAIL must be respected per cycle-code-quality's own verdicts.** `PASS_WITH_CAVEATS` and `FAIL_SOFT` are advisory, NOT blocking; `FAIL_HARD` and `INVALID` are blocking.
5. **Escape hatch needed for pre-code / CI-without-skill phases.** A new `--no-code-quality` flag (NOT a bypass of the gate semantics — just a "skip when not applicable" signal).

## Decision Outcome

**Chosen:** invoke `/code-quality` from `check_code_quality()` inside `run_validation.py`, mapping verdicts:

| `/code-quality` verdict | `check_code_quality()` status |
|---|---|
| `PASS` | `PASS` |
| `PASS_WITH_CAVEATS` | `WARN` (not blocking) |
| `FAIL_SOFT` | `WARN` (not blocking) |
| `FAIL_HARD` | `FAIL` (blocks `IMPLEMENTATION_COMPLETE`) |
| `INVALID` | `FAIL` (blocks `IMPLEMENTATION_COMPLETE`) |
| Skill missing / parse error | `SKIP` (graceful — never blocks when CQ is not installed) |

The validation aggregator at `run_validation.py:322-324` treats any check with `status == "FAIL"` as overall FAIL, returning exit code 1 from `main()`. This makes `/code-quality` a HARD gate of `IMPLEMENTATION_COMPLETE` whenever the skill is available.

CLI flag added (`run_validation.py:304-308`): `--no-code-quality` skips the check entirely (returns status `SKIP`). This is for pre-code phase (no source code yet) or environments where the skill is not installed; it is NOT a bypass for failing audits.

Implementation lives in:
- `.claude/skills/implement/scripts/run_validation.py:234-296` — `check_code_quality()` function
- `.claude/skills/code-quality/scripts/cq_invoke.py:28-31` — sibling-skill subprocess wrapper
- `.claude/skills/implement/tests/test_cq_gate.py:1` — integration test (docstring: `"""T2.2 — /code-quality gate inside run_validation.py (ADR 0002)."""`)

Cross-references the gate from:
- `.claude/rules/cycle-code-quality.md:20` — documents the dual invocation (this ADR + `/review` entry)
- `.claude/rules/cycle-implement.md:50` — Hard gates post-halt-loop section

### Positive consequences

- `IMPLEMENTATION_COMPLETE` is now a reliable signal: passing implies no dead public exports + no symbol fabrication detected by the project's enabled language detectors.
- `/review` no longer wastes a cycle catching what static analysis should have caught at validation time.
- Audit trail: the validation report at `knowledge-base/reviews/{slug}-implement-validate-{date}.md` carries the CQ verdict alongside test/typecheck/lint results — single document, complete picture.

### Negative consequences

- `/implement` validation step now runs the full code-quality pass, adding latency (typically seconds; depends on enabled language detectors per `rules/code-quality-languages.txt`).
- The check requires `/code-quality` to be installed in the project; absence handled gracefully via `SKIP`, but operators must know to add the skill in projects that don't ship it.
- Pre-code phase (project bootstrapping with no source yet) requires `--no-code-quality` flag to avoid the SKIP cluttering the report.

## Pros and Cons of the Options

### Option A (chosen) — Invoke `/code-quality` inside `run_validation.py`

- **Pro:** Reuses existing validation gate plumbing (no new entrypoint).
- **Pro:** Single audit document covers all gates.
- **Pro:** Skill invocation via `cq_invoke.py` is already isolated as a subprocess (no Python-import side effects).
- **Con:** Couples `run_validation.py` to a sibling skill's existence (mitigated by `SKIP` on absence).

### Option B (rejected) — Keep `/code-quality` only at `/review` entry

- **Pro:** Cleaner separation of concerns (validation = test/lint; review = audit).
- **Con:** `IMPLEMENTATION_COMPLETE` is misleading — slices that fail CQ pass the halt-loop and only fail at `/review`. Wasted `/review` cycle per false positive.
- **Con:** Operator must know to run `/code-quality` manually before triggering `/review`; easy to forget.

### Option C (rejected) — Add `/code-quality` as a separate post-validation step (`run_validation.py` exit + `cq.sh` exit)

- **Pro:** Independent failure modes.
- **Con:** Two report files instead of one; operators must consolidate manually.
- **Con:** Two gates to remember, two timing budgets, two CI invocations.

## Validation

The integration test at `.claude/skills/implement/tests/test_cq_gate.py` exercises:
- `check_code_quality()` returns `SKIP` when `--no-code-quality` flag is set.
- `check_code_quality()` returns `FAIL` when `cq_invoke.invoke()` returns verdict `FAIL_HARD`.
- `check_code_quality()` returns `FAIL` when verdict is `INVALID`.
- `check_code_quality()` returns `WARN` when verdict is `PASS_WITH_CAVEATS` or `FAIL_SOFT`.
- `check_code_quality()` returns `PASS` only when verdict is `PASS`.
- Missing skill → returns `SKIP` (graceful).

## Materialization note (transparency)

This ADR was retro-documented on 2026-06-05 as part of the `dogfood-run-skill` slice (plan task T0.4, blueprint ADR D5). The decision itself shipped earlier — the implementation in `run_validation.py:234-296` predates this document. The ADR was referenced by `cycle-code-quality.md:20` and `cycle-implement.md:50` for some time without a materialized file at `.claude/knowledge-base/adrs/0002-*.md`; this materialization closes that documentation gap.

The slice plan that motivated this materialization (`/dogfood-run`) mirrors the same pattern at `check_dogfood_run()` (one slot earlier in the same validation pass), and a sibling ADR may follow if `dogfood-run`'s WARN-only invariant warrants its own document.

## More Information

- `cycle-rule-schema.md § Canonical verdict vocabularies` — `cycle-code-quality` row (`PASS` / `PASS_WITH_CAVEATS` / — / `FAIL`)
- `code-quality-golden-rule.md` — defines the verdict severity rubric this ADR consumes
- Unbreakable Rule 5 (TDD-first): the failing test was written before the implementation per the TDD discipline in `cycle-implement.md`
