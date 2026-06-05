"""Shared helper to invoke `/dogfood-run` as a subprocess.

Used by:
  - `.claude/skills/implement/scripts/run_validation.py` — surfaces dogfood-run
    verdict in the validation report as a WARN-only signal (per ADR
    `dogfood-run-golden-rule § 4` — NEVER blocks `IMPLEMENTATION_COMPLETE`).

The function returns the parsed JSON dict on success, or None on graceful
degradation (script missing, timeout, malformed output). Never raises —
callers MUST handle the None case.

WARN-only invariant (LOCKED per dogfood-run-golden-rule § 4):
  The runner ALWAYS exits 0. A non-zero exit code from the subprocess means
  the runner itself crashed (NOT that scenarios regressed). Verdicts other
  than DOGFOOD_PASS are signaled via the JSON between markers, never via
  exit code.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

_VERDICT_BEGIN = "=== DOGFOOD-RUN VERDICT ==="
_VERDICT_END = "=== END VERDICT ==="
_VERDICT_RE = re.compile(
    rf"{re.escape(_VERDICT_BEGIN)}\s*(?P<json>\{{.*?\}})\s*{re.escape(_VERDICT_END)}",
    re.DOTALL,
)


def invoke(plan_slug: str, repo_root: Path, *, timeout_s: int = 600, write_evidence: bool = True) -> dict | None:
    """Run `pnpm --filter @usetheo/rag-api dogfood-run` and parse verdict JSON.

    The runner writes its verdict between fixed markers in stdout. We extract
    the JSON block via regex (resilient to surrounding pnpm/server log noise)
    and return the parsed dict.

    Args:
      plan_slug:      Plan slug, forwarded as SLICE_SLUG env (tags evidence files).
      repo_root:      Project root (cwd for the pnpm subprocess).
      timeout_s:      Subprocess timeout. Default 600s for OpenAI roundtrips.
      write_evidence: When False, propagates DOGFOOD_WRITE_EVIDENCE=0 env so the
                      runner skips writing the evidence file (e.g., CI dry-runs,
                      programmatic gate checks where the JSON verdict suffices).
                      Default True per plan T2.2 spec + EC-5 (env-var mechanism,
                      NOT a CLI flag).

    Returns parsed JSON dict on success, or None on failure (gracefully
    degraded — callers handle as SKIP per WARN-only invariant).
    """
    # Verify the runner exists before launching pnpm
    runner = repo_root / "packages" / "api" / "dogfood" / "runner.ts"
    if not runner.exists():
        return None

    cmd = ["pnpm", "--filter", "@usetheo/rag-api", "dogfood-run"]

    # Forward env: slice slug tags evidence files; DOGFOOD_WRITE_EVIDENCE
    # gates evidence file write (env-var mechanism per EC-5, NOT a CLI flag)
    env = os.environ.copy()
    if plan_slug:
        env.setdefault("SLICE_SLUG", plan_slug)
    if not write_evidence:
        env["DOGFOOD_WRITE_EVIDENCE"] = "0"

    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            cwd=str(repo_root),
            env=env,
            check=False,
        )
    except (FileNotFoundError, subprocess.SubprocessError, OSError):
        return None

    # The runner is contractually exit 0 (WARN-only). Anything else = runner
    # itself crashed (not a scenario failure). Treat as None / SKIP.
    if result.returncode != 0:
        return None

    match = _VERDICT_RE.search(result.stdout or "")
    if match is None:
        return None

    try:
        return json.loads(match.group("json"))
    except (json.JSONDecodeError, ValueError):
        return None
