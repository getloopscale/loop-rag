#!/usr/bin/env python3
"""
validate_goal_smart.py — Slice-level Goal SMART gate.

Reads a plan's `## Dogfood Evolution` section, executes the declared
validation_command, compares the measured value against target_value,
writes evidence + verdict.

Exit codes:
    0  PASS (target met, or advisory miss, or explicit opt-out)
    1  FAIL (blocking miss, or command crashed and severity=blocking)
    2  CONTRACT (plan has no `## Dogfood Evolution` section)
    3  GENERIC (plan not found, parse error, etc.)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Optional


# --- section parsing ------------------------------------------------------

_DOGFOOD_SECTION_RE = re.compile(r"^##\s+Dogfood\s+Evolution\s*$", re.MULTILINE)
_NEXT_LEVEL2_RE = re.compile(r"^##\s+\S", re.MULTILINE)
_FIELD_RE = re.compile(r"^[-*]\s*\*\*([\w_]+)\*\*\s*:\s*(.+?)\s*$", re.MULTILINE)

# Numeric comparison patterns. Captures the operator + the threshold value.
_NUM_THRESHOLD_RE = re.compile(
    r"^\s*(?P<op>>=|<=|>|<|==|=)\s*(?P<val>-?\d+(?:\.\d+)?)(?:\s*(?P<unit>\S+))?\s*$"
)


@dataclass
class DogfoodSpec:
    metric_name: str
    target_value: str           # raw string from the plan, e.g. ">= 0.85" or "== 9/9"
    validation_command: str
    evidence_path: str          # relative to project root; where command writes evidence
    severity: str               # blocking | advisory
    opt_out: Optional[str] = None  # rationale if the plan explicitly opts out
    linked_scenario: Optional[str] = None


@dataclass
class Verdict:
    plan_slug: str
    section_present: bool
    spec: Optional[DogfoodSpec]
    measured_value: Optional[str]
    command_exit_code: Optional[int]
    command_stderr_tail: Optional[str]
    target_met: Optional[bool]
    verdict: str                # PASS | FAIL | ADVISORY_MISS | NO_CONTRACT | OPT_OUT | COMMAND_ERROR
    reason: str
    evidence_file: Optional[str] = None
    timestamp: str = ""


def _split_section(text: str) -> Optional[str]:
    """Return the body of the `## Dogfood Evolution` section, or None."""
    m = _DOGFOOD_SECTION_RE.search(text)
    if not m:
        return None
    body_start = m.end()
    nxt = _NEXT_LEVEL2_RE.search(text[body_start:])
    body_end = body_start + nxt.start() if nxt else len(text)
    return text[body_start:body_end]


def _parse_spec(body: str) -> dict[str, str]:
    """Extract `**field**: value` pairs from the section body."""
    return {m.group(1).strip(): m.group(2).strip() for m in _FIELD_RE.finditer(body)}


def _is_placeholder_command(cmd: str) -> bool:
    """Detect theatre commands that don't actually measure anything."""
    cmd_strip = cmd.strip().lower()
    placeholders = (
        "echo passed", "echo \"passed\"", "echo 'passed'",
        "true", "exit 0", "echo ok", "echo \"ok\"", "/bin/true",
        "echo todo", "echo tbd", "echo \"todo\"",
    )
    return cmd_strip in placeholders or cmd_strip.startswith("# ")


def _is_qualitative_target(target: str) -> bool:
    """Detect targets that aren't measurable (`fast`, `good`, `clean`...)."""
    qualitative = {"fast", "good", "clean", "better", "ok", "fine", "nice", "improved"}
    return target.strip().lower() in qualitative


def _compare_numeric(measured: float, target: str) -> Optional[bool]:
    """Compare measured float against a textual `<op> <value>` target.

    Returns None if target is not a parseable numeric expression.
    """
    m = _NUM_THRESHOLD_RE.match(target.strip())
    if not m:
        return None
    op = m.group("op")
    threshold = float(m.group("val"))
    if op == ">=":
        return measured >= threshold
    if op == "<=":
        return measured <= threshold
    if op == ">":
        return measured > threshold
    if op == "<":
        return measured < threshold
    if op in ("==", "="):
        return measured == threshold
    return None


def _extract_metric_from_evidence(evidence_path: Path, metric_name: str) -> Optional[Any]:
    """Try to extract a single numeric value from JSON evidence.

    Strategy:
      - If file is JSON: look for top-level `{metric_name}` key, then any
        nested `metrics[{metric_name}]` or `{metric_name}.value`.
      - If file is YAML: same shape with PyYAML if available.
      - Otherwise return None — caller may treat evidence as opaque and
        match against structural target (e.g., "9/9 steps PASS").
    """
    if not evidence_path.is_file():
        return None
    text = evidence_path.read_text(encoding="utf-8", errors="replace")
    # Try JSON first
    try:
        data = json.loads(text)
    except ValueError:
        data = None
        try:
            import yaml
            data = yaml.safe_load(text)
        except Exception:  # noqa: BLE001
            data = None
    if data is None:
        return None

    # Direct key
    if isinstance(data, dict):
        if metric_name in data:
            return data[metric_name]
        metrics = data.get("metrics")
        if isinstance(metrics, dict) and metric_name in metrics:
            return metrics[metric_name]
        # value under metric_name.value
        nested = data.get(metric_name)
        if isinstance(nested, dict) and "value" in nested:
            return nested["value"]
    return None


