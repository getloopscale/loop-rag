"""Tests for check_progress_schema — fail-fast validation of the checkpoint."""
from __future__ import annotations

import json
from pathlib import Path

from check_progress_schema import check_progress_schema, validate_progress


def _write(tmp_path: Path, data) -> Path:
    p = tmp_path / ".progress-foo.json"
    p.write_text(json.dumps(data), encoding="utf-8")
    return p


def test_valid_checkpoint_passes(tmp_path: Path) -> None:
    p = _write(tmp_path, {
        "slug": "foo",
        "tasks": [
            {"id": "T1.1", "phase": "1", "status": "committed",
             "files": ["src/foo.py"], "commit_sha": "abc123",
             "wiring": {"a": "pass", "b": "pass", "c": "n/a"}},
        ],
    })
    report = check_progress_schema(p)
    assert report.status == "PASS"
    assert report.task_count == 1


def test_missing_file_is_skip(tmp_path: Path) -> None:
    report = check_progress_schema(tmp_path / "nope.json")
    assert report.status == "SKIP"
    assert report.exists is False


def test_malformed_json_is_blocker(tmp_path: Path) -> None:
    p = tmp_path / ".progress-foo.json"
    p.write_text("{ not json", encoding="utf-8")
    report = check_progress_schema(p)
    assert report.status == "FAIL"
    assert "progress_malformed_json" in [f.code for f in report.findings]


def test_bare_object_without_tasks_envelope_fails(tmp_path: Path) -> None:
    """GAP found in review: the prompt example wrote a bare task object; gates read
    data['tasks']. A bare object has no consumable tasks."""
    p = _write(tmp_path, {"task_id": "T1.1", "status": "committed"})
    report = check_progress_schema(p)
    assert report.status == "FAIL"
    assert "progress_missing_tasks" in [f.code for f in report.findings]


def test_task_id_key_instead_of_id_is_flagged(tmp_path: Path) -> None:
    p = _write(tmp_path, {"tasks": [{"task_id": "T1.1", "phase": "1", "status": "committed"}]})
    findings = validate_progress(json.loads(p.read_text()))
    codes = [f.code for f in findings]
    assert "task_uses_task_id_key" in codes


def test_task_missing_phase_is_flagged(tmp_path: Path) -> None:
    p = _write(tmp_path, {"tasks": [{"id": "T1.1", "status": "committed"}]})
    findings = validate_progress(json.loads(p.read_text()))
    assert "task_missing_phase" in [f.code for f in findings]


def test_invalid_status_is_flagged(tmp_path: Path) -> None:
    findings = validate_progress({"tasks": [{"id": "T1.1", "phase": "1", "status": "donezo"}]})
    assert "task_invalid_status" in [f.code for f in findings]


def test_committed_without_sha_is_flagged(tmp_path: Path) -> None:
    findings = validate_progress({"tasks": [{"id": "T1.1", "phase": "1", "status": "committed"}]})
    assert "committed_without_sha" in [f.code for f in findings]


def test_blocked_without_reason_is_flagged(tmp_path: Path) -> None:
    findings = validate_progress({"tasks": [{"id": "T1.1", "phase": "1", "status": "blocked"}]})
    assert "blocked_without_reason" in [f.code for f in findings]


def test_tasks_not_a_list_fails(tmp_path: Path) -> None:
    findings = validate_progress({"tasks": {"id": "T1.1"}})
    assert "tasks_not_array" in [f.code for f in findings]


def test_wiring_a_accepts_n_a_for_a_task_with_no_production_symbol() -> None:
    """Pillar (a) asks 'does the new production symbol have a caller?'. A task that
    ships ONLY an ADR, only a test file, or only a deletion creates no production
    symbol, so the question does not apply.

    v9-M1 surfaced this: T1.2 (one ADR markdown), T3.1 (one integration test) and
    T3.2 (delete an orphaned smoke.sh) all had to answer. `pass` would claim a caller
    that does not exist and `defer` would promise wiring that will never come — both
    are lies. `n/a` was the honest answer, and the enum rejected it, so the checkpoint
    was penalised for being truthful.

    Widening the enum does NOT weaken the non-negotiable: run_validation re-derives
    the symbols from the committed diffs and re-runs check_wiring per symbol, so the
    self-reported field is an audited claim, never the gate's evidence.
    """
    findings = validate_progress({"tasks": [
        {"id": "T1.2", "phase": "1", "status": "committed", "commit_sha": "8565ff42",
         "files": [".claude/knowledge-base/adrs/0008-boot-refuses-without-postgres.md"],
         "wiring": {"a": "n/a", "b": "n/a", "c": "n/a"}},
    ]})
    assert [f.code for f in findings] == []


def test_wiring_a_still_rejects_a_value_outside_the_vocabulary() -> None:
    """Complement to the case above — widening to `n/a` must not turn the pillar-(a)
    field into a free-text escape hatch."""
    findings = validate_progress({"tasks": [
        {"id": "T1.1", "phase": "1", "status": "committed", "commit_sha": "abc123",
         "wiring": {"a": "probably", "b": "pass", "c": "n/a"}},
    ]})
    assert "wiring_invalid_value" in [f.code for f in findings]
