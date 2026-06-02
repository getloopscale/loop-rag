#!/usr/bin/env python3
"""
absorb_drift.py — apply implement halt-loop drift events to the plan.

Reads a JSON-Lines drift log emitted by /implement (one event per line,
schema: schemas/drift_event.v1.json), applies each event's suggested_action
idempotently to the plan, bumps plan version, writes changelog.

Idempotency: each event has a stable event_id. The absorber maintains a
ledger in the plan markdown (HTML comment: <!-- absorbed-drift-events:
ev1,ev2,... -->) and skips events already absorbed.

Exit codes:
    0  absorbed cleanly (or nothing to absorb)
    1  generic error
    2  drift log contains INVALIDATE_PLAN event — plan needs /to-plan
    3  drift log contains blocking events that could not be auto-absorbed
       (e.g., SPLIT_TASK without valid split_into payload)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Any


# ----- Plan markup patterns ----------------------------------------------

_TASK_HEADING_RE = re.compile(r"^###\s+(T[\d.\-a-z]+)\s+—\s+(.+?)\s*$", re.MULTILINE)
_PHASE_HEADING_RE = re.compile(r"^##\s+Phase\s+\S.*$", re.MULTILINE)
_ADR_SECTION_RE = re.compile(r"^##\s+ADRs\s*$", re.MULTILINE)
_NEXT_LEVEL2_RE = re.compile(r"^##\s+\S", re.MULTILINE)
_LEDGER_RE = re.compile(r"<!--\s*absorbed-drift-events:\s*(.*?)\s*-->", re.DOTALL)
_FRONTMATTER_VER_RE = re.compile(r"^(version:\s*)(\d+)\.(\d+)(.*)$", re.MULTILINE)
_INLINE_VER_RE = re.compile(r"^(>?\s*\*?\*?Version\*?\*?\s*)(\d+)\.(\d+)(.*?)$", re.MULTILINE)


@dataclass
class AbsorbResult:
    plan: str
    drift_log: str
    events_total: int = 0
    events_already_absorbed: int = 0
    events_absorbed: int = 0
    events_failed: list[str] = field(default_factory=list)
    actions: dict[str, int] = field(default_factory=dict)  # action_name -> count
    plan_invalidated: bool = False
    invalidation_reason: str = ""
    plan_version_before: str = ""
    plan_version_after: str = ""
    absorbed_event_ids: list[str] = field(default_factory=list)
    dry_run: bool = False
    notes: list[str] = field(default_factory=list)


# ----- Plan helpers -------------------------------------------------------

def _read_absorbed_ledger(plan: str) -> set[str]:
    m = _LEDGER_RE.search(plan)
    if not m:
        return set()
    raw = m.group(1).strip()
    if not raw:
        return set()
    return {tok.strip() for tok in raw.split(",") if tok.strip()}


def _update_absorbed_ledger(plan: str, ids: set[str]) -> str:
    ledger_line = "<!-- absorbed-drift-events: " + ",".join(sorted(ids)) + " -->"
    if _LEDGER_RE.search(plan):
        return _LEDGER_RE.sub(ledger_line, plan)
    # Append at end
    return plan.rstrip() + "\n\n" + ledger_line + "\n"


def _bump_version(plan: str) -> tuple[str, str, str]:
    m = _FRONTMATTER_VER_RE.search(plan)
    if m:
        major, minor = int(m.group(2)), int(m.group(3))
        before, after = f"{major}.{minor}", f"{major}.{minor + 1}"
        new = (
            plan[:m.start()]
            + f"{m.group(1)}{major}.{minor + 1}{m.group(4)}"
            + plan[m.end():]
        )
        return new, before, after
    m = _INLINE_VER_RE.search(plan)
    if m:
        major, minor = int(m.group(2)), int(m.group(3))
        before, after = f"{major}.{minor}", f"{major}.{minor + 1}"
        new = (
            plan[:m.start()]
            + f"{m.group(1)}{major}.{minor + 1}{m.group(4)}"
            + plan[m.end():]
        )
        return new, before, after
    return plan, "(unknown)", "(unchanged)"


def _find_task(plan: str, task_id: str) -> tuple[int, int] | None:
    """Locate `### {task_id} — {title}` block. Returns (start, end_of_body)."""
    pattern = re.compile(rf"^###\s+{re.escape(task_id)}\s+—\s+", re.MULTILINE)
    m = pattern.search(plan)
    if not m:
        return None
    start = m.start()
    # End at next ### task OR next ## section
    next_task = _TASK_HEADING_RE.search(plan, pos=m.end())
    next_section = _NEXT_LEVEL2_RE.search(plan, pos=m.end())
    candidates = [c.start() for c in (next_task, next_section) if c]
    end = min(candidates) if candidates else len(plan)
    return start, end


def _next_adr_id(plan: str) -> str:
    ids = re.findall(r"^###\s+D(\d+)\b", plan, re.MULTILINE)
    return f"D{(max(int(i) for i in ids) + 1) if ids else 1}"


# ----- Action handlers ---------------------------------------------------

def _action_insert_task(plan: str, event: dict) -> tuple[str, bool, str]:
    payload = event.get("action_payload", {}) or {}
    title = payload.get("new_task_title") or event.get("description", "Drift-injected task")
    body = payload.get("new_task_body") or (
        "#### Objective\n\n" + event.get("description", "") + "\n\n"
        "#### Files to edit\n\n- (to be determined during implement)\n\n"
        "#### TDD\n\n- RED → GREEN → REFACTOR\n\n"
        "#### Acceptance Criteria\n\n- [ ] Drift resolved\n\n"
        "#### DoD\n\n- [ ] Lint + tests green\n"
    )
    insert_after = payload.get("insert_after_task_id") or event.get("task_id")

    # New task id: T-drift.{N}
    existing = re.findall(r"^###\s+T-drift\.(\d+)\b", plan, re.MULTILINE)
    next_id = f"T-drift.{(max(int(i) for i in existing) + 1) if existing else 1}"

    fragment = f"\n### {next_id} — {title}\n\n{body}\n"

    span = _find_task(plan, insert_after)
    if span is None:
        # Append at EOF if anchor not found
        return plan.rstrip() + "\n" + fragment, True, next_id
    _, end = span
    return plan[:end] + fragment + plan[end:], True, next_id


def _action_split_task(plan: str, event: dict) -> tuple[str, bool, str]:
    payload = event.get("action_payload", {}) or {}
    split_into = payload.get("split_into") or []
    if not split_into or not isinstance(split_into, list):
        return plan, False, "SPLIT_TASK requires non-empty split_into list in action_payload"

    target_task = event.get("task_id")
    if not target_task or target_task == "global":
        return plan, False, "SPLIT_TASK requires concrete task_id"

    span = _find_task(plan, target_task)
    if span is None:
        return plan, False, f"task {target_task} not found in plan"
    start, end = span

    sub_blocks = []
    for idx, sub in enumerate(split_into, start=1):
        sub_title = sub.get("title", f"{target_task}.{idx}")
        sub_body = sub.get("body", "#### Objective\n\n(to be determined)\n")
        sub_id = f"{target_task}.{chr(96 + idx)}"  # a, b, c, ...
        sub_blocks.append(f"### {sub_id} — {sub_title}\n\n{sub_body}\n")

    replacement = (
        f"<!-- DRIFT-SPLIT: original {target_task} replaced by "
        f"{', '.join(f'{target_task}.{chr(96 + i)}' for i in range(1, len(split_into) + 1))} "
        f"per event {event.get('event_id')} -->\n\n"
        + "\n".join(sub_blocks)
    )
    return plan[:start] + replacement + plan[end:], True, target_task


def _action_add_adr_defer(plan: str, event: dict) -> tuple[str, bool, str]:
    payload = event.get("action_payload", {}) or {}
    title = payload.get("adr_title") or f"Defer {event.get('task_id', 'task')} ({event.get('drift_type', 'drift')})"
    rationale = payload.get("adr_rationale") or event.get("description", "")
    adr_id = _next_adr_id(plan)
    body = (
        f"\n### {adr_id} — {title}\n\n"
        f"**Decision:** defer per drift event `{event.get('event_id')}`.\n\n"
        f"**Rationale:** {rationale}\n\n"
        f"**Alternatives considered:**\n"
        f"  - Resolve in this slice — REJECTED (drift evidence: {event.get('drift_type')}).\n"
        f"  - Defer to a future slice with explicit revisit criteria — CHOSEN.\n\n"
        f"**Consequences:** task `{event.get('task_id')}` is documented as not addressed in this slice; "
        f"`/dogfood-validate` may report ADVISORY_MISS if the Goal SMART metric depends on it.\n\n"
        f"**Source:** auto-injected by `/implement-feedback` on {dt.date.today().isoformat()}.\n"
    )
    # Insert at the end of `## ADRs` section
    m = _ADR_SECTION_RE.search(plan)
    if not m:
        # Append a new ADRs section near the end
        return plan.rstrip() + "\n\n## ADRs\n" + body, True, adr_id
    body_start = m.end()
    nxt = _NEXT_LEVEL2_RE.search(plan[body_start:])
    body_end = body_start + nxt.start() if nxt else len(plan)
    return plan[:body_end] + body + plan[body_end:], True, adr_id


def _action_append_audit_only(plan: str, event: dict) -> tuple[str, bool, str]:
    # Audit-only: no plan modification beyond ledger tracking
    return plan, True, "(audit-only — no plan edit)"


def _action_bump_only(plan: str, event: dict) -> tuple[str, bool, str]:
    return plan, True, "(version-bump-only — handled at end)"


# ----- Main orchestration ------------------------------------------------

_ACTION_HANDLERS = {
    "INSERT_TASK": _action_insert_task,
    "SPLIT_TASK": _action_split_task,
    "ADD_ADR_DEFER": _action_add_adr_defer,
    "APPEND_AUDIT_ONLY": _action_append_audit_only,
    "BUMP_PLAN_VERSION": _action_bump_only,
}


def _read_drift_log(path: Path) -> list[dict]:
    """Read JSON-Lines drift log. Skips blank lines + lines starting with #."""
    events: list[dict] = []
    if not path.is_file():
        return events
    for line_no, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        try:
            events.append(json.loads(s))
        except json.JSONDecodeError as exc:
            raise ValueError(f"drift log line {line_no} is not valid JSON: {exc}") from exc
    return events


