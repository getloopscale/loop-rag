---
name: cycles-doctor
description: Diagnose a consumer's .claude/ overlay — validate project.yaml against schema, load the language adapter, check hook wiring, knowledge-base layout, declared references, and engine reachability. Reports structured findings (ok / warning / error) with actionable fixes. Use after /cycles-init or whenever cycle behavior looks off.
user-invocable: true
allowed-tools: Read Glob Grep Bash
argument-hint: "[--strict] [--json]"
---

# `/cycles-doctor` — health check for a cycles-engine consumer

Runs a comprehensive diagnosis of the consumer's `.claude/` setup and reports findings as ok / warning / error with remediation hints.

## When to invoke

- Right after `/cycles-init` (sanity check that everything is wired).
- When a hook misbehaves or a skill complains about missing context.
- Before opening a long-running halt-loop (catch config drift early).
- During `cycles-engine` version bumps (validate compatibility).

## Process

### Step 1 — Invoke the doctor script

```bash
python3 "${CYCLES_ENGINE_DIR}/core/skills/cycles-doctor/scripts/run_doctor.py" \
    --project-dir "${CLAUDE_PROJECT_DIR:-$(pwd)}" \
    [--strict] [--json]
```

Without flags, output is a human-readable report grouped by category.

### Step 2 — Report

The script performs these checks (in order):

| Category | Check | Severity if failed |
|---|---|---|
| **Engine** | `CYCLES_ENGINE_DIR` resolvable; `core/` + `adapters/` present | error |
| **project.yaml** | File exists | error |
| **project.yaml** | Validates against `schemas/project.v1.json` | error |
| **project.yaml** | `cycles_engine_version` satisfies installed engine version | warning |
| **Adapter** | `adapters/languages/<lang>.yaml` exists for declared language | error |
| **Adapter** | Validates against `schemas/adapter.v1.json` | error |
| **Stack** | If `stack.framework` declared, overlay exists at `adapters/stacks/<framework>.yaml` | warning |
| **Hooks** | `settings.json` hook wiring points to `$CYCLES_ENGINE_DIR/core/hooks/*` | warning |
| **Hooks** | Each declared hook script exists and is executable | error |
| **Architecture** | Each `architecture.layers[].path` is a valid glob | warning |
| **Architecture** | At least one layer covers actual source files (any source root content matches some layer) | warning |
| **Knowledge base** | All canonical kb subdirs exist | warning |
| **References** | Each declared reference path exists on disk | warning |
| **Toolchain** | Adapter-declared tools are installed (formatter, linter, test runner, scanner) | warning |
| **Rules** | Engine `core/rules/` + consumer `.claude/rules/` accessible | error |

### Exit codes

- `0` — all checks pass (errors=0, warnings allowed unless `--strict`)
- `1` — at least one error
- `2` — `--strict` mode and at least one warning

### Anti-patterns

- Running `/cycles-doctor` against a non-consumer dir (no `.claude/`) — refuse with exit 1.
- Ignoring warnings under time pressure — fix them; they will become errors at the next halt-loop iteration.

## Output example (human mode)

```
cycles-doctor: /home/.../my-fastapi-app
  engine                    OK   /home/.../cycles-engine (v1.0)
  project.yaml              OK   schema valid
  adapter (python)          OK   schema valid
  stack (fastapi)           WARN overlay not found at adapters/stacks/fastapi.yaml
  hooks                     OK   5 hooks wired, all executable
  architecture.layers       OK   4 layers, all globs valid
  knowledge_base            OK   7/7 canonical dirs present
  references                OK   1 declared, all present
  toolchain                 WARN ruff installed, mypy missing, pytest installed
  rules                     OK   24 core + 1 overlay

Summary: 0 errors, 2 warnings.
Suggested fixes:
  - Add adapters/stacks/fastapi.yaml or remove stack.framework from project.yaml
  - pip install mypy (or override toolchain.type_checker in project.yaml)
```

## JSON output

`--json` returns a structured payload skills can consume:

```json
{
  "engine_dir": "...",
  "project_dir": "...",
  "errors": 0,
  "warnings": 2,
  "findings": [
    {"category": "stack", "severity": "warning", "message": "...", "fix": "..."}
  ]
}
```
