---
name: implement-feedback
description: "Absorb drift events emitted by /implement halt-loop into the plan automatically — inject new tasks discovered mid-implementation, split underestimated tasks, add deferral ADRs when reality contradicts a decision, or invalidate the plan when re-planning is required. Closes the gap where /implement detected drift but the plan never got updated. Idempotent via event_id ledger; reruns are no-ops."
user-invocable: true
allowed-tools: Read Glob Grep Bash Write Edit
argument-hint: "{plan-slug} [--severity advisory|blocking] [--dry-run]"
---

# `/implement-feedback` — close the implement → plan feedback loop

`/implement` halt-loop discovers reality on the ground. When the plan said "T2.1 takes 1 unit", but implementation revealed it needs 4 sub-tasks, the engine USED TO silently halt and require the user to manually edit the plan. This skill closes that loop.

## Mechanism

```
/implement <slug>
  └─ halt-loop iterates
     └─ when reality contradicts the plan, halt-loop appends a drift event to
        .claude/knowledge-base/implementations/<slug>-drift.jsonl
        (one JSON-Lines entry per event, schema: schemas/drift_event.v1.json)
  └─ halt completes (or halts) — drift log preserved

/implement-feedback <slug>
  └─ reads <slug>-drift.jsonl
  └─ for each event NOT in the plan's <!-- absorbed-drift-events: ... --> ledger:
     └─ applies suggested_action (INSERT_TASK / SPLIT_TASK / ADD_ADR_DEFER / etc)
     └─ records event_id in the ledger (idempotency)
  └─ if any event has suggested_action=INVALIDATE_PLAN:
     └─ short-circuits; reports "plan invalidated — /to-plan required"
  └─ bumps plan version, appends changelog
  └─ re-runs /plan-confidence (recommended next step)
```

## Drift event schema

See `schemas/drift_event.v1.json`. Required fields:

| Field | Notes |
|---|---|
| `event_id` | Stable id for idempotency: `<slug>-iter<N>-<drift_type>-<short-hash>` |
| `iteration` | Halt-loop iteration in which drift was detected |
| `task_id` | Plan task id (e.g., `T2.1`) or `"global"` for plan-wide drift |
| `drift_type` | enum: `new_subtask_required`, `task_split`, `task_blocked_external`, `adr_wrong`, `file_path_drift`, `api_drift`, `complexity_underestimate`, `wiring_evidence_missing` |
| `severity` | `informational` / `advisory` / `blocking` |
| `description` | Human-readable: plan said X, reality is Y |
| `evidence` | Concrete signals (`files_changed`, `tests_failing`, `plan_quote`, `reality_quote`, etc) |
| `suggested_action` | `INSERT_TASK` / `SPLIT_TASK` / `ADD_ADR_DEFER` / `BUMP_PLAN_VERSION` / `INVALIDATE_PLAN` / `APPEND_AUDIT_ONLY` |
| `action_payload` | Action-specific parameters (e.g., `new_task_title`, `split_into[]`, `adr_rationale`) |

## When to invoke

- After `/implement <slug>` halted because of drift, the drift log has events.
- Before `/review` — drift events that introduced new tasks need to be reflected in the plan first.
- Inside `/auto-plan` follow-up chains (the chain may invoke `/implement-feedback` automatically if drift events accumulated).

## When NOT to invoke

- Drift log is empty — nothing to absorb.
- The user wants to manually decide each drift event — invoke with `--dry-run` first, review, then apply.
- The drift events include `INVALIDATE_PLAN` — this skill will short-circuit; loop back to `/to-plan` manually instead.

## Process

### Step 1 — Locate inputs

```bash
SLUG="{plan-slug}"
PLAN=".claude/knowledge-base/plans/${SLUG}-plan.md"
DRIFT=".claude/knowledge-base/implementations/${SLUG}-drift.jsonl"
test -f "$PLAN"  || { echo "ERROR: plan not found"; exit 1; }
test -f "$DRIFT" || { echo "ERROR: drift log not found — nothing to absorb"; exit 0; }
```

### Step 2 — Invoke the absorber

```bash
ENGINE="${CYCLES_ENGINE_DIR:-$CLAUDE_PROJECT_DIR/.claude/cycles-engine}"
python3 "${ENGINE}/core/scripts/absorb_drift.py" \
    --plan "$PLAN" \
    --drift-log "$DRIFT" \
    [--dry-run] \
    [--json]
```

### Step 3 — Interpret verdict

| Exit | Meaning | Next action |
|---|---|---|
| 0 | All events absorbed cleanly (or nothing to absorb / all already in ledger) | Run `/plan-confidence {slug}` to re-score. Proceed to `/review` if SHIPPABLE_WITH_CAVEATS. |
| 2 | `INVALIDATE_PLAN` event found — plan needs full re-planning | `/to-plan {slug}` from scratch. Document the trigger in `## Accepted Risks` if creating a new revision. |
| 3 | Some events failed to absorb (e.g., `SPLIT_TASK` without `split_into` payload) | Read the failed list. Either fix the drift event manually (edit the JSONL), or treat the un-absorbed events as audit-only. |
| 1 | Generic error (plan parse failure, etc.) | Investigate stderr. |

## Idempotency

The absorber maintains a ledger in the plan as an HTML comment:

```html
<!-- absorbed-drift-events: evt-1, evt-2, evt-3 -->
```

Each `event_id` already in the ledger is skipped. Running `/implement-feedback` twice in a row is a no-op (second run: 0 events absorbed, N already absorbed).

## Anti-patterns

- **Manually editing the absorbed-drift-events ledger** to remove entries → the events will re-apply on next invocation, duplicating ADRs/tasks. The ledger is the contract.
- **Hand-crafting drift events without the schema** → `absorb_drift.py` will reject events missing required fields. Use the JSON Schema for validation before appending to the JSONL log.
- **Treating `INVALIDATE_PLAN` as a soft signal** → it means a load-bearing decision was wrong. `/to-plan` from scratch is the right answer; "patch + bump" hides the real cost.
- **Running `/implement-feedback` while `/implement` is still running on the same slug** → race. Wait for the halt-loop to settle.

## Output report shape

```
plan:                  .../my-feature-plan.md
drift_log:             .../my-feature-drift.jsonl
events total:          7
events absorbed:       5
events already absorbed: 2
events failed:         0
plan version:          1.0 -> 1.1
actions:
  INSERT_TASK: 2
  SPLIT_TASK: 1
  ADD_ADR_DEFER: 1
  APPEND_AUDIT_ONLY: 1
absorbed ids: evt-iter3-new_subtask, evt-iter5-task_split, ...
```

## Cross-references

- Input schema: `schemas/drift_event.v1.json`
- Absorber: `core/scripts/absorb_drift.py`
- Emitter (halt-loop): see `core/rules/cycle-implement.md § Drift feedback loop`
- Re-validation: `core/skills/plan-confidence/SKILL.md`
- Sibling skill: `core/skills/deps-audit-absorb/SKILL.md` (same pattern, different source)