def _changelog_entry(absorbed: list[str], version: str) -> str:
    return (
        f"\n> **v{version} drift-absorb changelog ({dt.date.today().isoformat()}):** "
        f"absorbed {len(absorbed)} drift event(s): {', '.join(absorbed)}.\n"
    )


def absorb_drift(
    plan_path: Path, drift_log_path: Path, *, dry_run: bool = False,
) -> AbsorbResult:
    plan = plan_path.read_text(encoding="utf-8")
    events = _read_drift_log(drift_log_path)
    already = _read_absorbed_ledger(plan)

    result = AbsorbResult(
        plan=str(plan_path), drift_log=str(drift_log_path),
        events_total=len(events), dry_run=dry_run,
    )

    # First pass: detect INVALIDATE_PLAN — short-circuit
    for ev in events:
        if ev.get("suggested_action") == "INVALIDATE_PLAN":
            if ev.get("event_id") in already:
                continue
            payload = ev.get("action_payload", {}) or {}
            reason = payload.get("invalidation_reason") or ev.get("description", "")
            result.plan_invalidated = True
            result.invalidation_reason = reason
            result.notes.append(
                f"INVALIDATE_PLAN event {ev.get('event_id')} requires full re-planning via /to-plan; "
                f"no automatic absorption possible"
            )
            return result

    # Second pass: apply other actions
    original = plan
    for ev in events:
        eid = ev.get("event_id")
        if not eid:
            result.events_failed.append(f"(missing event_id): {ev.get('description', '')}")
            continue
        if eid in already:
            result.events_already_absorbed += 1
            continue
        action = ev.get("suggested_action")
        handler = _ACTION_HANDLERS.get(action)
        if handler is None:
            result.events_failed.append(f"{eid}: unknown action {action}")
            continue
        new_plan, ok, _info = handler(plan, ev)
        if not ok:
            # Treat known parse failure as audit-only fallback for non-blocking severity
            severity = ev.get("severity", "advisory")
            if severity == "blocking":
                result.events_failed.append(f"{eid}: {_info}")
                continue
            else:
                result.notes.append(f"{eid}: {_info} — falling back to audit-only")
        plan = new_plan
        result.events_absorbed += 1
        result.absorbed_event_ids.append(eid)
        result.actions[action] = result.actions.get(action, 0) + 1

    # If any event was absorbed, bump version + write changelog + ledger
    if result.events_absorbed > 0:
        plan, before, after = _bump_version(plan)
        result.plan_version_before = before
        result.plan_version_after = after
        # Insert changelog after version header
        ver_pos = plan.find("Version") if "Version" in plan else plan.find("version:")
        if ver_pos != -1:
            line_end = plan.find("\n", ver_pos) + 1
            plan = plan[:line_end] + _changelog_entry(result.absorbed_event_ids, after) + plan[line_end:]
        # Update absorbed ledger
        new_ledger = already | set(result.absorbed_event_ids)
        plan = _update_absorbed_ledger(plan, new_ledger)

    if not dry_run and plan != original:
        plan_path.write_text(plan, encoding="utf-8")

    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Absorb /implement drift events into the plan.")
    parser.add_argument("--plan", required=True)
    parser.add_argument("--drift-log", required=True)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    plan_path = Path(args.plan).resolve()
    drift_path = Path(args.drift_log).resolve()
    if not plan_path.is_file():
        print(f"ERROR: plan not found: {plan_path}", file=sys.stderr)
        return 1

    try:
        result = absorb_drift(plan_path, drift_path, dry_run=args.dry_run)
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if args.json:
        json.dump(asdict(result), sys.stdout, indent=2, default=str)
        sys.stdout.write("\n")
    else:
        print(f"plan:                  {result.plan}")
        print(f"drift_log:             {result.drift_log}")
        print(f"events total:          {result.events_total}")
        print(f"events absorbed:       {result.events_absorbed}")
        print(f"events already absorbed: {result.events_already_absorbed}")
        print(f"events failed:         {len(result.events_failed)}")
        print(f"plan version:          {result.plan_version_before} -> {result.plan_version_after}")
        if result.actions:
            print("actions:")
            for action, count in sorted(result.actions.items()):
                print(f"  {action}: {count}")
        if result.absorbed_event_ids:
            print(f"absorbed ids:          {', '.join(result.absorbed_event_ids)}")
        if result.events_failed:
            print("FAILED:")
            for f in result.events_failed:
                print(f"  - {f}")
        if result.plan_invalidated:
            print(f"PLAN INVALIDATED: {result.invalidation_reason}")
        for note in result.notes:
            print(f"NOTE: {note}")

    if result.plan_invalidated:
        return 2
    if result.events_failed:
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
