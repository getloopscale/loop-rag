---
name: discover-auto-improve
description: Meta-loop that orchestrates /discover-improve → /discover-confidence until the blueprint reaches the target verdict OR honest convergence below target OR a HARD_CAP triggers (INVALID). Use when /discover-confidence first-pass verdict is below SHIPPABLE and a single /discover-improve pass left it still below target — this skill iterates until real convergence. The engine does NOT cap iterations (Phase 2.11).
user-invocable: true
allowed-tools: Read Glob Grep Bash Write Edit
argument-hint: "{blueprint-slug} [--target SHIPPABLE_WITH_CAVEATS] [--max-meta-iterations N (optional user cap)]"
---

# `/discover-auto-improve` — meta-loop for blueprint convergence

`/discover-improve` runs ONE halt-loop pass. If the blueprint still hasn't reached target after that pass, the user historically had to manually invoke `/discover-confidence` + `/discover-improve` again. This skill orchestrates that loop automatically until ONE of:

1. **SUCCESS** — verdict ≥ target (default `SHIPPABLE`)
2. **HARD_CAP** — verdict became `INVALID` (a hard cap like `coverage_lt_100` or fabricated citation triggered; improve cannot lift this; structural revision via `/discover-plan` required)
3. **CONVERGED** — N consecutive meta-iterations with no positive delta in score. Honest local convergence; deeper structural work needed.
4. **USER_CAP_HIT** — user-supplied `--max-meta-iterations` reached (the engine itself imposes no cap; Phase 2.11)

## When to invoke

- After `/discover-confidence` returned NON_SHIPPABLE or SHIPPABLE_WITH_CAVEATS and you want to push higher.
- Inside `/auto-plan` when discover phase needs aggressive convergence.

## When NOT to invoke

- First-pass discovery — use `/discover-execute` then `/discover-confidence`. Only after the score reveals room to grow does `/discover-auto-improve` make sense.
- Blueprint verdict is already `SHIPPABLE` — nothing to improve.

## Process

### Step 1 — Resolve paths

```bash
ENGINE_DIR="${CYCLES_ENGINE_DIR:-$CLAUDE_PROJECT_DIR/.claude/cycles-engine}"
BLUEPRINT=".claude/knowledge-base/discoveries/blueprints/{slug}-blueprint.md"
test -f "$BLUEPRINT" || { echo "ERROR: blueprint not found" >&2; exit 1; }
```

### Step 2 — Invoke the meta-loop runner

```bash
python3 "${ENGINE_DIR}/core/skills/discover-auto-improve/scripts/run_auto_improve.py" \
    --slug {slug} \
    [--target SHIPPABLE_WITH_CAVEATS] \
    [--max-meta-iterations N] \
    [--no-progress-window 2] \
    [--json]
```

### Step 3 — Surface outcome

The script returns one of `SUCCESS / HARD_CAP / CONVERGED / USER_CAP_HIT / GENERIC_ERROR` and prints the full per-iteration history. The user sees:

- Per iteration: score, verdict band, delta vs previous
- Final verdict and rationale
- Recommended next action

| Outcome | Next action |
|---|---|
| `SUCCESS` | Proceed to `/skill-writer` OR `/to-plan` (the blueprint is ready). |
| `HARD_CAP` | Halt. Read the report; the hard cap describes a structural problem (e.g., empty coverage corner, fabricated citation) that `/discover-improve` cannot fix. Loop back to `/discover-plan` to revise. |
| `CONVERGED` | The blueprint reached its local maximum below target. Decide: (a) accept the current verdict + document the gap in `## Accepted Risks`, OR (b) re-execute `/discover-execute` with deeper questions (`/discover-deepen`). |
| `USER_CAP_HIT` | User-supplied iteration cap was hit; meta-loop may not have converged. Re-invoke with higher cap if quality still climbing. |

## Termination semantics (verdict matrix)

The meta-loop terminates ONLY on one of the four outcomes above. There is NO engine-level cap on meta-iterations (Phase 2.11 — quality is the only gate). The user MAY pass `--max-meta-iterations N` to bound the run for their own scoping reasons; absence of the flag means "run to convergence, however long that takes".

## Cross-references

- `core/scripts/meta_improve.py` — shared meta-loop implementation
- `core/skills/discover-improve/SKILL.md` — per-iteration improve pass
- `core/skills/discover-confidence/SKILL.md` — per-iteration scorer
- `core/rules/cycle-discover.md` — overall cycle SoT
- `core/rules/token-budget.md` — Phase 2.11 design decision (no engine caps)
