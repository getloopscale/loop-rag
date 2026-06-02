"""Dogfood Evolution presence + well-formedness check.

Soft cap detector for `/plan-confidence`:
    `missing_dogfood_evolution` — cap at 89 when the plan's
    `## Dogfood Evolution` section is missing, incomplete, or contains
    rejected anti-patterns (placeholder validation_command,
    qualitative target_value).

Returns DogfoodEvolutionReport. Wired into run_structural.py — when
`soft_cap_should_trigger=True`, the final score is capped at 89 and the
identifier `soft_floor_missing_dogfood_evolution` is added to
`hard_caps_triggered`.

The detector lives in /plan-confidence to catch issues at plan time, BEFORE
the slice runs. The `/dogfood-validate` skill (invoked between /implement
and /review) is the runtime gate; this detector is the static gate.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

_SECTION_RE = re.compile(r"^##\s+Dogfood\s+Evolution\s*$", re.MULTILINE)
_NEXT_LEVEL2_RE = re.compile(r"^##\s+\S", re.MULTILINE)
_FIELD_RE = re.compile(
    r"^[-*]\s*\*\*([\w_]+)\*\*\s*:\s*(.+?)\s*$",
    re.MULTILINE,
)

REQUIRED_FIELDS = (
    "metric_name",
    "target_value",
    "validation_command",
    "evidence_path",
    "severity",
)

PLACEHOLDER_COMMANDS = (
    "echo passed",
    'echo "passed"',
    "echo 'passed'",
    "true",
    "exit 0",
    "echo ok",
    'echo "ok"',
    "echo todo",
    "echo tbd",
    "/bin/true",
    ":",
    "tbd",
)

QUALITATIVE_TARGETS = (
    "good",
    "fast",
    "clean",
    "better",
    "ok",
    "fine",
    "nice",
    "improved",
)

ALLOWED_SEVERITY = {"blocking", "advisory"}


@dataclass(frozen=True)
class DogfoodEvolutionReport:
    """Static check of the `## Dogfood Evolution` section."""

    section_present: bool
    has_opt_out: bool
    fields_present: tuple[str, ...] = field(default_factory=tuple)
    fields_missing: tuple[str, ...] = field(default_factory=tuple)
    issues: tuple[str, ...] = field(default_factory=tuple)
    soft_cap_should_trigger: bool = True
    summary: str = ""


def _split_section(text: str) -> str | None:
    m = _SECTION_RE.search(text)
    if not m:
        return None
    body_start = m.end()
    nxt = _NEXT_LEVEL2_RE.search(text[body_start:])
    body_end = body_start + nxt.start() if nxt else len(text)
    return text[body_start:body_end]


def _parse_fields(body: str) -> dict[str, str]:
    return {m.group(1).strip(): m.group(2).strip() for m in _FIELD_RE.finditer(body)}


def _is_placeholder_command(cmd: str) -> bool:
    stripped = cmd.strip().lower()
    if not stripped or stripped.startswith("# "):
        return True
    if stripped in PLACEHOLDER_COMMANDS:
        return True
    return False


def _is_qualitative_target(target: str) -> bool:
    return target.strip().lower() in QUALITATIVE_TARGETS


def check_dogfood_evolution(plan_path: Path) -> DogfoodEvolutionReport:
    """Inspect the plan's `## Dogfood Evolution` section.

    Verdict logic:
      - Section absent           → soft_cap_should_trigger=True
      - opt_out declared         → soft_cap_should_trigger=False (logged, not penalised)
      - All required fields + no anti-pattern issues → soft_cap_should_trigger=False
      - Anything else            → soft_cap_should_trigger=True
    """
    if not plan_path.is_file():
        return DogfoodEvolutionReport(
            section_present=False,
            has_opt_out=False,
            soft_cap_should_trigger=True,
            summary=f"plan not found: {plan_path}",
        )

    text = plan_path.read_text(encoding="utf-8", errors="replace")
    body = _split_section(text)
    if body is None:
        return DogfoodEvolutionReport(
            section_present=False,
            has_opt_out=False,
            fields_missing=REQUIRED_FIELDS,
            soft_cap_should_trigger=True,
            summary="no `## Dogfood Evolution` section",
        )

    fields = _parse_fields(body)
    has_opt_out = "opt_out" in fields and fields["opt_out"].strip() not in ("", "tbd", "<rationale>")

    if has_opt_out:
        return DogfoodEvolutionReport(
            section_present=True,
            has_opt_out=True,
            fields_present=tuple(sorted(fields.keys())),
            soft_cap_should_trigger=False,
            summary=f"explicit opt_out: {fields['opt_out']}",
        )

    issues: list[str] = []
    fields_present = tuple(sorted(k for k in REQUIRED_FIELDS if k in fields))
    fields_missing = tuple(k for k in REQUIRED_FIELDS if k not in fields)

    if fields_missing:
        issues.append(f"missing required fields: {list(fields_missing)}")

    severity = fields.get("severity", "").strip().lower()
    if severity and severity not in ALLOWED_SEVERITY:
        issues.append(
            f"severity must be one of {sorted(ALLOWED_SEVERITY)}; got {severity!r}"
        )

    cmd = fields.get("validation_command", "")
    if cmd and _is_placeholder_command(cmd):
        issues.append(f"validation_command is a placeholder ({cmd!r})")

    target = fields.get("target_value", "")
    if target and _is_qualitative_target(target):
        issues.append(f"target_value is qualitative ({target!r})")

    metric = fields.get("metric_name", "")
    if metric and metric.lower() in {"tbd", "todo", "<metric>"}:
        issues.append(f"metric_name is a placeholder ({metric!r})")

    evidence = fields.get("evidence_path", "")
    if evidence and evidence.lower() in {"tbd", "todo", "<path>", "stdout"}:
        issues.append(f"evidence_path is a placeholder or stdout ({evidence!r})")

    soft_cap_should_trigger = bool(issues)
    if soft_cap_should_trigger:
        summary = "; ".join(issues)
    else:
        summary = "section present with all required fields + measurable target"

    return DogfoodEvolutionReport(
        section_present=True,
        has_opt_out=False,
        fields_present=fields_present,
        fields_missing=fields_missing,
        issues=tuple(issues),
        soft_cap_should_trigger=soft_cap_should_trigger,
        summary=summary,
    )
