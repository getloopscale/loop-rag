---
name: deps-audit-absorb
description: "Read a /deps-audit report and inject its findings into the plan automatically — new ADRs for HIGH+ CVEs documenting the alternative considered, new mitigation tasks under a Dep Hardening phase, and a plan version bump. Closes the manual hand-off gap between /deps-audit (audit-only) and /to-plan (the only writer of the plan). Re-runs /plan-confidence after absorbing."
user-invocable: true
allowed-tools: Read Glob Grep Bash Write Edit
argument-hint: "{plan-slug} [--severity high|critical|medium] [--dry-run]"
---

# `/deps-audit-absorb` — inject deps-audit findings into the plan

`/deps-audit` reports vulnerabilities + outdated deps + Rule-9 mismatches. Until now, the user had to manually:

1. Read the audit report.
2. Pick which findings to address.
3. Edit the plan (new ADR per finding + new mitigation task).
4. Bump plan version.
5. Re-run `/plan-confidence`.

Manual + error-prone + frequently skipped under pressure. This skill closes the gap.

## When to invoke

- Immediately after `/deps-audit {slug}` produces an audit report.
- `/plan-confidence` returned INVALID with hard cap `plan_dep_critical_cve` or `plan_dep_high_cve` — absorbing the finding into the plan is the canonical fix.

## When NOT to invoke

- Audit report not present at `.claude/knowledge-base/audits/{slug}-deps-audit-*.md`. Run `/deps-audit {slug}` first.
- All findings are MEDIUM-or-lower AND the user does not want them in the plan. Use `--severity` to scope.

## Process

### Step 1 — Locate inputs

```bash
PLAN=".claude/knowledge-base/plans/{slug}-plan.md"
AUDIT=$(ls -t .claude/knowledge-base/audits/{slug}-deps-audit-*.md | head -1)
test -f "$PLAN" || { echo "ERROR: plan not found" >&2; exit 1; }
test -f "$AUDIT" || { echo "ERROR: audit not found — run /deps-audit {slug} first" >&2; exit 1; }
```

### Step 2 — Invoke the absorbtion script

```bash
python3 "${CYCLES_ENGINE_DIR:-$CLAUDE_PROJECT_DIR/.claude/cycles-engine}/core/skills/deps-audit-absorb/scripts/absorb_findings.py" \
    --plan "$PLAN" \
    --audit "$AUDIT" \
    [--severity high|critical|medium] \
    [--dry-run] \
    [--json]
```

The script:

1. Parses the audit report (regex-based markdown reader)
2. Filters findings by severity threshold (default: CRITICAL + HIGH)
3. For each finding, idempotently:
   - Inserts a new ADR under `## ADRs` (skipped if an ADR with the same `CVE-XXXX` ID already exists)
   - Inserts a new task under "## Phase Z: Dep Hardening" (creates the phase if it does not exist; skipped if a task references the same CVE)
4. Bumps the plan version (e.g., `1.0` → `1.1`)
5. Appends a changelog entry referencing the absorbed CVEs
6. Writes the modified plan back in place

### Step 3 — Re-run plan-confidence

```bash
python3 "${CYCLES_ENGINE_DIR}/core/skills/plan-confidence/scripts/run_structural.py" {slug} --json
```

Expected: the previous `plan_dep_critical_cve` / `plan_dep_high_cve` hard caps no longer trigger because the plan now documents + addresses the findings.

### Step 4 — Report

| Outcome | Meaning |
|---|---|
| All findings absorbed; verdict ≥ SHIPPABLE_WITH_CAVEATS | Plan ready. Move to `/implement`. |
| Findings absorbed but verdict still NON_SHIPPABLE | Other structural issues remain (Coverage Matrix, ADR completeness). Use `/plan-auto-improve`. |
| Findings absorbed but verdict still INVALID | A non-deps hard cap is firing. Check `hard_caps_triggered`. |

## Idempotency

Running `/deps-audit-absorb` twice in a row is a no-op (assuming the audit report did not change). The script:

- Checks each ADR insertion against existing ADRs by CVE id (regex `CVE-\d{4}-\d+`)
- Checks each task insertion against existing tasks by reference (the task title includes the CVE id)
- Skips with INFO log entries if the absorption already happened

## Anti-patterns

- **Treating the script as a free pass.** It records the finding + a mitigation task; it does NOT fix the dependency in `package.json` / `pyproject.toml`. That requires `/implement` doing the version bump.
- **Running on a plan in a session where `/plan-improve` is mid-flight.** The two writers will race. Finish improve first.
- **Absorbing LOW-severity findings.** They clutter the plan. Use `--severity high` (default) and document the others in a `## Accepted Risks` section instead.

## Cross-references

- Input: `core/skills/deps-audit/SKILL.md` § "Output report shape"
- Output: same plan that `core/skills/to-plan/templates/plan-template.md` defines
- Re-validation: `core/skills/plan-confidence/SKILL.md`
- Cycle SoT: `core/rules/cycle-plan.md`
