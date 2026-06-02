#!/usr/bin/env python3
"""
orchestrate_loop.py — Runtime for cycles-engine ↔ loop-* plugin bridges (D4).

cycle-review consults this script once per declared loop in
project.yaml.cycles.review.loops. For each plugin id, the script:

  1. Loads the bridge contract at adapters/loop_bridges/<plugin_id>.yaml.
  2. Evaluates invoke_when.conditions against (project, plan, runtime_context).
  3. Enforces required invariants (e.g., loop-deep-pentest authorization).
  4. Resolves ${...} substitutions in inputs + outputs_to.artifacts_path.
  5. Emits an invocation plan as JSON on stdout.

cycle-review reads the JSON and executes:
    Skill(skill=invocation.skill, args=invocation.args)

then writes the loop output to invocation.artifacts_path and merges findings
into the consolidated cycle-review report per invocation.merge_strategy.

Exit codes:
    0 — invocation plan emitted (loop should run)
    3 — bridge declared invoke_when condition is FALSE (skip this loop)
    4 — required invariant failed (e.g., authorization missing for pentest)
    1 — generic error (parse / config / unknown plugin)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Optional

try:
    import yaml
except ImportError:
    print("ERROR: PyYAML required", file=sys.stderr)
    sys.exit(1)


def resolve_engine_dir() -> Path:
    env = os.environ.get("CYCLES_ENGINE_DIR")
    if env:
        p = Path(env).resolve()
        if (p / "adapters" / "loop_bridges").is_dir():
            return p
    project_env = os.environ.get("CLAUDE_PROJECT_DIR")
    if project_env:
        sub = Path(project_env).resolve() / ".claude" / "cycles-engine"
        if (sub / "adapters" / "loop_bridges").is_dir():
            return sub
    here = Path(__file__).resolve()
    candidate = here.parent.parent.parent
    if (candidate / "adapters" / "loop_bridges").is_dir():
        return candidate
    raise FileNotFoundError("cycles-engine directory not resolvable.")


# --- substitution ---------------------------------------------------------

_PLACEHOLDER_RE = re.compile(r"\$\{([^}]+)\}")


def _lookup(path: str, context: dict[str, Any]) -> Any:
    """Resolve a dotted path like 'project.stack.language' inside context."""
    cur: Any = context
    for segment in path.split("."):
        if isinstance(cur, dict):
            cur = cur.get(segment)
        else:
            return None
        if cur is None:
            return None
    return cur


_LONE_PLACEHOLDER_RE = re.compile(r"^\$\{([^}]+)\}$")


def resolve_substitutions(value: Any, context: dict[str, Any]) -> Any:
    """Recursively substitute ${...} placeholders.

    Special case: when a string is exactly "${path}" with nothing else around it
    AND the resolved value is a list / dict, return the value as-is (preserving
    its native type). Otherwise, stringified interpolation.
    """
    if isinstance(value, str):
        lone = _LONE_PLACEHOLDER_RE.match(value)
        if lone:
            resolved = _lookup(lone.group(1), context)
            if resolved is None:
                return value  # leave placeholder if unresolved
            return resolved

        def repl(m: re.Match) -> str:
            resolved = _lookup(m.group(1), context)
            if resolved is None:
                return m.group(0)
            if isinstance(resolved, (list, dict)):
                return json.dumps(resolved)
            return str(resolved)
        return _PLACEHOLDER_RE.sub(repl, value)
    if isinstance(value, list):
        return [resolve_substitutions(v, context) for v in value]
    if isinstance(value, dict):
        return {k: resolve_substitutions(v, context) for k, v in value.items()}
    return value


# --- condition evaluation -------------------------------------------------

_CONTAINS_RE = re.compile(r"^([\w.]+)\s+contains\s+['\"]([^'\"]+)['\"]$")
_EQ_RE = re.compile(r"^([\w.]+)\s*==\s*(true|false|['\"][^'\"]+['\"])$", re.IGNORECASE)


def evaluate_condition(expr: str, context: dict[str, Any]) -> Optional[bool]:
    """Evaluate a single condition expression.

    Supported patterns:
      "<dotted.path> contains '<value>'"   — list membership
      "<dotted.path> == true"              — boolean equality
      "<dotted.path> == false"
      "<dotted.path> == 'literal'"         — string equality

    Returns:
      True / False on match.
      None if the expression is unparseable (caller decides policy).
    """
    expr = expr.strip()

    m = _CONTAINS_RE.match(expr)
    if m:
        path, needle = m.group(1), m.group(2)
        value = _lookup(path, context)
        if isinstance(value, list):
            return needle in value
        return False

    m = _EQ_RE.match(expr)
    if m:
        path, rhs = m.group(1), m.group(2)
        actual = _lookup(path, context)
        if rhs.lower() == "true":
            return actual is True
        if rhs.lower() == "false":
            return actual is False
        return str(actual) == rhs.strip("'\"")

    return None


def evaluate_all(conditions: list[str], context: dict[str, Any]) -> tuple[bool, list[str]]:
    """All conditions must be True. Unparseable conditions are skipped with a warning."""
    warnings: list[str] = []
    for expr in conditions or []:
        result = evaluate_condition(expr, context)
        if result is None:
            warnings.append(f"unparseable condition: {expr!r}")
            continue
        if not result:
            return False, warnings
    return True, warnings


# --- invariant enforcement ------------------------------------------------

def enforce_invariants(plugin_id: str, context: dict[str, Any]) -> Optional[str]:
    """
    Plugin-specific invariants that gate execution.

    Returns:
      None if all invariants pass.
      A reason string if an invariant is violated (caller exits with code 4).
    """
    if plugin_id == "loop-deep-pentest":
        # Requires explicit user authorization recorded in project.yaml.
        artifact = _lookup("project.pentest.authorization_artifact", context)
        if not artifact:
            return (
                "loop-deep-pentest invariant: project.yaml must declare "
                "pentest.authorization_artifact (path to signed scope document) "
                "before active pentest can run."
            )
    return None


# --- bridge loading -------------------------------------------------------

def load_bridge(engine_dir: Path, plugin_id: str) -> dict:
    path = engine_dir / "adapters" / "loop_bridges" / f"{plugin_id}.yaml"
    if not path.is_file():
        raise FileNotFoundError(f"bridge not found: {path}")
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def load_yaml(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


# --- invocation building --------------------------------------------------

def build_invocation(
    bridge: dict,
    project: dict,
    plan: dict,
    *,
    slug: str,
    date: str,
    runtime_context: Optional[dict] = None,
) -> dict:
    """Compose the invocation plan that cycle-review will execute."""
    plugin_id = bridge.get("plugin_id")
    context = {
        "project": project,
        "plan": plan,
        "slug": slug,
        "date": date,
        "user_authorization_recorded": bool(
            _lookup("project.pentest.authorization_artifact", {"project": project})
        ),
    }
    # Make project.root resolvable for ${project.root} substitutions.
    context["project"] = dict(project)
    context["project"].setdefault("root", (runtime_context or {}).get("project_root", "."))
    if runtime_context:
        context.update(runtime_context)

    inputs = resolve_substitutions(bridge.get("inputs") or {}, context)
    artifacts_path = resolve_substitutions(
        (bridge.get("outputs_to") or {}).get("artifacts_path", ""),
        context,
    )

    invocation = {
        "plugin": plugin_id,
        "required_version": bridge.get("required_version"),
        # Plugin skill name convention used by Anthropic's loop-* plugins:
        # "<plugin-id>:<skill-name>". The entry-point skill matches the plugin id.
        "skill": f"{plugin_id}:{plugin_id}",
        "args": inputs,
        "artifacts_path": artifacts_path,
        "merge_strategy": (bridge.get("outputs_to") or {}).get("merge_strategy"),
        "findings_field": (bridge.get("outputs_to") or {}).get("findings_field"),
        "exit_on": bridge.get("exit_on") or {},
    }
    return invocation


# --- main -----------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="Orchestrate a cycles-engine loop bridge.")
    parser.add_argument("--plugin", required=True, help="Plugin id (e.g., loop-code-review)")
    parser.add_argument("--project-dir", required=True, help="Consumer project root")
    parser.add_argument("--slug", required=True, help="Active topic slug (plan/review)")
    parser.add_argument("--plan-yaml", default=None, help="Optional path to plan summary yaml")
    parser.add_argument("--phase", default=None, help="Current cycle-review phase id")
    parser.add_argument("--date", default=None, help="Date stamp (defaults to today ISO)")
    parser.add_argument("--strict-conditions", action="store_true",
                        help="Treat unparseable conditions as failures (default: skip with warning)")
    args = parser.parse_args()

    try:
        engine_dir = resolve_engine_dir()
        bridge = load_bridge(engine_dir, args.plugin)
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    project_yaml = Path(args.project_dir) / ".claude" / "project.yaml"
    if not project_yaml.is_file():
        print(f"ERROR: missing {project_yaml}", file=sys.stderr)
        return 1
    project = load_yaml(project_yaml)

    plan: dict = {}
    if args.plan_yaml:
        plan_path = Path(args.plan_yaml)
        if plan_path.is_file():
            plan = load_yaml(plan_path)

    date_str = args.date or dt.date.today().isoformat()

    # Build evaluation context (for conditions only)
    context = {
        "project": project,
        "plan": plan,
        "slug": args.slug,
        "date": date_str,
        "phase": args.phase,
        "user_authorization_recorded": bool(
            _lookup("project.pentest.authorization_artifact", {"project": project})
        ),
    }

    # 1) Conditions
    conditions = (bridge.get("invoke_when") or {}).get("conditions") or []
    ok, warnings = evaluate_all(conditions, context)

    if args.strict_conditions and warnings:
        for w in warnings:
            print(f"ERROR: {w}", file=sys.stderr)
        return 1

    if not ok:
        # Skip this loop — emit no plan
        skip_reason = "condition false: " + "; ".join(conditions) if conditions else "no conditions"
        print(json.dumps({
            "plugin": args.plugin,
            "decision": "skip",
            "reason": skip_reason,
            "warnings": warnings,
        }))
        return 3

    # 2) Invariants
    invariant = enforce_invariants(args.plugin, context)
    if invariant:
        print(json.dumps({
            "plugin": args.plugin,
            "decision": "refuse",
            "reason": invariant,
        }))
        return 4

    # 3) Build invocation
    runtime = {"phase": args.phase} if args.phase else {}
    runtime["project_root"] = str(Path(args.project_dir).resolve())
    invocation = build_invocation(
        bridge, project, plan,
        slug=args.slug, date=date_str,
        runtime_context=runtime,
    )
    invocation["decision"] = "invoke"
    if warnings:
        invocation["warnings"] = warnings

    json.dump(invocation, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
