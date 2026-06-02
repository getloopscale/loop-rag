#!/usr/bin/env python3
"""
meta_improve.py — Generic meta-loop for improve → confidence convergence.

Used by both `/discover-auto-improve` (blueprints) and `/plan-auto-improve`
(plans). The engine no longer caps iterations (Phase 2.11); the loop only
terminates on one of:

    1. target reached (verdict ≥ target)
    2. hard cap triggered (verdict == INVALID) — improve cannot fix this
    3. real convergence (no positive delta in N consecutive meta-iterations)
    4. user-supplied max-meta-iterations exhausted

Single iteration:
    confidence(artifact) → score
    if at_target: return SUCCESS
    if at_hard_cap: return HARD_CAP
    improve(artifact) → may modify artifact in place
    repeat

Verdicts:
    SUCCESS         — target reached
    HARD_CAP        — verdict == INVALID at any point; improve cannot lift it
    CONVERGED       — N consecutive meta-iterations with no positive delta
    USER_CAP_HIT    — user-supplied max-meta-iterations reached
    GENERIC_ERROR   — confidence or improve scripts failed

The actual /confidence and /improve scripts are invoked as subprocesses
(black-box) — meta_improve does not require Python-level coupling.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from dataclasses import dataclass, asdict, field
from pathlib import Path
from typing import Any, Callable


# Verdict band ordering (highest to lowest). target is reached when
# observed verdict is ≥ target's position in this list.
_VERDICT_ORDER = (
    "SHIPPABLE",
    "SHIPPABLE_WITH_CAVEATS",
    "NON_SHIPPABLE",
    "INVALID",
)


def _verdict_meets_target(observed: str, target: str) -> bool:
    """True if observed verdict is at least as good as target."""
    if observed not in _VERDICT_ORDER or target not in _VERDICT_ORDER:
        return False
    return _VERDICT_ORDER.index(observed) <= _VERDICT_ORDER.index(target)


@dataclass
class IterationResult:
    iteration: int
    score: float
    verdict: str
    delta: float | None  # vs previous iteration (None for iteration 0)


@dataclass
class MetaLoopOutcome:
    artifact_slug: str
    verdict: str  # SUCCESS | HARD_CAP | CONVERGED | USER_CAP_HIT | GENERIC_ERROR
    target: str
    final_score: float
    final_verdict_band: str
    total_iterations: int
    history: list[IterationResult] = field(default_factory=list)
    reason: str = ""


def run_meta_loop(
    *,
    artifact_slug: str,
    confidence_runner: Callable[[str], dict[str, Any]],
    improve_runner: Callable[[str], dict[str, Any] | None],
    target: str = "SHIPPABLE",
    no_progress_window: int = 2,
    max_meta_iterations: int | None = None,
) -> MetaLoopOutcome:
    """Run improve → confidence meta-loop until termination condition met.

    Args:
        artifact_slug: blueprint or plan slug
        confidence_runner: callable(slug) → {final_score, verdict, hard_caps_triggered}
        improve_runner:    callable(slug) → optional dict (return value ignored;
                           the artifact file is modified in place by the script)
        target:            minimum verdict to consider SUCCESS (default SHIPPABLE)
        no_progress_window: meta-iterations with non-positive delta to trigger
                            CONVERGED (default 2)
        max_meta_iterations: user-supplied cap (None = unbounded, per Phase 2.11)

    Returns:
        MetaLoopOutcome with full history and final verdict.
    """
    history: list[IterationResult] = []
    iteration = 0
    while True:
        if max_meta_iterations is not None and iteration >= max_meta_iterations:
            return MetaLoopOutcome(
                artifact_slug=artifact_slug, verdict="USER_CAP_HIT", target=target,
                final_score=history[-1].score if history else 0.0,
                final_verdict_band=history[-1].verdict if history else "UNKNOWN",
                total_iterations=iteration, history=history,
                reason=f"user-supplied max-meta-iterations ({max_meta_iterations}) reached",
            )

        try:
            score_report = confidence_runner(artifact_slug)
        except Exception as exc:  # noqa: BLE001
            return MetaLoopOutcome(
                artifact_slug=artifact_slug, verdict="GENERIC_ERROR", target=target,
                final_score=history[-1].score if history else 0.0,
                final_verdict_band="ERROR", total_iterations=iteration, history=history,
                reason=f"confidence runner failed: {exc}",
            )

        score = float(score_report.get("final_score_after_caps", score_report.get("final_score", 0.0)))
        verdict_band = score_report.get("verdict", "UNKNOWN")
        prev_score = history[-1].score if history else 0.0
        delta = score - prev_score if history else None
        history.append(IterationResult(
            iteration=iteration, score=score, verdict=verdict_band, delta=delta,
        ))

        if _verdict_meets_target(verdict_band, target):
            return MetaLoopOutcome(
                artifact_slug=artifact_slug, verdict="SUCCESS", target=target,
                final_score=score, final_verdict_band=verdict_band,
                total_iterations=iteration, history=history,
                reason=f"target verdict {target} reached at iteration {iteration}",
            )

        if verdict_band == "INVALID":
            # improve cannot lift INVALID — that requires structural plan/blueprint fixes
            hard_caps = score_report.get("hard_caps_triggered", [])
            return MetaLoopOutcome(
                artifact_slug=artifact_slug, verdict="HARD_CAP", target=target,
                final_score=score, final_verdict_band=verdict_band,
                total_iterations=iteration, history=history,
                reason=f"hard cap triggered: {hard_caps}. improve cannot fix this; structural revision required",
            )

        # Check convergence: last N iterations all had delta <= 0
        if iteration >= no_progress_window:
            recent = history[-no_progress_window:]
            if all((r.delta or 0) <= 0 for r in recent):
                return MetaLoopOutcome(
                    artifact_slug=artifact_slug, verdict="CONVERGED", target=target,
                    final_score=score, final_verdict_band=verdict_band,
                    total_iterations=iteration, history=history,
                    reason=(
                        f"no positive delta in last {no_progress_window} iterations; "
                        f"loop converged below target. honest gap report."
                    ),
                )

        # Apply improve pass
        try:
            improve_runner(artifact_slug)
        except Exception as exc:  # noqa: BLE001
            return MetaLoopOutcome(
                artifact_slug=artifact_slug, verdict="GENERIC_ERROR", target=target,
                final_score=score, final_verdict_band=verdict_band,
                total_iterations=iteration, history=history,
                reason=f"improve runner failed: {exc}",
            )

        iteration += 1


# ---------------------------------------------------------------------------
# Subprocess-based runners for blueprints and plans
# ---------------------------------------------------------------------------

def make_subprocess_runner(
    script_path: Path,
    *,
    slug_flag: str = "slug",
    is_confidence: bool = False,
    extra_args: list[str] | None = None,
) -> Callable[[str], dict[str, Any] | None]:
    """Build a runner that invokes a script and parses its JSON output."""

    def runner(slug: str) -> dict[str, Any] | None:
        args = [sys.executable, str(script_path)]
        if slug_flag.startswith("--"):
            args.extend([slug_flag, slug])
        elif slug_flag == "positional":
            args.append(slug)
        else:
            args.extend([f"--{slug_flag}", slug])
        if extra_args:
            args.extend(extra_args)
        if is_confidence:
            args.append("--json")
        result = subprocess.run(args, capture_output=True, text=True, check=False)
        if is_confidence:
            if result.stdout.strip():
                try:
                    return json.loads(result.stdout)
                except json.JSONDecodeError as exc:
                    raise RuntimeError(
                        f"confidence script produced unparseable JSON: {exc}\n"
                        f"stdout: {result.stdout[:200]}\nstderr: {result.stderr[:200]}"
                    ) from exc
            raise RuntimeError(
                f"confidence script produced no stdout (rc={result.returncode}): "
                f"{result.stderr[:200]}"
            )
        # improve runner: we don't parse return value; the file is modified in place
        if result.returncode != 0:
            raise RuntimeError(
                f"improve script failed (rc={result.returncode}): {result.stderr[:200]}"
            )
        return None

    return runner


def main() -> int:
    parser = argparse.ArgumentParser(description="Meta-loop for improve → confidence convergence.")
    parser.add_argument("slug", help="artifact slug (blueprint or plan)")
    parser.add_argument("--confidence-script", required=True, help="path to confidence runner")
    parser.add_argument("--improve-script", required=True, help="path to improve runner")
    parser.add_argument("--target", default="SHIPPABLE",
                        choices=list(_VERDICT_ORDER))
    parser.add_argument("--no-progress-window", type=int, default=2)
    parser.add_argument("--max-meta-iterations", type=int, default=None,
                        help="optional user cap (engine does not cap, Phase 2.11)")
    parser.add_argument("--slug-flag", default="slug",
                        help="how to pass slug to scripts: 'slug', 'positional', or '--<flag>'")
    parser.add_argument("--json", action="store_true", help="JSON output")
    args = parser.parse_args()

    confidence_runner = make_subprocess_runner(
        Path(args.confidence_script),
        slug_flag=args.slug_flag, is_confidence=True,
    )
    improve_runner = make_subprocess_runner(
        Path(args.improve_script),
        slug_flag=args.slug_flag, is_confidence=False,
    )

    outcome = run_meta_loop(
        artifact_slug=args.slug,
        confidence_runner=confidence_runner,
        improve_runner=improve_runner,
        target=args.target,
        no_progress_window=args.no_progress_window,
        max_meta_iterations=args.max_meta_iterations,
    )

    if args.json:
        json.dump({
            "artifact_slug": outcome.artifact_slug,
            "verdict": outcome.verdict,
            "target": outcome.target,
            "final_score": outcome.final_score,
            "final_verdict_band": outcome.final_verdict_band,
            "total_iterations": outcome.total_iterations,
            "reason": outcome.reason,
            "history": [asdict(h) for h in outcome.history],
        }, sys.stdout, indent=2)
        sys.stdout.write("\n")
    else:
        print(f"slug:           {outcome.artifact_slug}")
        print(f"verdict:        {outcome.verdict}")
        print(f"target:         {outcome.target}")
        print(f"final_score:    {outcome.final_score}")
        print(f"final_band:     {outcome.final_verdict_band}")
        print(f"iterations:     {outcome.total_iterations}")
        print(f"reason:         {outcome.reason}")
        print("history:")
        for h in outcome.history:
            print(f"  iter={h.iteration} score={h.score} verdict={h.verdict} delta={h.delta}")

    # Exit code mapping
    if outcome.verdict == "SUCCESS":
        return 0
    if outcome.verdict in ("CONVERGED", "USER_CAP_HIT"):
        return 0  # honest stop, NOT a failure
    if outcome.verdict == "HARD_CAP":
        return 2  # structural revision required
    return 1  # GENERIC_ERROR


if __name__ == "__main__":
    sys.exit(main())
