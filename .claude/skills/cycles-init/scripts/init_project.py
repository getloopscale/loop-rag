#!/usr/bin/env python3
"""
init_project.py — Scaffold .claude/ overlay in a consumer project.

Generates:
  .claude/project.yaml          from templates/project.yaml.template
  .claude/settings.json         core/settings.base.json + adapter permissions merged
  .claude/rules/architecture.md from templates/architecture.md.template
  .claude/knowledge-base/{plans,discoveries/{plans,blueprints,snapshots},
                          implementations,reviews,audits,adrs,references}/

Idempotent unless --force is set: refuses to overwrite an existing project.yaml.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    print("ERROR: PyYAML required (pip install pyyaml)", file=sys.stderr)
    sys.exit(1)

ENGINE_DIR = Path(__file__).resolve().parents[4]
TEMPLATES = Path(__file__).resolve().parent.parent / "templates"

KB_DIRS = [
    "plans",
    "discoveries/plans",
    "discoveries/blueprints",
    "discoveries/snapshots",
    "implementations",
    "reviews",
    "audits",
    "adrs",
    "references",
]


def load_adapter(language: str) -> dict:
    path = ENGINE_DIR / "adapters" / "languages" / f"{language}.yaml"
    if not path.is_file():
        raise SystemExit(f"ERROR: no adapter for language '{language}' at {path}")
    return yaml.safe_load(path.read_text()) or {}


def load_base_settings() -> dict:
    path = ENGINE_DIR / "core" / "settings.base.json"
    if not path.is_file():
        raise SystemExit(f"ERROR: missing base settings at {path}")
    return json.loads(path.read_text())


def merge_settings(base: dict, adapter: dict) -> dict:
    """Merge adapter permissions into base settings.json."""
    merged = json.loads(json.dumps(base))  # deep copy
    perms = merged.setdefault("permissions", {})
    allow = perms.setdefault("allow", [])
    deny = perms.setdefault("deny", [])

    for entry in adapter.get("permissions_allow", []):
        if entry not in allow:
            allow.append(entry)
    for entry in adapter.get("permissions_deny", []):
        if entry not in deny:
            deny.append(entry)
    return merged


def render_template(template_path: Path, mapping: dict) -> str:
    text = template_path.read_text()
    for key, value in mapping.items():
        text = text.replace(f"${{{key}}}", str(value))
    return text


def main() -> int:
    parser = argparse.ArgumentParser(description="Scaffold a consumer .claude/ for cycles-engine.")
    parser.add_argument("--language", required=True, choices=["go", "python", "typescript", "rust"])
    parser.add_argument("--project-dir", required=True, help="Consumer project root")
    parser.add_argument("--stack", default=None, help="Optional framework overlay (e.g., fastapi)")
    parser.add_argument("--module-prefix", default=None, help="Module/crate name (Go/Rust)")
    parser.add_argument("--project-name", default=None, help="Project name (defaults to project dir basename)")
    parser.add_argument("--engine-version", default="^1.0", help="cycles_engine_version constraint")
    parser.add_argument("--force", action="store_true", help="Overwrite existing project.yaml")
    args = parser.parse_args()

    project_dir = Path(args.project_dir).resolve()
    if not project_dir.is_dir():
        print(f"ERROR: project-dir does not exist: {project_dir}", file=sys.stderr)
        return 1

    claude_dir = project_dir / ".claude"
    project_yaml_path = claude_dir / "project.yaml"
    if project_yaml_path.is_file() and not args.force:
        print(
            f"ERROR: {project_yaml_path} already exists. Use --force to overwrite.",
            file=sys.stderr,
        )
        return 2

    adapter = load_adapter(args.language)
    project_name = args.project_name or project_dir.name

    # Build template mapping
    source_root = adapter.get("structure_defaults", {}).get("source_root", "src")
    primary_ext = adapter.get("file_extensions", [".py"])[0]
    module_prefix_line = (
        f"  module_prefix: {args.module_prefix}" if args.module_prefix else "  # module_prefix: TODO  # required for Go/Rust"
    )
    stack_line = (
        f"  framework: {args.stack}" if args.stack else "  # framework: TODO  # optional stack overlay"
    )

    mapping = {
        "PROJECT_NAME": project_name,
        "GENERATED_DATE": dt.date.today().isoformat(),
        "ENGINE_VERSION": args.engine_version,
        "LANGUAGE": args.language,
        "SOURCE_ROOT": source_root,
        "PRIMARY_EXTENSION": primary_ext,
        "MODULE_PREFIX_LINE": module_prefix_line,
        "STACK_LINE": stack_line,
    }

    # Render and write project.yaml
    claude_dir.mkdir(parents=True, exist_ok=True)
    (claude_dir / "rules").mkdir(parents=True, exist_ok=True)

    project_yaml_text = render_template(TEMPLATES / "project.yaml.template", mapping)
    project_yaml_path.write_text(project_yaml_text)

    # Render and write architecture.md
    arch_path = claude_dir / "rules" / "architecture.md"
    if not arch_path.is_file() or args.force:
        arch_path.write_text(render_template(TEMPLATES / "architecture.md.template", mapping))

    # Merge and write settings.json
    base = load_base_settings()
    merged = merge_settings(base, adapter)
    settings_path = claude_dir / "settings.json"
    if not settings_path.is_file() or args.force:
        settings_path.write_text(json.dumps(merged, indent=2) + "\n")

    # Knowledge base dirs
    kb_root = claude_dir / "knowledge-base"
    created_kb = []
    for sub in KB_DIRS:
        d = kb_root / sub
        if not d.is_dir():
            d.mkdir(parents=True, exist_ok=True)
            created_kb.append(str(d.relative_to(claude_dir)))
        # add a .gitkeep so empty dirs survive commits
        keep = d / ".gitkeep"
        if not keep.is_file():
            keep.write_text("")

    # Report
    print(f"cycles-engine: initialized {project_name} ({args.language})")
    print(f"  engine_dir:   {ENGINE_DIR}")
    print(f"  project_dir:  {project_dir}")
    print(f"  language:     {args.language}")
    if args.stack:
        print(f"  stack:        {args.stack}")
    if args.module_prefix:
        print(f"  module_prefix: {args.module_prefix}")
    print()
    print("Files created/updated:")
    print(f"  {project_yaml_path.relative_to(project_dir)}")
    print(f"  {settings_path.relative_to(project_dir)}")
    print(f"  {arch_path.relative_to(project_dir)}")
    for sub in created_kb:
        print(f"  .claude/{sub}/")
    print()
    print("Next steps:")
    print("  1. Edit .claude/rules/architecture.md to declare your real DIP layers.")
    print("  2. Update .claude/project.yaml.architecture.layers to match.")
    print("  3. Set quality.coverage_global and any path-specific overrides.")
    print("  4. Run /cycles-doctor (Phase 2.1) to validate.")
    print("  5. Start a feature: /auto-plan <topic-slug>")

    return 0


if __name__ == "__main__":
    sys.exit(main())
