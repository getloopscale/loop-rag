"""Unit tests for df_invoke.invoke() — subprocess wrapper for /dogfood-run.

Tests use mocked subprocess.run to avoid actually booting the runner. The
runner itself is exercised end-to-end by Integration Validation (Final
Phase of the dogfood-run-skill plan).

Per dogfood-run-golden-rule § 4 WARN-only invariant:
  - df_invoke returns dict on PASS verdict (caller maps to status PASS)
  - df_invoke returns dict on any other verdict (caller maps to status WARN)
  - df_invoke returns None on graceful degradation (caller maps to SKIP)
  - df_invoke NEVER raises
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

# Make the script importable
_THIS = Path(__file__).resolve()
sys.path.insert(0, str(_THIS.parent.parent / "scripts"))

import df_invoke  # type: ignore[import-not-found]


def _fake_completed(stdout: str = "", returncode: int = 0) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=stdout, stderr="")


def _stdout_with_verdict(verdict_obj: dict, prefix: str = "", suffix: str = "") -> str:
    payload = json.dumps(verdict_obj)
    return f"{prefix}=== DOGFOOD-RUN VERDICT ===\n{payload}\n=== END VERDICT ==={suffix}"


def _fake_repo_root(tmp_path: Path) -> Path:
    """Create a fake repo layout with packages/api/dogfood/runner.ts present."""
    runner = tmp_path / "packages" / "api" / "dogfood" / "runner.ts"
    runner.parent.mkdir(parents=True, exist_ok=True)
    runner.write_text("// fake runner stub for tests")
    return tmp_path


def test_invoke_returns_pass_verdict_on_success(tmp_path):
    """Happy path — runner emits DOGFOOD_PASS verdict; helper parses it."""
    repo_root = _fake_repo_root(tmp_path)
    verdict = {
        "verdict": "DOGFOOD_PASS",
        "score_cap": 100,
        "hard_caps_triggered": [],
        "scenarios_run": 1,
        "regression_count": 0,
    }
    fake_stdout = _stdout_with_verdict(verdict, prefix="pnpm noise\n", suffix="\nmore noise")

    with patch("df_invoke.subprocess.run", return_value=_fake_completed(fake_stdout, 0)):
        result = df_invoke.invoke("test-slug", repo_root)

    assert result is not None
    assert result["verdict"] == "DOGFOOD_PASS"
    assert result["scenarios_run"] == 1


def test_invoke_returns_blocked_verdict_when_runner_signals_block(tmp_path):
    """DOGFOOD_BLOCKED verdict is parsed as a regular dict — not None.

    Helps the consumer (check_dogfood_run in run_validation.py) distinguish
    'precondition absent' from 'runner crashed'.
    """
    repo_root = _fake_repo_root(tmp_path)
    verdict = {
        "verdict": "DOGFOOD_BLOCKED",
        "score_cap": 0,
        "hard_caps_triggered": ["dogfood_run_openai_key_missing"],
        "scenarios_run": 0,
        "regression_count": 0,
    }
    fake_stdout = _stdout_with_verdict(verdict)

    with patch("df_invoke.subprocess.run", return_value=_fake_completed(fake_stdout, 0)):
        result = df_invoke.invoke("test-slug", repo_root)

    assert result is not None
    assert result["verdict"] == "DOGFOOD_BLOCKED"
    assert "dogfood_run_openai_key_missing" in result["hard_caps_triggered"]


def test_invoke_returns_none_when_runner_file_missing(tmp_path):
    """No runner.ts → return None (NOT raise). Caller maps to SKIP."""
    # tmp_path has NO runner — packages/api/dogfood/runner.ts absent
    result = df_invoke.invoke("test-slug", tmp_path)
    assert result is None


def test_invoke_returns_none_on_runner_crash_nonzero_exit(tmp_path):
    """Non-zero exit = runner ITSELF crashed (NOT a scenario regression).

    Per WARN-only invariant: the runner contractually exits 0; non-zero
    means infrastructure crashed. Treat as SKIP.
    """
    repo_root = _fake_repo_root(tmp_path)
    with patch("df_invoke.subprocess.run", return_value=_fake_completed("partial output", 137)):
        result = df_invoke.invoke("test-slug", repo_root)
    assert result is None


def test_invoke_returns_none_on_missing_verdict_markers(tmp_path):
    """No verdict markers in stdout → can't parse → None."""
    repo_root = _fake_repo_root(tmp_path)
    fake_stdout = "pnpm warning: some message\nbuild completed\n"
    with patch("df_invoke.subprocess.run", return_value=_fake_completed(fake_stdout, 0)):
        result = df_invoke.invoke("test-slug", repo_root)
    assert result is None


def test_invoke_returns_none_on_malformed_verdict_json(tmp_path):
    """Markers present but JSON inside is garbage → None."""
    repo_root = _fake_repo_root(tmp_path)
    fake_stdout = "=== DOGFOOD-RUN VERDICT ===\nnot json {{{\n=== END VERDICT ==="
    with patch("df_invoke.subprocess.run", return_value=_fake_completed(fake_stdout, 0)):
        result = df_invoke.invoke("test-slug", repo_root)
    assert result is None


def test_invoke_returns_none_on_timeout(tmp_path):
    """Subprocess timeout → return None (NEVER raise)."""
    repo_root = _fake_repo_root(tmp_path)
    with patch(
        "df_invoke.subprocess.run",
        side_effect=subprocess.TimeoutExpired(cmd=["pnpm"], timeout=600),
    ):
        result = df_invoke.invoke("test-slug", repo_root)
    assert result is None


def test_invoke_returns_none_on_filenotfound(tmp_path):
    """pnpm binary not installed → FileNotFoundError → None (NEVER raise)."""
    repo_root = _fake_repo_root(tmp_path)
    with patch("df_invoke.subprocess.run", side_effect=FileNotFoundError("pnpm")):
        result = df_invoke.invoke("test-slug", repo_root)
    assert result is None


def test_invoke_forwards_slice_slug_via_env(tmp_path):
    """plan_slug propagated as SLICE_SLUG env var to the runner subprocess."""
    repo_root = _fake_repo_root(tmp_path)
    captured = {}

    def fake_run(cmd, **kwargs):
        captured["env"] = kwargs.get("env", {})
        captured["cwd"] = kwargs.get("cwd")
        return _fake_completed(_stdout_with_verdict({"verdict": "DOGFOOD_PASS"}), 0)

    with patch("df_invoke.subprocess.run", side_effect=fake_run):
        df_invoke.invoke("my-test-slice", repo_root)

    assert captured["env"].get("SLICE_SLUG") == "my-test-slice"
    assert captured["cwd"] == str(repo_root)


def test_invoke_returns_regression_verdict_as_dict_not_none(tmp_path):
    """DOGFOOD_REGRESSION is the recoverable lane — parsed as dict for
    the consumer to render as WARN (per golden rule § 4)."""
    repo_root = _fake_repo_root(tmp_path)
    verdict = {
        "verdict": "DOGFOOD_REGRESSION",
        "score_cap": 49,
        "hard_caps_triggered": ["dogfood_run_scenario_regression"],
        "scenarios_run": 3,
        "regression_count": 1,
    }
    with patch(
        "df_invoke.subprocess.run",
        return_value=_fake_completed(_stdout_with_verdict(verdict), 0),
    ):
        result = df_invoke.invoke("test-slug", repo_root)

    assert result is not None
    assert result["verdict"] == "DOGFOOD_REGRESSION"
    assert result["regression_count"] == 1
