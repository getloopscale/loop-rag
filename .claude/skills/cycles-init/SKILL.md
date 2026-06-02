---
name: cycles-init
description: Scaffold a new consumer .claude/ to adopt cycles-engine. Generates project.yaml, settings.json (merged with language adapter permissions), rules/architecture.md template, and the knowledge-base directory tree. Use when a project does not yet have a project.yaml or wants to re-initialize.
user-invocable: true
allowed-tools: Read Glob Grep Bash Write
argument-hint: "<language> [--stack <name>] [--module-prefix <prefix>] [--force]"
---

# `/cycles-init` — bootstrap a consumer project

Generates a minimal `.claude/` overlay in the consumer project that lets cycles-engine cycles (discover/plan/implement/review/auto-plan) run end-to-end.

## When to invoke

- New project adopting cycles-engine for the first time.
- Existing project missing `project.yaml` or with an inconsistent overlay.
- Switching primary language (e.g., a project that adds Go alongside existing TS).

Do NOT invoke when:

- The consumer already has a healthy `project.yaml` — run `/cycles-doctor` first to confirm what needs changing.
- You want to migrate LoopDB — Phase 3 (separate playbook).

## Arguments

```
/cycles-init <language>                            # required: go | python | typescript | rust
/cycles-init <language> --stack <name>             # optional: framework overlay (fastapi, nextjs, ...)
/cycles-init <language> --module-prefix <prefix>   # required for Go/Rust: module/crate name
/cycles-init <language> --force                    # overwrite an existing .claude/project.yaml
```

## Process

### Step 0 — Pre-conditions

Verify:
- `CYCLES_ENGINE_DIR` resolvable (via env or inference)
- Consumer working directory (CLAUDE_PROJECT_DIR or pwd)
- `python3` + `PyYAML` available

If a `.claude/project.yaml` already exists AND `--force` is not set, refuse and instruct the user to delete or use `--force`.

### Step 1 — Invoke the scaffold script

```bash
python3 "${CYCLES_ENGINE_DIR}/core/skills/cycles-init/scripts/init_project.py" \
    --language "${LANGUAGE}" \
    --project-dir "${CLAUDE_PROJECT_DIR:-$(pwd)}" \
    ${STACK:+--stack "$STACK"} \
    ${MODULE_PREFIX:+--module-prefix "$MODULE_PREFIX"} \
    ${FORCE:+--force}
```

The script:

1. Reads the language adapter (`adapters/languages/${language}.yaml`).
2. Merges the adapter's `permissions_allow` + `permissions_deny` into a base settings.json template (using `core/settings.base.json`).
3. Writes:
   - `.claude/project.yaml` (from `templates/project.yaml.template`)
   - `.claude/settings.json` (merged)
   - `.claude/rules/architecture.md` (from `templates/architecture.md.template`)
   - `.claude/knowledge-base/{plans,discoveries,implementations,reviews,audits,adrs,references}/`
4. Emits a summary of next steps (edit architecture.md to declare DIP layers, etc.).

### Step 2 — Report

Show the user:
- Files created
- Recommended next actions (fill in `architecture.layers`, set `quality.coverage_global`, declare references)
- How to run `/cycles-doctor` to validate the config

## Anti-patterns

- Running on an unrelated directory (CLAUDE_PROJECT_DIR not set, cwd is `$HOME`) — refuse.
- Overwriting `project.yaml` without `--force` — refuse.
- Bundling LoopScale-specific defaults (CNPG references, dogfood scenario) — these belong in the LoopScale overlay, not the scaffold.

## Output artifacts

| File | Purpose |
|---|---|
| `.claude/project.yaml` | Engine sees this and resolves language + stack + overrides |
| `.claude/settings.json` | Claude Code reads this — permissions + hooks wiring |
| `.claude/rules/architecture.md` | Consumer fills in DIP layers (template includes example) |
| `.claude/knowledge-base/*` | Empty dirs ready for cycle outputs |

## Cross-references

- Schema: `schemas/project.v1.json`
- Adapter: `adapters/languages/<language>.yaml`
- Doctor (validation): `core/skills/cycles-doctor/` (Phase 2.1)
