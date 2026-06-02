#!/usr/bin/env python3
"""
run_auto_improve.py — discover-auto-improve entry point.

Thin wrapper around core/scripts/meta_improve.py that wires up the
discover-confidence and discover-improve runners.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path


def _resolve_layout() -> tuple[Path, Path, Path]:
    """Return (scripts_dir, skills_dir, schemas_dir) honoring loopcode's
    layout `.claude/scripts/` + `.claude/skills/` first, then the cycles-engine
    canonical layout `core/scripts/` + `core/skills/`.
    """
    import os
    here = Path(__file__).resolve()
    # LoopScale-code layout: this script is at .claude/skills/discover-auto-improve/scripts/...
    # parents[3] -> .claude/
    consumer_root = here.parents[3]
    if (consumer_root / "scripts" / "meta_improve.py").is_file():
        return (
            consumer_root / "scripts",
            consumer_root / "skills",
            consumer_root / "scripts" / "schemas",
        )
    # cycles-engine layout: this script at <engine>/core/skills/<this-skill>/scripts/
    env = os.environ.get("CYCLES_ENGINE_DIR")
    if env:
        p = Path(env).resolve()
        if (p / "core" / "scripts" / "meta_improve.py").is_file():
            return p / "core" / "scripts", p / "core" / "skills", p / "schemas"
    project_env = os.environ.get("CLAUDE_PROJECT_DIR")
    if project_env:
        sub = Path(project_env).resolve() / ".claude" / "cycles-engine"
        if (sub / "core" / "scripts" / "meta_improve.py").is_file():
            return sub / "core" / "scripts", sub / "core" / "skills", sub / "schemas"
    engine = here.parents[4]
    if (engine / "core" / "scripts" / "meta_improve.py").is_file():
        return engine / "core" / "scripts", engine / "core" / "skills", engine / "schemas"
    raise FileNotFoundError("meta_improve.py not resolvable in either layout.")


def main() -> int:
    parser = argparse.ArgumentParser(description="Meta-loop for blueprint convergence.")
    parser.add_argument("--slug", required=True, help="blueprint slug")
    parser.add_argument("--target", default="SHIPPABLE",
                        choices=("SHIPPABLE", "SHIPPABLE_WITH_CAVEATS",
                                 "NON_SHIPPABLE", "INVALID"))
    parser.add_argument("--max-meta-iterations", type=int, default=None,
                        help="optional user cap (engine does not cap; Phase 2.11)")
    parser.add_argument("--no-progress-window", type=int, default=2)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    scripts_dir, skills_dir, _ = _resolve_layout()
    sys.path.insert(0, str(scripts_dir))
    from meta_improve import run_meta_loop, make_subprocess_runner  # noqa: E402

    # Confidence: prefer run_blueprint_score.py, fall back to any run_*.py
    confidence_script = skills_dir / "discover-confidence" / "scripts" / "run_blueprint_score.py"
    if not confidence_script.is_file():
        candidates = list((skills_dir / "discover-confidence" / "scripts").glob("run_*.py"))
        if not candidates:
            print(f"ERROR: discover-confidence scorer not found", file=sys.stderr)
            return 1
        confidence_script = candidates[0]

    # Improve: prefer run_*.py, fall back to apply_fixes.py (loopcode layout)
    improve_dir = skills_dir / "discover-improve" / "scripts"
    candidates = list(improve_dir.glob("run_*.py"))
    if candidates:
        improve_script = candidates[0]
    elif (improve_dir / "apply_fixes.py").is_file():
        improve_script = improve_dir / "apply_fixes.py"
    else:
        print(f"ERROR: discover-improve runner not found under {improve_dir}", file=sys.stderr)
        return 1

    confidence_runner = make_subprocess_runner(
        confidence_script, slug_flag="positional", is_confidence=True,
    )
    improve_runner = make_subprocess_runner(
        improve_script, slug_flag="positional", is_confidence=False,
    )

    outcome = run_meta_loop(
        artifact_slug=args.slug,
        confidence_runner=confidence_runner,
        improve_runner=improve_runner,
        target=args.target,
        no_progress_window=args.no_progress_window,
        max_meta_iterations=args.max_meta_iterations,
    )

    import json
    from dataclasses import asdict
    payload = {
        "artifact_slug": outcome.artifact_slug,
        "verdict": outcome.verdict,
        "target": outcome.target,
        "final_score": outcome.final_score,
        "final_verdict_band": outcome.final_verdict_band,
        "total_iterations": outcome.total_iterations,
        "reason": outcome.reason,
        "history": [asdict(h) for h in outcome.history],
    }

    if args.json:
        json.dump(payload, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        print(f"blueprint:     {outcome.artifact_slug}")
        print(f"verdict:       {outcome.verdict}")
        print(f"target:        {outcome.target}")
        print(f"final_score:   {outcome.final_score}")
        print(f"final_band:    {outcome.final_verdict_band}")
        print(f"iterations:    {outcome.total_iterations}")
        print(f"reason:        {outcome.reason}")
        if outcome.history:
            print("history:")
            for h in outcome.history:
                print(f"  iter={h.iteration} score={h.score} verdict={h.verdict} delta={h.delta}")

    if outcome.verdict == "SUCCESS":
        return 0
    if outcome.verdict in ("CONVERGED", "USER_CAP_HIT"):
        return 0
    if outcome.verdict == "HARD_CAP":
        return 2
    return 1


if __name__ == "__main__":
    sys.exit(main())
