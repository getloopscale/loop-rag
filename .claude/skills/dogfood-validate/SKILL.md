---
name: dogfood-validate
description: Slice-level Goal SMART gate that runs between /implement and /review. Reads the plan's `## Dogfood Evolution` section, executes the declared validation command, and compares the measured metric against the target value. Use when /implement has just completed and before invoking /review.
user-invocable: true
allowed-tools: Read Glob Grep Bash
argument-hint: "{plan-slug}"
---

# `/dogfood-validate` — Goal SMART gate for slice-level evolution

A blocking gate (by default) that proves the implementation actually moved the Goal SMART metric declared in the plan. Distinct from the release-level `/dogfood` skill (advisory, scenario-shaped); they coexist.

## When to invoke

`/cycle-implement` ends with this skill. `/cycle-review` refuses to start until the gate passes (or is explicitly declared advisory).

```
/implement {plan-slug}
  └─ runs halt-loop + wiring triad + validate gate
  └─ at end: /dogfood-validate {plan-slug}
       └─ PASS  → cycle-review proceeds
       └─ FAIL  → cycle-implement loops back (blocking severity)
                  OR records the gap (advisory severity) and proceeds with a warning
```

## What it does

1. Reads the plan at `.claude/knowledge-base/plans/{plan-slug}-plan.md`.
2. Locates `## Dogfood Evolution` section. Refuses if absent OR `severity: blocking` field missing.
3. Extracts:
   - `metric_name`
   - `target_value` (e.g., `>= 0.85`, `<= 50ms`, `== 9/9 steps PASS`)
   - `validation_command` (shell command run from the consumer's project root)
   - `evidence_path` (where the command writes machine-readable evidence — JSON/YAML/junit)
   - `severity` (blocking | advisory)
4. Executes `validation_command`. Captures stdout, stderr, exit code, evidence file.
5. Compares measured value vs target.
6. Writes evidence record + verdict to `.claude/knowledge-base/dogfood/evidence/{plan-slug}-{date}.md`.

## Verdict matrix

| Outcome | Severity | Exit | What `/cycle-review` should do |
|---|---|---|---|
| Command runs, target met | any | 0 | Proceed to review |
| Command runs, target NOT met | blocking | 1 | Refuse review. Loop back to `/implement`. |
| Command runs, target NOT met | advisory | 0 | Proceed to review with a warning attached. |
| Command failed to execute | blocking | 1 | Refuse review. Investigate + fix `validation_command` OR mark as advisory. |
| Command failed to execute | advisory | 0 | Proceed with warning. |
| Plan has no `## Dogfood Evolution` section | n/a | 2 | Refuse review until plan is updated. Hard contract: every plan declares a Goal SMART evolution. |
| Plan explicitly opts out (`opt_out: <rationale>` in the section) | n/a | 0 | Proceed; opt-out is logged. |

## Anti-patterns

- **`validation_command` is `echo "passed"`.** This is theatre. The command must invoke a real measurement (smoke test, benchmark, integration test, golden-trace diff). `/dogfood-validate` flags placeholder commands during parsing.
- **`target_value` is qualitative** (`fast`, `good`, `clean`). The skill requires a numeric/structural assertion that is measurable. Vague targets are rejected at parse time.
- **`evidence_path` points to stdout of the command.** Evidence must be persisted to disk so future audits can inspect it without re-running.
- **`severity: blocking` for a metric the project can't yet measure.** That's a chicken-and-egg trap. Either downgrade to advisory + record the gap as a follow-up, OR build the measurement BEFORE the slice that needs the gate.

## Process

### Step 1 — Resolve engine + project context

```bash
ENGINE_DIR="${CYCLES_ENGINE_DIR:-$CLAUDE_PROJECT_DIR/.claude/cycles-engine}"
python3 "${ENGINE_DIR}/core/scripts/load_context.py" --slug={plan-slug} --json
```

### Step 2 — Run the validator

```bash
python3 "${ENGINE_DIR}/core/skills/dogfood-validate/scripts/validate_goal_smart.py" \
    --plan ".claude/knowledge-base/plans/{plan-slug}-plan.md" \
    --project-dir "${CLAUDE_PROJECT_DIR}" \
    --evidence-dir ".claude/knowledge-base/dogfood/evidence" \
    [--json]
```

### Step 3 — Persist verdict

The script writes:
- `.claude/knowledge-base/dogfood/evidence/{plan-slug}-{date}.md` (human-readable + machine fields)
- exit code reflecting the verdict matrix

### Step 4 — Report

Surface to the user:
- Goal SMART target vs measured
- Severity + verdict
- Evidence file path
- Next action (review, loop back, fix validation_command)

## Relationship to existing `/dogfood` (when present)

Some projects (e.g., Theo Database) ship a separate `/dogfood` skill rebaixado para advisory by an ADR (Theo's ADR-0001) that operates at release/scenario level. These coexist:

- `/dogfood-validate` — slice-level Goal SMART gate (this skill). Per-plan, runs in the implement→review handoff.
- `/dogfood` — scenario-level recommended evidence (the other skill, when present). Per-release, advisory.

A plan whose Goal SMART aligns with a registered dogfood scenario MAY reference the scenario in the `## Dogfood Evolution` section under `linked_scenario: <slug>`. The two gates remain independent verdicts.

## Cross-references

- Plan template: `core/skills/to-plan/templates/plan-template.md` § `## Dogfood Evolution`
- Implement cycle handoff: `core/rules/cycle-implement.md` § "Slice-level Goal SMART gate"
- Review cycle pre-condition: `core/rules/cycle-review.md` § "Pre-conditions"
- Plan golden rule: `core/rules/plan-confidence-golden-rule.md` § "Dogfood Evolution declaration" (soft cap when section missing)
