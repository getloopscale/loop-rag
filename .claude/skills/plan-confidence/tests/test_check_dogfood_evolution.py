"""Tests for check_dogfood_evolution detector (Phase 2.8 wiring)."""
from __future__ import annotations

import sys
import textwrap
from pathlib import Path

import pytest

SKILL_ROOT = Path(__file__).parent.parent
SCRIPTS_DIR = SKILL_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from check_dogfood_evolution import check_dogfood_evolution  # noqa: E402


def _write_plan(tmp_path: Path, dogfood_body: str | None) -> Path:
    plan = tmp_path / "test-plan.md"
    body = "# Plan: x\n\n## Goal\n\nGoal.\n\n"
    if dogfood_body is not None:
        body += "## Dogfood Evolution\n\n" + textwrap.dedent(dogfood_body).strip() + "\n\n"
    body += "## Context\n\nContext.\n"
    plan.write_text(body, encoding="utf-8")
    return plan


# --- positive paths -------------------------------------------------------

def test_well_formed_section_no_trigger(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: recall_at_5
        - **target_value**: >= 0.85
        - **validation_command**: pytest tests/integration/test_recall.py --json
        - **evidence_path**: dogfood-evidence.json
        - **severity**: blocking
    """)
    r = check_dogfood_evolution(plan)
    assert r.section_present is True
    assert r.soft_cap_should_trigger is False
    assert set(r.fields_present) == {"metric_name", "target_value", "validation_command", "evidence_path", "severity"}
    assert r.fields_missing == ()
    assert r.issues == ()


def test_advisory_severity_also_ok(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: p99_latency_ms
        - **target_value**: <= 50
        - **validation_command**: ./scripts/bench.sh
        - **evidence_path**: bench.json
        - **severity**: advisory
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is False


def test_explicit_opt_out_bypasses_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **opt_out**: bootstrap slice builds the metric infra itself
        - **metric_name**: tbd
        - **target_value**: tbd
        - **validation_command**: tbd
        - **evidence_path**: tbd
        - **severity**: advisory
    """)
    r = check_dogfood_evolution(plan)
    assert r.has_opt_out is True
    assert r.soft_cap_should_trigger is False


# --- soft cap triggers ----------------------------------------------------

def test_no_section_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, dogfood_body=None)
    r = check_dogfood_evolution(plan)
    assert r.section_present is False
    assert r.soft_cap_should_trigger is True
    assert set(r.fields_missing) == set(("metric_name", "target_value", "validation_command", "evidence_path", "severity"))


def test_placeholder_command_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: x
        - **target_value**: >= 1
        - **validation_command**: echo passed
        - **evidence_path**: evidence.json
        - **severity**: blocking
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is True
    assert any("placeholder" in i for i in r.issues)


def test_qualitative_target_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: ux
        - **target_value**: good
        - **validation_command**: pytest tests/
        - **evidence_path**: ev.json
        - **severity**: blocking
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is True
    assert any("qualitative" in i for i in r.issues)


def test_invalid_severity_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: x
        - **target_value**: >= 1
        - **validation_command**: pytest tests/
        - **evidence_path**: ev.json
        - **severity**: critical
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is True
    assert any("severity" in i for i in r.issues)


def test_missing_required_fields_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: x
        - **target_value**: >= 1
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is True
    assert "validation_command" in r.fields_missing
    assert "evidence_path" in r.fields_missing
    assert "severity" in r.fields_missing


def test_metric_name_placeholder_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: TBD
        - **target_value**: >= 1
        - **validation_command**: pytest tests/
        - **evidence_path**: ev.json
        - **severity**: blocking
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is True
    assert any("metric_name" in i for i in r.issues)


def test_evidence_stdout_triggers_cap(tmp_path: Path) -> None:
    plan = _write_plan(tmp_path, """
        - **metric_name**: x
        - **target_value**: >= 1
        - **validation_command**: pytest tests/
        - **evidence_path**: stdout
        - **severity**: blocking
    """)
    r = check_dogfood_evolution(plan)
    assert r.soft_cap_should_trigger is True
    assert any("evidence_path" in i for i in r.issues)


# --- integration with run_structural --------------------------------------

def test_integration_with_run_structural_caps_at_89(tmp_path: Path) -> None:
    """A plan missing `## Dogfood Evolution` is capped at 89 by run_structural."""
    from run_structural import run_structural

    # Build a plan that would otherwise score high — but missing dogfood section.
    plan = tmp_path / "high-score-plan.md"
    plan.write_text(textwrap.dedent("""
        # Plan: high-score (no dogfood section)

        ## Goal
        Ship X with metric M observed at value V.

        ## Context
        Context.

        ## Objective
        Done = M >= V.

        ## ADRs

        ### D1 — Use stdlib only
        - **Decision:** stdlib.
        - **Rationale:** Alternativas: pydantic (rejeitada); regex (rejeitada).
        - **Consequences:** simple.

        ## Phase 1: Setup

        ### T1.1 — Setup
        - **Files:** src/setup.py
        - **TDD:** RED test_setup_fails GREEN test_setup_passes

        ## Coverage Matrix
        | # | Gap | Task(s) | Resolution |
        |---|---|---|---|
        | 1 | setup | T1.1 | done |

        ## Global Definition of Done
        - [x] lint pass per architecture.md
        - [x] file size ≤ 500 LoC
        - [x] testing per testing.md
    """).strip(), encoding="utf-8")

    report = run_structural(plan)
    assert report.final_score_after_caps <= 89.0
    assert "soft_floor_missing_dogfood_evolution" in report.hard_caps_triggered
    assert report.verdict in ("SHIPPABLE_WITH_CAVEATS", "NON_SHIPPABLE", "INVALID")
