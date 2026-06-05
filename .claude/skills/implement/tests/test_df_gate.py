"""T4.3 — /dogfood-run gate inside run_validation.py (dogfood-run-golden-rule § 4).

Mirrors the shape of test_cq_gate.py but locks the DIFFERENT invariant
that distinguishes dogfood-run from code-quality:

  WARN-ONLY: dogfood-run NEVER returns status FAIL, regardless of verdict.
  Any code path that does is a violation of dogfood-run-golden-rule § 4
  and requires an ADR + project-owner sign-off to change.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).parent.parent / "scripts" / "run_validation.py"


def _run(slug: str, project_root: Path, extra: list[str] | None = None) -> tuple[int, dict]:
    cmd = [
        sys.executable,
        str(SCRIPT),
        slug,
        "--project-root",
        str(project_root),
        "--no-write-report",
    ]
    if extra:
        cmd.extend(extra)
    result = subprocess.run(cmd, capture_output=True, text=True)
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError:
        data = {"raw": result.stdout, "stderr": result.stderr}
    return result.returncode, data


def _find_df_check(data: dict) -> dict | None:
    for c in data.get("checks", []):
        if c.get("name") == "dogfood_run":
            return c
    return None


def _install_fake_df_runner(project_root: Path, *, verdict: str, score_cap: int, hard_caps: list[str] | None = None, regression_count: int = 0) -> None:
    """Plant a fake packages/api/dogfood/ + pnpm dogfood-run script that
    prints a pre-baked verdict block between markers. Avoids shell quoting
    woes by emitting the JSON via cat from a sibling file."""
    runner_path = project_root / "packages" / "api" / "dogfood" / "runner.ts"
    runner_path.parent.mkdir(parents=True, exist_ok=True)
    runner_path.write_text("// fake — pnpm script uses cat, not node\n")

    # Write the verdict body + markers to a file the script will `cat`.
    body = {
        "verdict": verdict,
        "score_cap": score_cap,
        "hard_caps_triggered": hard_caps or [],
        "scenarios_run": 1,
        "regression_count": regression_count,
    }
    fake_out = project_root / "packages" / "api" / "dogfood" / ".fake-verdict.txt"
    fake_out.write_text(
        f"=== DOGFOOD-RUN VERDICT ===\n{json.dumps(body)}\n=== END VERDICT ===\n",
        encoding="utf-8",
    )

    pkg_dir = project_root / "packages" / "api"
    # Script uses relative path from packages/api/ (pnpm sets cwd here).
    pkg_json = {
        "name": "@usetheo/rag-api",
        "version": "0.0.0",
        "private": True,
        "scripts": {"dogfood-run": "cat dogfood/.fake-verdict.txt"},
    }
    (pkg_dir / "package.json").write_text(json.dumps(pkg_json), encoding="utf-8")

    # Workspace markers so `pnpm --filter @usetheo/rag-api` resolves.
    (project_root / "package.json").write_text(json.dumps({"name": "root", "private": True}), encoding="utf-8")
    (project_root / "pnpm-workspace.yaml").write_text("packages:\n  - 'packages/*'\n", encoding="utf-8")


def test_no_dogfood_run_flag_skips_check(fake_project: Path) -> None:
    """--no-dogfood-run flag must skip the gate entirely."""
    rc, data = _run("test-slug", fake_project, extra=["--no-dogfood-run"])
    df = _find_df_check(data)
    assert df is not None
    assert df["status"] == "SKIP"
    assert "no-dogfood-run" in (df.get("reason") or "").lower() or "flag" in (df.get("reason") or "")


def test_validation_gracefully_skips_when_runner_missing(fake_project: Path) -> None:
    """When runner.ts is absent, df_invoke returns None → check returns SKIP.
    Critically: this must NEVER cause overall=FAIL — pre-condition absence
    is operator-fixable infrastructure, not a code defect."""
    rc, data = _run("test-slug", fake_project)
    df = _find_df_check(data)
    assert df is not None
    assert df["status"] == "SKIP"
    # No matter what other checks say, dogfood-run MUST NOT have caused FAIL
    assert rc in (0,), f"dogfood-run absence should never block; rc={rc}"


def test_warn_only_invariant_regression_does_not_fail(fake_project: Path) -> None:
    """DOGFOOD_REGRESSION verdict MUST map to status WARN, NEVER FAIL.

    This is the LOCKED invariant of dogfood-run-golden-rule § 4 — the
    HARD gate is /code-quality; doubling-up gates on LLM/scenario
    flakiness would block legitimate /implement cycles on transient
    regressions.
    """
    _install_fake_df_runner(
        fake_project,
        verdict="DOGFOOD_REGRESSION",
        score_cap=49,
        hard_caps=["dogfood_run_scenario_regression"],
        regression_count=1,
    )
    rc, data = _run("test-slug", fake_project)
    df = _find_df_check(data)
    assert df is not None
    assert df["verdict"] == "DOGFOOD_REGRESSION"
    # CRITICAL: status MUST be WARN (NEVER FAIL) — golden rule § 4 invariant
    assert df["status"] == "WARN", f"WARN-only invariant violated: status={df['status']}"
    # And overall_status MUST NOT be FAIL on dogfood-run grounds alone
    fails_from_df = [c for c in data["checks"] if c.get("status") == "FAIL" and c.get("name") == "dogfood_run"]
    assert len(fails_from_df) == 0


def test_warn_only_invariant_blocked_does_not_fail(fake_project: Path) -> None:
    """DOGFOOD_BLOCKED verdict MUST map to status WARN, NEVER FAIL.

    Pre-condition absence (no OPENAI_API_KEY, Postgres down, OpenAI 429)
    is operator-fixable infrastructure — NEVER a reason to block
    IMPLEMENTATION_COMPLETE.
    """
    _install_fake_df_runner(
        fake_project,
        verdict="DOGFOOD_BLOCKED",
        score_cap=0,
        hard_caps=["dogfood_run_openai_key_missing"],
        regression_count=0,
    )
    rc, data = _run("test-slug", fake_project)
    df = _find_df_check(data)
    assert df is not None
    assert df["verdict"] == "DOGFOOD_BLOCKED"
    assert df["status"] == "WARN", f"WARN-only invariant violated: status={df['status']}"


def test_pass_verdict_returns_pass_status(fake_project: Path) -> None:
    """DOGFOOD_PASS is the ONLY verdict that maps to status PASS."""
    _install_fake_df_runner(
        fake_project,
        verdict="DOGFOOD_PASS",
        score_cap=100,
        hard_caps=[],
        regression_count=0,
    )
    rc, data = _run("test-slug", fake_project)
    df = _find_df_check(data)
    assert df is not None
    assert df["verdict"] == "DOGFOOD_PASS"
    assert df["status"] == "PASS"


def test_warn_count_visible_in_summary_ec1(fake_project: Path) -> None:
    """EC-1 absorbed: WARN status MUST be counted in report['summary'].

    Before EC-1, the aggregator only counted PASS/FAIL/SKIP/N_A — WARN
    was silently dropped, defeating the visibility purpose of the gate.
    """
    _install_fake_df_runner(
        fake_project,
        verdict="DOGFOOD_REGRESSION",
        score_cap=49,
        hard_caps=["dogfood_run_scenario_regression"],
        regression_count=1,
    )
    rc, data = _run("test-slug", fake_project)
    summary = data.get("summary", {})
    assert "warn" in summary, f"summary must include 'warn' count post-EC-1; got keys: {list(summary.keys())}"
    assert summary["warn"] >= 1, f"expected warn count >= 1 (regression should be WARN); got {summary['warn']}"