# --- main flow ------------------------------------------------------------

def _make_verdict_payload(verdict: Verdict) -> dict[str, Any]:
    payload = asdict(verdict)
    if payload["spec"]:
        payload["spec"] = asdict(verdict.spec) if not isinstance(payload["spec"], dict) else payload["spec"]
    return payload


def _write_evidence_record(
    evidence_dir: Path,
    slug: str,
    verdict: Verdict,
) -> Path:
    evidence_dir.mkdir(parents=True, exist_ok=True)
    date = dt.date.today().isoformat()
    path = evidence_dir / f"{slug}-dogfood-validate-{date}.md"
    payload = _make_verdict_payload(verdict)
    body = (
        f"---\n"
        f"plan: {slug}\n"
        f"date: {date}\n"
        f"verdict: {verdict.verdict}\n"
        f"target_met: {verdict.target_met}\n"
        f"---\n\n"
        f"# Dogfood-validate record — {slug}\n\n"
        f"## Verdict: {verdict.verdict}\n\n"
        f"{verdict.reason}\n\n"
        f"## Payload\n\n"
        f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n"
    )
    path.write_text(body, encoding="utf-8")
    return path


def evaluate(
    plan_path: Path,
    project_dir: Path,
    evidence_dir: Path,
    *,
    dry_run: bool = False,
) -> Verdict:
    timestamp = dt.datetime.now(dt.timezone.utc).isoformat()
    slug = plan_path.stem.rstrip("-plan").rstrip("_plan")
    if not plan_path.is_file():
        return Verdict(
            plan_slug=slug, section_present=False, spec=None,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="GENERIC", reason=f"plan not found: {plan_path}",
            timestamp=timestamp,
        )

    text = plan_path.read_text(encoding="utf-8", errors="replace")
    body = _split_section(text)
    if body is None:
        return Verdict(
            plan_slug=slug, section_present=False, spec=None,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="NO_CONTRACT",
            reason="plan has no `## Dogfood Evolution` section",
            timestamp=timestamp,
        )

    fields = _parse_spec(body)
    spec_keys = {"metric_name", "target_value", "validation_command", "evidence_path", "severity"}

    # Opt-out path
    if "opt_out" in fields:
        spec = DogfoodSpec(
            metric_name=fields.get("metric_name", ""),
            target_value=fields.get("target_value", ""),
            validation_command=fields.get("validation_command", ""),
            evidence_path=fields.get("evidence_path", ""),
            severity=fields.get("severity", "advisory"),
            opt_out=fields["opt_out"],
            linked_scenario=fields.get("linked_scenario"),
        )
        return Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="OPT_OUT",
            reason=f"explicit opt_out: {spec.opt_out}",
            timestamp=timestamp,
        )

    missing = spec_keys - fields.keys()
    if missing:
        return Verdict(
            plan_slug=slug, section_present=True, spec=None,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="NO_CONTRACT",
            reason=f"`## Dogfood Evolution` missing required fields: {sorted(missing)}",
            timestamp=timestamp,
        )

    spec = DogfoodSpec(
        metric_name=fields["metric_name"],
        target_value=fields["target_value"],
        validation_command=fields["validation_command"],
        evidence_path=fields["evidence_path"],
        severity=fields["severity"].lower(),
        linked_scenario=fields.get("linked_scenario"),
    )

    if spec.severity not in {"blocking", "advisory"}:
        return Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="NO_CONTRACT",
            reason=f"`severity` must be 'blocking' or 'advisory'; got '{spec.severity}'",
            timestamp=timestamp,
        )

    if _is_placeholder_command(spec.validation_command):
        return Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="NO_CONTRACT",
            reason=f"`validation_command` is a placeholder ({spec.validation_command!r}); declare a real measurement",
            timestamp=timestamp,
        )

    if _is_qualitative_target(spec.target_value):
        return Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="NO_CONTRACT",
            reason=f"`target_value` is qualitative ({spec.target_value!r}); use a measurable threshold like '>= 0.85'",
            timestamp=timestamp,
        )

    if dry_run:
        return Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=None, target_met=None,
            verdict="PASS",
            reason="dry-run: contract is well-formed, command not executed",
            timestamp=timestamp,
        )

    # Execute validation_command from project root
    try:
        proc = subprocess.run(
            spec.validation_command,
            shell=True, cwd=str(project_dir),
            capture_output=True, text=True, timeout=600,
        )
    except subprocess.TimeoutExpired:
        verdict = Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail="timeout >600s",
            target_met=False, verdict="COMMAND_ERROR",
            reason="validation_command timed out",
            timestamp=timestamp,
        )
        verdict.evidence_file = str(_write_evidence_record(evidence_dir, slug, verdict))
        return verdict
    except Exception as exc:  # noqa: BLE001
        verdict = Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=None,
            command_stderr_tail=str(exc), target_met=False,
            verdict="COMMAND_ERROR",
            reason=f"validation_command crashed: {exc}",
            timestamp=timestamp,
        )
        verdict.evidence_file = str(_write_evidence_record(evidence_dir, slug, verdict))
        return verdict

    stderr_tail = (proc.stderr or "").strip().splitlines()
    stderr_tail = "\n".join(stderr_tail[-10:]) if stderr_tail else ""

    if proc.returncode != 0:
        verdict = Verdict(
            plan_slug=slug, section_present=True, spec=spec,
            measured_value=None, command_exit_code=proc.returncode,
            command_stderr_tail=stderr_tail, target_met=False,
            verdict="COMMAND_ERROR",
            reason=f"validation_command exited {proc.returncode}",
            timestamp=timestamp,
        )
        verdict.evidence_file = str(_write_evidence_record(evidence_dir, slug, verdict))
        return verdict

    # Extract the measured metric from the evidence file
    evidence_abs = (project_dir / spec.evidence_path).resolve()
    raw_metric = _extract_metric_from_evidence(evidence_abs, spec.metric_name)
    measured_display: Optional[str] = None
    target_met: Optional[bool] = None

    if raw_metric is not None:
        measured_display = str(raw_metric)
        try:
            target_met = _compare_numeric(float(raw_metric), spec.target_value)
        except (TypeError, ValueError):
            target_met = None
        if target_met is None:
            # Fall back to substring match for structural targets
            target_met = spec.target_value.strip() in str(raw_metric)

    if measured_display is None:
        # Last resort: look for "<metric_name>" or target_value substring in stdout
        haystack = proc.stdout or ""
        if spec.target_value.strip() in haystack:
            target_met = True
            measured_display = "(target string found in stdout)"
        else:
            target_met = False
            measured_display = "(no measurement extracted)"

    if target_met:
        verdict_name = "PASS"
        reason = (
            f"metric {spec.metric_name}={measured_display} satisfies target {spec.target_value}"
        )
    elif spec.severity == "advisory":
        verdict_name = "ADVISORY_MISS"
        reason = (
            f"metric {spec.metric_name}={measured_display} did NOT meet target "
            f"{spec.target_value} — advisory, review proceeds with warning"
        )
    else:
        verdict_name = "FAIL"
        reason = (
            f"metric {spec.metric_name}={measured_display} did NOT meet target "
            f"{spec.target_value} — blocking severity, review refused"
        )

    verdict = Verdict(
        plan_slug=slug, section_present=True, spec=spec,
        measured_value=measured_display, command_exit_code=proc.returncode,
        command_stderr_tail=stderr_tail, target_met=target_met,
        verdict=verdict_name, reason=reason,
        timestamp=timestamp,
    )
    verdict.evidence_file = str(_write_evidence_record(evidence_dir, slug, verdict))
    return verdict


