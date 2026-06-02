#!/usr/bin/env python3
"""
load_context.py — Resolves cycles-engine runtime context for skills.

Every skill in core/skills/ calls this in Step 0 to obtain:
- Active project.yaml (validated against schemas/project.v1.json)
- Language adapter (validated against schemas/adapter.v1.json)
- Optional stack overlay
- Applicable rules from core/rules/
- Available references in consumer .claude/knowledge-base/references/
- Registered patterns skills (*-patterns)

The script is consumer-aware: it discovers $CLAUDE_PROJECT_DIR and reads
the consumer's .claude/project.yaml. The engine itself is found via
$CYCLES_ENGINE_DIR (set by the plugin) or relative path inference.

Usage:
    python3 load_context.py [--slug SLUG] [--json] [--validate-only]

Exit codes:
    0  success
    1  generic error
    2  project.yaml missing or invalid
    3  adapter missing or invalid
    4  CYCLES_ENGINE_DIR not resolvable
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any, Optional

try:
    import yaml
except ImportError:
    print("ERROR: PyYAML required. Install with 'pip install pyyaml'.", file=sys.stderr)
    sys.exit(1)


# --- exit codes -----------------------------------------------------------
EXIT_OK = 0
EXIT_GENERIC = 1
EXIT_PROJECT_YAML = 2
EXIT_ADAPTER = 3
EXIT_ENGINE_DIR = 4


@dataclass
class LoadedContext:
    """Resolved engine runtime context. Serialized as JSON for skill consumption."""

    engine_dir: str
    project_dir: str
    slug: Optional[str]

    project: dict[str, Any]
    adapter: dict[str, Any]
    stack: Optional[dict[str, Any]]

    rules: dict[str, str] = field(default_factory=dict)
    """rule_name (basename without ext) -> absolute path"""

    references: list[dict[str, Any]] = field(default_factory=list)
    """references declared in project.yaml, augmented with present-on-disk flag"""

    patterns_skills: list[dict[str, str]] = field(default_factory=list)
    """{name, description, path} for each *-patterns skill in consumer .claude/skills/"""

    knowledge_base: dict[str, str] = field(default_factory=dict)
    """canonical kb subdir -> absolute path (plans, discoveries, implementations, ...)"""

    warnings: list[str] = field(default_factory=list)


def resolve_engine_dir() -> Path:
    """
    Find cycles-engine installation root.

    Resolution order (D1.v2):
      1. $CYCLES_ENGINE_DIR — explicit override.
      2. $CLAUDE_PROJECT_DIR/.claude/cycles-engine — submodule convention.
      3. Walk up from this script's location — local engine dev / editable install.
    """
    env = os.environ.get("CYCLES_ENGINE_DIR")
    if env:
        p = Path(env).resolve()
        if (p / "core" / "rules").is_dir():
            return p
    project_env = os.environ.get("CLAUDE_PROJECT_DIR")
    if project_env:
        sub = Path(project_env).resolve() / ".claude" / "cycles-engine"
        if (sub / "core" / "rules").is_dir() and (sub / "adapters" / "languages").is_dir():
            return sub
    here = Path(__file__).resolve()
    candidate = here.parent.parent.parent
    if (candidate / "core" / "rules").is_dir() and (candidate / "adapters" / "languages").is_dir():
        return candidate
    raise FileNotFoundError(
        "Cannot resolve cycles-engine directory. Set CYCLES_ENGINE_DIR "
        "or add cycles-engine as a submodule at .claude/cycles-engine/."
    )


def resolve_project_dir() -> Path:
    """Find consumer project root via CLAUDE_PROJECT_DIR or cwd."""
    env = os.environ.get("CLAUDE_PROJECT_DIR")
    if env:
        p = Path(env).resolve()
        if (p / ".claude").is_dir():
            return p
    cwd = Path.cwd().resolve()
    if (cwd / ".claude").is_dir():
        return cwd
    # walk up
    for parent in [cwd] + list(cwd.parents):
        if (parent / ".claude").is_dir():
            return parent
    return cwd  # last resort; caller will fail loudly on missing project.yaml


def load_yaml(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


def validate_with_schema(data: dict, schema_path: Path) -> list[str]:
    """Returns list of human-readable error strings (empty if valid)."""
    try:
        from jsonschema import Draft202012Validator
    except ImportError:
        return ["jsonschema not installed; skipping validation"]
    schema = json.loads(schema_path.read_text())
    validator = Draft202012Validator(schema)
    errors = []
    for err in validator.iter_errors(data):
        path = ".".join(str(p) for p in err.absolute_path) or "<root>"
        errors.append(f"{path}: {err.message}")
    return errors


def load_project(project_dir: Path, engine_dir: Path) -> tuple[dict, list[str]]:
    """Load and validate .claude/project.yaml. Returns (data, errors)."""
    cfg = project_dir / ".claude" / "project.yaml"
    if not cfg.is_file():
        return {}, [f"missing {cfg}"]
    data = load_yaml(cfg)
    schema = engine_dir / "schemas" / "project.v1.json"
    errors = validate_with_schema(data, schema) if schema.is_file() else []
    return data, errors


def load_adapter(language: str, engine_dir: Path) -> tuple[dict, list[str]]:
    """Load and validate the language adapter. Returns (data, errors)."""
    adapter_path = engine_dir / "adapters" / "languages" / f"{language}.yaml"
    if not adapter_path.is_file():
        return {}, [f"missing adapter {adapter_path}"]
    data = load_yaml(adapter_path)
    schema = engine_dir / "schemas" / "adapter.v1.json"
    errors = validate_with_schema(data, schema) if schema.is_file() else []
    return data, errors


def load_stack(framework: Optional[str], engine_dir: Path) -> tuple[Optional[dict], list[str]]:
    if not framework:
        return None, []
    stack_path = engine_dir / "adapters" / "stacks" / f"{framework}.yaml"
    if not stack_path.is_file():
        return None, [f"stack overlay '{framework}' not found at {stack_path} (proceeding without)"]
    return load_yaml(stack_path), []


def apply_overrides(adapter: dict, overrides: Optional[dict]) -> dict:
    """Shallow-merge project-level overrides into adapter."""
    if not overrides:
        return adapter
    merged = dict(adapter)
    for key, value in overrides.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = {**merged[key], **value}
        else:
            merged[key] = value
    return merged


def collect_rules(engine_dir: Path, project_dir: Path) -> dict[str, str]:
    """Map rule basename -> absolute path. Consumer overlay wins over core."""
    rules: dict[str, str] = {}
    core = engine_dir / "core" / "rules"
    consumer = project_dir / ".claude" / "rules"
    for source in (core, consumer):
        if not source.is_dir():
            continue
        for path in sorted(source.iterdir()):
            if path.is_file() and not path.name.startswith("."):
                rules[path.stem] = str(path.resolve())
    return rules


def collect_references(project_yaml: dict, project_dir: Path) -> list[dict]:
    declared = (project_yaml.get("references", {}) or {}).get("upstream", []) or []
    out = []
    ref_root = project_dir / ".claude" / "knowledge-base" / "references"
    for ref in declared:
        name = ref.get("name")
        rel = ref.get("path", "")
        abs_path = (project_dir / rel).resolve() if rel else None
        present = bool(abs_path and abs_path.is_dir())
        out.append({
            "name": name,
            "repo": ref.get("repo"),
            "license": ref.get("license"),
            "path": str(abs_path) if abs_path else None,
            "present": present,
        })
    # also list undeclared but present directories
    if ref_root.is_dir():
        declared_paths = {Path(r["path"]).resolve() for r in out if r["path"]}
        for child in sorted(ref_root.iterdir()):
            if child.is_dir() and child.resolve() not in declared_paths:
                out.append({
                    "name": child.name,
                    "repo": None,
                    "license": None,
                    "path": str(child.resolve()),
                    "present": True,
                    "undeclared": True,
                })
    return out


def collect_patterns_skills(project_dir: Path) -> list[dict[str, str]]:
    out = []
    skills_dir = project_dir / ".claude" / "skills"
    if not skills_dir.is_dir():
        return out
    for child in sorted(skills_dir.iterdir()):
        if not child.is_dir() or not child.name.endswith("-patterns"):
            continue
        skill_md = child / "SKILL.md"
        if not skill_md.is_file():
            continue
        # parse minimal frontmatter
        text = skill_md.read_text(encoding="utf-8", errors="replace")
        description = ""
        if text.startswith("---"):
            try:
                _, fm, _ = text.split("---", 2)
                fm_data = yaml.safe_load(fm) or {}
                description = fm_data.get("description", "")
            except ValueError:
                pass
        out.append({
            "name": child.name,
            "description": description,
            "path": str(skill_md.resolve()),
        })
    return out


def collect_knowledge_base(project_dir: Path) -> dict[str, str]:
    kb_root = project_dir / ".claude" / "knowledge-base"
    canonical = ["plans", "discoveries", "implementations", "reviews", "audits", "adrs", "dogfood", "references", "tools"]
    out: dict[str, str] = {}
    for name in canonical:
        path = kb_root / name
        if path.is_dir():
            out[name] = str(path.resolve())
    return out


def build_context(slug: Optional[str], validate_only: bool) -> LoadedContext:
    engine_dir = resolve_engine_dir()
    project_dir = resolve_project_dir()

    project, p_errs = load_project(project_dir, engine_dir)
    if p_errs:
        raise SystemExit_with(code=EXIT_PROJECT_YAML, msg=f"project.yaml errors: {p_errs}")

    language = (project.get("stack") or {}).get("language")
    if not language:
        raise SystemExit_with(code=EXIT_PROJECT_YAML, msg="project.yaml: stack.language is required")

    adapter, a_errs = load_adapter(language, engine_dir)
    if a_errs:
        raise SystemExit_with(code=EXIT_ADAPTER, msg=f"adapter '{language}' errors: {a_errs}")

    framework = (project.get("stack") or {}).get("framework")
    stack, s_warnings = load_stack(framework, engine_dir)

    overrides = (project.get("stack") or {}).get("language_overrides")
    adapter_effective = apply_overrides(adapter, overrides)

    ctx = LoadedContext(
        engine_dir=str(engine_dir),
        project_dir=str(project_dir),
        slug=slug,
        project=project,
        adapter=adapter_effective,
        stack=stack,
    )
    ctx.warnings.extend(s_warnings)
    if validate_only:
        return ctx

    ctx.rules = collect_rules(engine_dir, project_dir)
    ctx.references = collect_references(project, project_dir)
    ctx.patterns_skills = collect_patterns_skills(project_dir)
    ctx.knowledge_base = collect_knowledge_base(project_dir)
    return ctx


def SystemExit_with(code: int, msg: str) -> SystemExit:
    print(f"ERROR: {msg}", file=sys.stderr)
    return SystemExit(code)


def main() -> int:
    parser = argparse.ArgumentParser(description="Load cycles-engine runtime context.")
    parser.add_argument("--slug", default=None, help="Optional active topic slug for the invocation")
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of human-readable summary")
    parser.add_argument("--validate-only", action="store_true", help="Validate project.yaml + adapter; skip context collection")
    args = parser.parse_args()

    try:
        ctx = build_context(args.slug, args.validate_only)
    except SystemExit:
        raise
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return EXIT_ENGINE_DIR
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return EXIT_GENERIC

    if args.json:
        json.dump(asdict(ctx), sys.stdout, indent=2, default=str)
        sys.stdout.write("\n")
    else:
        print(f"engine_dir:       {ctx.engine_dir}")
        print(f"project_dir:      {ctx.project_dir}")
        print(f"project.name:     {ctx.project.get('project', {}).get('name')}")
        print(f"language:         {ctx.adapter.get('language')}")
        print(f"stack:            {ctx.stack.get('framework') if ctx.stack else '(none)'}")
        print(f"rules loaded:     {len(ctx.rules)}")
        print(f"references:       {len(ctx.references)}")
        print(f"patterns skills:  {len(ctx.patterns_skills)}")
        print(f"knowledge_base:   {list(ctx.knowledge_base.keys())}")
        if ctx.warnings:
            print("warnings:")
            for w in ctx.warnings:
                print(f"  - {w}")

    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
