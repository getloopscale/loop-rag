#!/usr/bin/env python3
"""
check_compaction_boundary.py — INFORMATIONAL check (revised 2026-06-01).

Reports whether a blueprint declares a `## Compaction Boundary` section. The
section is OPTIONAL — the engine treats token consumption as informational
and does NOT cap scores based on its presence. The user invokes this script
voluntarily when considering a `/compact` request.

Invoked by:
  - to-plan/SKILL.md § Step 0a (only when the user explicitly requests
    compaction; never automatic)
  - automated audits that catalog blueprint structure

Behavior:
  - Read the blueprint at <blueprint-path>.
  - Emit a JSON payload reporting whether the Compaction Boundary contract
    is present, opted out, missing, or incomplete.
  - ALWAYS exit 0 when the file is readable. The script does not gate.

Output (stdout, JSON):
  {
    "blueprint": "<path>",
    "verdict": "ok" | "missing" | "incomplete" | "opted_out",
    "found_section": <bool>,
    "found_subsections": [<list>],
    "missing_subsections": [<list>],
    "reason": "<human-readable>"
  }

Exit codes:
  0  always when the file is readable (no gating)
  1  file not found / unreadable
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path


REQUIRED_SUBSECTIONS = [
    "Preserved for downstream phases",
    "Discarded (no longer required for `/to-plan`)",
    "Critical decisions captured below this point",
]

# Match `### Subsection title` exactly (case-sensitive, ignoring trailing whitespace).
_SUBSECTION_RE = re.compile(r"^###\s+(.+?)\s*$", re.MULTILINE)
_SECTION_RE = re.compile(r"^##\s+Compaction Boundary\s*$", re.MULTILINE)
_OPT_OUT_RE = re.compile(r"^compaction_boundary_required\s*:\s*false\s*$", re.MULTILINE)

# A bullet that is just a placeholder (`- <...>`, `- TODO`, `- TBD`, empty) does NOT count.
# Accepts unordered ("-", "*") AND ordered ("1.", "2.") list markers.
_PLACEHOLDER_BULLET_RE = re.compile(
    r"^\s*(?:[-*]|\d+\.)\s*(<[^>]*>|TODO|TBD|\.\.\.|—|--)\s*$",
    re.IGNORECASE,
)
_BULLET_RE = re.compile(r"^\s*(?:[-*]|\d+\.)\s+\S", re.MULTILINE)


def split_into_subsections(boundary_body: str) -> dict[str, str]:
    """Split the Compaction Boundary section body into `### Title -> body` map."""
    parts: dict[str, str] = {}
    # Find subsection headers + their start positions.
    matches = list(_SUBSECTION_RE.finditer(boundary_body))
    for i, m in enumerate(matches):
        title = m.group(1).strip()
        body_start = m.end()
        body_end = matches[i + 1].start() if i + 1 < len(matches) else len(boundary_body)
        parts[title] = boundary_body[body_start:body_end]
    return parts


def has_real_bullet(text: str) -> bool:
    """At least one bullet line that is NOT a placeholder."""
    for line in text.splitlines():
        if not _BULLET_RE.match(line):
            continue
        if _PLACEHOLDER_BULLET_RE.match(line):
            continue
        return True
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Check Compaction Boundary in a blueprint.")
    parser.add_argument("blueprint", help="Path to the blueprint markdown")
    parser.add_argument("--quiet", action="store_true", help="Suppress JSON; rely on exit code")
    args = parser.parse_args()

    path = Path(args.blueprint)
    if not path.is_file():
        print(f"ERROR: blueprint not found: {path}", file=sys.stderr)
        return 1

    try:
        text = path.read_text(encoding="utf-8")
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: cannot read {path}: {exc}", file=sys.stderr)
        return 1

    result: dict = {
        "blueprint": str(path),
        "verdict": "ok",
        "required": True,
        "found_section": False,
        "found_subsections": [],
        "missing_subsections": [],
        "reason": "",
    }

    # Opt-out via preamble.
    if _OPT_OUT_RE.search(text):
        result["required"] = False
        result["verdict"] = "opted_out"
        result["reason"] = "blueprint preamble declares compaction_boundary_required: false"
        if not args.quiet:
            json.dump(result, sys.stdout)
            sys.stdout.write("\n")
        return 0

    section = _SECTION_RE.search(text)
    if not section:
        result["verdict"] = "missing"
        result["reason"] = (
            "blueprint has no `## Compaction Boundary` section — add it OR opt out via "
            "`compaction_boundary_required: false` in the preamble"
        )
        if not args.quiet:
            json.dump(result, sys.stdout)
            sys.stdout.write("\n")
        return 0  # informational only — engine does not gate on compaction (2026-06-01)

    result["found_section"] = True
    body_start = section.end()
    # Boundary section body runs until the next `##` (level 2) header.
    next_section = re.search(r"^##\s+\S", text[body_start:], re.MULTILINE)
    body_end = body_start + next_section.start() if next_section else len(text)
    boundary_body = text[body_start:body_end]

    subsections = split_into_subsections(boundary_body)
    populated: list[str] = []
    missing: list[str] = []
    for required in REQUIRED_SUBSECTIONS:
        body = subsections.get(required)
        if body is None:
            missing.append(required)
        elif has_real_bullet(body):
            populated.append(required)
        else:
            missing.append(required)  # present but empty / placeholders only

    result["found_subsections"] = populated
    result["missing_subsections"] = missing

    if missing:
        result["verdict"] = "incomplete"
        result["reason"] = (
            f"section present but {len(missing)} of {len(REQUIRED_SUBSECTIONS)} subsections "
            f"missing or empty: {missing}"
        )
        if not args.quiet:
            json.dump(result, sys.stdout)
            sys.stdout.write("\n")
        return 0  # informational only — engine does not gate on compaction (2026-06-01)

    result["reason"] = "all subsections present with real content"
    if not args.quiet:
        json.dump(result, sys.stdout)
        sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