def main() -> int:
    parser = argparse.ArgumentParser(description="Slice-level Goal SMART gate.")
    parser.add_argument("--plan", required=True, help="Path to the plan markdown")
    parser.add_argument("--project-dir", required=True, help="Consumer project root")
    parser.add_argument("--evidence-dir", default=None,
                        help="Where to write the evidence record (default: <project>/.claude/knowledge-base/dogfood/evidence)")
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of human-readable")
    parser.add_argument("--dry-run", action="store_true", help="Parse the contract but don't execute validation_command")
    args = parser.parse_args()

    project_dir = Path(args.project_dir).resolve()
    plan_path = Path(args.plan).resolve()
    evidence_dir = (
        Path(args.evidence_dir).resolve() if args.evidence_dir
        else project_dir / ".claude" / "knowledge-base" / "dogfood" / "evidence"
    )

    verdict = evaluate(plan_path, project_dir, evidence_dir, dry_run=args.dry_run)

    if args.json:
        json.dump(_make_verdict_payload(verdict), sys.stdout, indent=2, default=str)
        sys.stdout.write("\n")
    else:
        print(f"plan:            {verdict.plan_slug}")
        print(f"section_present: {verdict.section_present}")
        print(f"verdict:         {verdict.verdict}")
        print(f"target_met:      {verdict.target_met}")
        print(f"measured:        {verdict.measured_value}")
        print(f"reason:          {verdict.reason}")
        if verdict.evidence_file:
            print(f"evidence:        {verdict.evidence_file}")
        if verdict.command_stderr_tail:
            print("stderr (last 10 lines):")
            for line in verdict.command_stderr_tail.splitlines():
                print(f"  {line}")

    # Exit-code mapping
    if verdict.verdict in ("PASS", "OPT_OUT", "ADVISORY_MISS"):
        return 0
    if verdict.verdict == "NO_CONTRACT":
        return 2
    if verdict.verdict in ("FAIL", "COMMAND_ERROR"):
        return 1
    return 3  # GENERIC


if __name__ == "__main__":
    sys.exit(main())
