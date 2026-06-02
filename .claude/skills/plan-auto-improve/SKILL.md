---
name: plan-auto-improve
description: Meta-loop that orchestrates /plan-improve → /plan-confidence until the plan reaches the target verdict OR honest convergence below target OR a HARD_CAP triggers (INVALID). Use when /plan-confidence first-pass verdict is below SHIPPABLE and a single /plan-improve pass left it still below target — this skill iterates until real convergence. The engine does NOT cap iterations (Phase 2.11).
user-invocable: true
allowed-tools: Read Glob Grep Bash Write Edit
argument-hint: "{plan-slug} [--target SHIPPABLE_WITH_CAVEATS] [--max-meta-iterations N (optional user cap)]"
---

# `/plan-auto-improve` — meta-loop for plan convergence

`/plan-improve` runs ONE halt-loop pass. If the plan still hasn't reached target, this skill orchestrates `/plan-improve → /plan-confidence → /plan-improve …` until ONE of:

1. **SUCCESS** — verdict ≥ target (default `SHIPPABLE`)
2. **HARD_CAP** — verdict became `INVALID` (e.g., coverage_lt_100, fabricated citation, deps-audit FAIL_INSECURE). `/plan-improve` cannot fix these; structural revision via `/to-plan` required.
3. **CONVERGED** — N consecutive meta-iterations with no positive delta. Honest local convergence.
4. **USER_CAP_HIT** — user-supplied `--max-meta-iterations` reached (engine itself imposes no cap).

## When to invoke

- After `/plan-confidence` returned NON_SHIPPABLE or SHIPPABLE_WITH_CAVEATS and you want to push higher.
- Inside `/auto-plan` when plan phase needs aggressive convergence.

## When NOT to invoke

- First-pass planning — use `/to-plan` then `/plan-confidence`. Only after the score reveals room to grow does `/plan-auto-improve` make sense.
- Plan verdict is already `SHIPPABLE` — nothing to improve.
- HARD_CAP already known (e.g., known coverage gap) — fix it manually via `/to-plan` first.

## Process

### Step 1 — Resolve paths

```bash
ENGINE_DIR="${CYCLES_ENGINE_DIR:-$CLAUDE_PROJECT_DIR/.claude/cycles-engine}"
PLAN=".claude/knowledge-base/plans/{slug}-plan.md"
test -f "$PLAN" || { echo "ERROR: plan not found" >&2; exit 1; }
```

### Step 2 — Invoke the meta-loop runner

```bash
python3 "${ENGINE_DIR}/core/skills/plan-auto-improve/scripts/run_auto_improve.py" \
    --slug {slug} \
    [--target SHIPPABLE_WITH_CAVEATS] \
    [--max-meta-iterations N] \
    [--no-progress-window 2] \
    [--json]
```

### Step 3 — Surface outcome

| Outcome | Next action |
|---|---|
| `SUCCESS` | Proceed to `/implement {slug}`. The plan is ready. |
| `HARD_CAP` | Halt. Read the report; the hard cap describes a structural gap (Coverage Matrix incomplete, fabricated citation, deps CVE INSECURE) that `/plan-improve` cannot fix. Loop back to `/to-plan` to revise. |
| `CONVERGED` | Plan reached local max below target. Decide: (a) accept + document gap in `## Accepted Risks`, OR (b) re-plan via `/to-plan` with revised structure. |
| `USER_CAP_HIT` | User-supplied iteration cap reached; re-invoke with higher cap if quality still climbing. |

## Termination semantics

The meta-loop terminates ONLY on one of the four outcomes above. There is NO engine-level cap on meta-iterations (Phase 2.11 — quality is the only gate). `--max-meta-iterations N` is user-driven scoping; absence means "run to real convergence".

## Cross-references

- `core/scripts/meta_improve.py` — shared meta-loop implementation
- `core/skills/plan-improve/SKILL.md` — per-iteration improve pass
- `core/skills/plan-confidence/SKILL.md` — per-iteration scorer
- `core/rules/cycle-plan.md` — overall cycle SoT
- `core/rules/token-budget.md` — Phase 2.11 design decision (no engine caps)
