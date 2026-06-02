#!/usr/bin/env python3
"""
run_doctor.py — Diagnose a consumer's .claude/ overlay.

Runs ordered checks and prints findings. Exit code reflects severity:
    0 — no errors (warnings allowed unless --strict)
    1 — at least one error
    2 — --strict and warnings present
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Optional

try:
    import yaml
except ImportError:
    print("ERROR: PyYAML required", file=sys.stderr)
    sys.exit(1)

ENGINE_DIR = Path(__file__).resolve().parents[4]

# Default canonical knowledge-base subdirectories (mirrors cycles-init).
KB_SUBDIRS = ["plans", "discoveries", "implementations", "reviews", "audits", "adrs", "references"]


@dataclass
class Finding:
    category: str
    severity: str           # ok | warning | error
    message: str
    fix: Optional[str] = None


def load_yaml(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def validate_schema(data: dict, schema_path: Path) -> list[str]:
    try:
        from jsonschema import Draft202012Validator
    except ImportError:
        return ["jsonschema not installed; skipping validation"]
    schema = json.loads(schema_path.read_text())
    validator = Draft202012Validator(schema)
    return [
        f"{'.'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
        for err in validator.iter_errors(data)
    ]


# --- check functions ------------------------------------------------------

def check_engine() -> tuple[Finding, bool]:
    has_core = (ENGINE_DIR / "core" / "rules").is_dir()
    has_adapters = (ENGINE_DIR / "adapters" / "languages").is_dir()
    if has_core and has_adapters:
        return Finding("engine", "ok", f"{ENGINE_DIR}"), True
    return Finding(
        "engine", "error",
        f"engine dir incomplete at {ENGINE_DIR}",
        fix="Set CYCLES_ENGINE_DIR or reinstall the cycles-engine plugin.",
    ), False


def check_project_yaml(project_dir: Path) -> tuple[list[Finding], Optional[dict]]:
    findings = []
    path = project_dir / ".claude" / "project.yaml"
    if not path.is_file():
        findings.append(Finding(
            "project.yaml", "error",
            f"missing {path}",
            fix="Run /cycles-init <language> to scaffold.",
        ))
        return findings, None
    try:
        data = load_yaml(path)
    except Exception as exc:  # noqa: BLE001
        findings.append(Finding("project.yaml", "error", f"parse error: {exc}"))
        return findings, None

    schema_path = ENGINE_DIR / "schemas" / "project.v1.json"
    errs = validate_schema(data, schema_path) if schema_path.is_file() else []
    if errs:
        findings.append(Finding(
            "project.yaml", "error",
            f"schema validation failed: {'; '.join(errs[:3])}",
            fix="Fix the listed paths in .claude/project.yaml.",
        ))
        return findings, data
    findings.append(Finding("project.yaml", "ok", "schema valid"))
    return findings, data


def check_adapter(project: dict) -> tuple[list[Finding], Optional[dict]]:
    findings = []
    language = ((project.get("stack") or {}).get("language") or "").strip()
    if not language:
        findings.append(Finding(
            "adapter", "error",
            "project.yaml.stack.language is not declared",
            fix="Set stack.language to one of: go, python, typescript, rust.",
        ))
        return findings, None
    adapter_path = ENGINE_DIR / "adapters" / "languages" / f"{language}.yaml"
    if not adapter_path.is_file():
        findings.append(Finding(
            "adapter", "error",
            f"adapter '{language}' not found at {adapter_path}",
            fix=f"Pick a supported language or add adapters/languages/{language}.yaml.",
        ))
        return findings, None
    try:
        adapter = load_yaml(adapter_path)
    except Exception as exc:  # noqa: BLE001
        findings.append(Finding("adapter", "error", f"parse error: {exc}"))
        return findings, None
    errs = validate_schema(adapter, ENGINE_DIR / "schemas" / "adapter.v1.json")
    if errs:
        findings.append(Finding(
            "adapter", "error",
            f"adapter schema invalid: {'; '.join(errs[:3])}",
        ))
        return findings, adapter
    findings.append(Finding(f"adapter ({language})", "ok", "schema valid"))
    return findings, adapter


def check_stack(project: dict) -> list[Finding]:
    framework = (project.get("stack") or {}).get("framework")
    if not framework:
        return []
    path = ENGINE_DIR / "adapters" / "stacks" / f"{framework}.yaml"
    if path.is_file():
        return [Finding(f"stack ({framework})", "ok", str(path))]
    return [Finding(
        f"stack ({framework})", "warning",
        f"overlay not found at {path}",
        fix=f"Add adapters/stacks/{framework}.yaml or remove stack.framework.",
    )]


def check_hooks(project_dir: Path) -> list[Finding]:
    findings = []
    settings_path = project_dir / ".claude" / "settings.json"
    if not settings_path.is_file():
        return [Finding(
            "hooks", "error",
            "settings.json missing",
            fix="Re-run /cycles-init with --force.",
        )]
    try:
        settings = json.loads(settings_path.read_text())
    except Exception as exc:  # noqa: BLE001
        return [Finding("hooks", "error", f"settings.json parse error: {exc}")]

    hooks = settings.get("hooks") or {}
    if not hooks:
        return [Finding("hooks", "warning", "no hooks wired in settings.json")]

    seen = set()
    issues = []
    for event, entries in hooks.items():
        for entry in entries or []:
            for hook in entry.get("hooks", []) or []:
                cmd = hook.get("command", "")
                seen.add(event)
                # Extract referenced script path between quotes.
                # We accept either $CYCLES_ENGINE_DIR/core/hooks/<x>.sh or
                # a project-relative .claude/hooks/<x>.sh (legacy).
                if "$CYCLES_ENGINE_DIR" in cmd or "${CYCLES_ENGINE_DIR}" in cmd:
                    # script must exist in engine
                    rel = cmd.split("/core/hooks/", 1)[-1].rstrip('"').rstrip()
                    rel = rel.split('"', 1)[0]
                    script = ENGINE_DIR / "core" / "hooks" / rel
                    if not script.is_file():
                        issues.append(f"missing engine hook: {script}")
                elif ".claude/hooks/" in cmd:
                    rel = cmd.split(".claude/hooks/", 1)[-1].rstrip('"').rstrip()
                    rel = rel.split('"', 1)[0]
                    script = project_dir / ".claude" / "hooks" / rel
                    if not script.is_file():
                        issues.append(f"missing consumer hook: {script}")
    if issues:
        findings.append(Finding(
            "hooks", "error",
            "; ".join(issues[:3]),
            fix="Re-run /cycles-init --force or restore missing hook scripts.",
        ))
    else:
        findings.append(Finding("hooks", "ok", f"{len(seen)} event types wired"))
    return findings


def check_architecture(project: dict) -> list[Finding]:
    layers = (project.get("architecture") or {}).get("layers") or []
    if not layers:
        return [Finding(
            "architecture.layers", "warning",
            "no DIP layers declared — boundary-check will only enforce universal guards",
            fix="Add layers to project.yaml.architecture.layers.",
        )]
    bad = [layer for layer in layers if not layer.get("path") or not layer.get("name")]
    if bad:
        return [Finding(
            "architecture.layers", "error",
            f"{len(bad)} layer(s) missing name or path",
        )]
    findings = [Finding("architecture.layers", "ok", f"{len(layers)} layers declared")]

    # Bug-#1 guard (Phase 2.10): for python/go/rust, intra-project DIP checks
    # rely on project.module_prefix to map dotted/crate-prefixed imports to
    # file paths. Without it the gate silently passes — flag as WARN so
    # consumers don't ship layered architectures with a broken guard.
    language = (project.get("stack") or {}).get("language")
    module_prefix = (project.get("project") or {}).get("module_prefix")
    if language in ("python", "go", "rust") and not module_prefix:
        findings.append(Finding(
            "module_prefix", "warning",
            f"project.module_prefix not declared (required for accurate "
            f"DIP layer checks in {language})",
            fix=f"Add `module_prefix: <your-import-name>` under `project:` "
                f"in .claude/project.yaml (e.g., for Python: module_prefix: my_package).",
        ))
    return findings


def check_knowledge_base(project_dir: Path) -> list[Finding]:
    missing = [d for d in KB_SUBDIRS if not (project_dir / ".claude" / "knowledge-base" / d).is_dir()]
    if not missing:
        return [Finding("knowledge_base", "ok", f"{len(KB_SUBDIRS)}/{len(KB_SUBDIRS)} canonical dirs present")]
    return [Finding(
        "knowledge_base", "warning",
        f"missing: {', '.join(missing)}",
        fix="Re-run /cycles-init --force or `mkdir -p` the missing dirs.",
    )]


def check_references(project: dict, project_dir: Path) -> list[Finding]:
    declared = (project.get("references") or {}).get("upstream") or []
    if not declared:
        return [Finding("references", "ok", "none declared")]
    missing = []
    for ref in declared:
        rel = ref.get("path", "")
        if not rel:
            continue
        abs_path = (project_dir / rel).resolve()
        if not abs_path.is_dir():
            missing.append(ref.get("name", "?"))
    if missing:
        return [Finding(
            "references", "warning",
            f"declared but absent: {', '.join(missing)}",
            fix="Clone each missing reference into .claude/knowledge-base/references/ or remove the declaration.",
        )]
    return [Finding("references", "ok", f"{len(declared)} declared, all present")]


def check_toolchain(adapter: dict) -> list[Finding]:
    """Check whether adapter-declared CLI tools are installed."""
    tc = adapter.get("toolchain") or {}
    checks: list[tuple[str, Optional[str]]] = [
        ("formatter", (tc.get("formatter") or {}).get("primary")),
        ("linter", (tc.get("linter") or {}).get("primary")),
        ("test_runner", (tc.get("test_runner") or {}).get("primary")),
        ("deps.scanner", (tc.get("deps") or {}).get("scanner")),
    ]
    missing = []
    present = []
    for name, tool in checks:
        if not tool:
            continue
        # Some tools are sub-commands (e.g., "go vet", "cargo audit"); extract the first token.
        bin_name = tool.split()[0]
        if shutil.which(bin_name):
            present.append(f"{tool}=ok")
        else:
            missing.append(tool)
    if missing:
        return [Finding(
            "toolchain", "warning",
            f"missing: {', '.join(missing)}; present: {len(present)}",
            fix="Install missing CLI tools, or override in project.yaml.stack.language_overrides.",
        )]
    return [Finding("toolchain", "ok", f"{len(present)} tools present")]


def check_rules(project_dir: Path) -> list[Finding]:
    core = ENGINE_DIR / "core" / "rules"
    overlay = project_dir / ".claude" / "rules"
    n_core = len(list(core.glob("*.md"))) + len(list(core.glob("*.txt"))) if core.is_dir() else 0
    n_overlay = len(list(overlay.glob("*.md"))) + len(list(overlay.glob("*.txt"))) if overlay.is_dir() else 0
    if n_core == 0:
        return [Finding("rules", "error", f"no rules in {core}")]
    return [Finding("rules", "ok", f"{n_core} core + {n_overlay} overlay")]


# --- driver ---------------------------------------------------------------

def run_checks(project_dir: Path) -> list[Finding]:
    findings: list[Finding] = []

    eng_finding, eng_ok = check_engine()
    findings.append(eng_finding)
    if not eng_ok:
        return findings

    proj_findings, project = check_project_yaml(project_dir)
    findings.extend(proj_findings)
    if not project:
        return findings

    adapter_findings, adapter = check_adapter(project)
    findings.extend(adapter_findings)

    findings.extend(check_stack(project))
    findings.extend(check_hooks(project_dir))
    findings.extend(check_architecture(project))
    findings.extend(check_knowledge_base(project_dir))
    findings.extend(check_references(project, project_dir))
    if adapter:
        findings.extend(check_toolchain(adapter))
    findings.extend(check_rules(project_dir))

    return findings


def print_human(project_dir: Path, findings: list[Finding]) -> None:
    print(f"cycles-doctor: {project_dir}")
    width = max((len(f.category) for f in findings), default=10) + 2
    for f in findings:
        sev = {"ok": "OK  ", "warning": "WARN", "error": "ERR "}[f.severity]
        print(f"  {f.category:<{width}} {sev}  {f.message}")
    errs = sum(1 for f in findings if f.severity == "error")
    warns = sum(1 for f in findings if f.severity == "warning")
    print()
    print(f"Summary: {errs} errors, {warns} warnings.")
    fixes = [f for f in findings if f.fix and f.severity != "ok"]
    if fixes:
        print("Suggested fixes:")
        for f in fixes:
            print(f"  - [{f.category}] {f.fix}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Diagnose a cycles-engine consumer overlay.")
    parser.add_argument("--project-dir", default=None, help="Consumer project root (default: CLAUDE_PROJECT_DIR or cwd)")
    parser.add_argument("--strict", action="store_true", help="Treat warnings as failures (exit 2)")
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of human-readable")
    args = parser.parse_args()

    import os
    if args.project_dir:
        project_dir = Path(args.project_dir).resolve()
    else:
        env = os.environ.get("CLAUDE_PROJECT_DIR")
        project_dir = Path(env).resolve() if env else Path.cwd().resolve()

    if not (project_dir / ".claude").is_dir():
        print(f"ERROR: {project_dir} has no .claude/ overlay. Run /cycles-init first.", file=sys.stderr)
        return 1

    findings = run_checks(project_dir)
    errs = sum(1 for f in findings if f.severity == "error")
    warns = sum(1 for f in findings if f.severity == "warning")

    if args.json:
        json.dump({
            "engine_dir": str(ENGINE_DIR),
            "project_dir": str(project_dir),
            "errors": errs,
            "warnings": warns,
            "findings": [asdict(f) for f in findings],
        }, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        print_human(project_dir, findings)

    if errs > 0:
        return 1
    if args.strict and warns > 0:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
