#!/usr/bin/env python3
"""Compute the next semver version from current tag + bump level.

Bump-level resolution:
- Explicit: --bump {major,minor,patch} wins.
- Auto: derive from CHANGELOG.md [Unreleased] sections.
  - major: ### Removed non-empty OR any ### Changed entry starts with 'BREAKING:'
  - minor: ### Added non-empty AND no major trigger
  - patch: only ### Fixed / ### Security entries
  - ambiguous: prints 'AMBIGUOUS' to stdout, exits 3.

Usage:
    python3 compute_next_version.py --current v1.2.3 --bump auto --changelog CHANGELOG.md

Exit codes:
    0 — printed next version (e.g. '1.2.4')
    2 — error (invalid current tag, etc.)
    3 — bump cannot be derived; user must specify
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path


SEMVER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$")


def parse_semver(tag: str) -> tuple[int, int, int]:
    m = SEMVER_RE.match(tag.strip())
    if not m:
        print(f"invalid semver tag: {tag}", file=sys.stderr)
        sys.exit(2)
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def extract_unreleased_subsections(changelog: Path) -> dict[str, list[str]]:
    text = changelog.read_text(encoding="utf-8")
    match = re.search(
        r"^##\s+\[Unreleased\][^\n]*\n(.*?)(?=^##\s+\[|\Z)",
        text,
        re.MULTILINE | re.DOTALL,
    )
    if not match:
        return {}

    body = match.group(1)
    sections: dict[str, list[str]] = {}
    current: str | None = None
    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("### "):
            current = stripped[4:].strip()
            sections.setdefault(current, [])
        elif current and stripped.startswith("- "):
            sections[current].append(stripped[2:].strip())
    return {k: v for k, v in sections.items() if v}


def derive_bump(unreleased: dict[str, list[str]]) -> str | None:
    if not unreleased:
        return None

    removed = unreleased.get("Removed", [])
    changed = unreleased.get("Changed", [])
    added = unreleased.get("Added", [])
    fixed = unreleased.get("Fixed", [])
    security = unreleased.get("Security", [])

    breaking_in_changed = any(c.upper().startswith("BREAKING:") for c in changed)
    if removed or breaking_in_changed:
        return "major"
    if added:
        return "minor"
    if fixed or security:
        return "patch"
    return None


PRERELEASE_COUNTER_RE = re.compile(r"^(?P<label>[0-9A-Za-z-]+)\.(?P<n>\d+)$")


def parse_prerelease(tag: str) -> str | None:
    """Return the `-rc.N`-style prerelease of a tag, or None."""
    m = re.match(r"^v?\d+\.\d+\.\d+-(?P<pre>[0-9A-Za-z.-]+)$", tag.strip())
    return m.group("pre") if m else None


def bump_version(current: tuple[int, int, int], level: str, prerelease: str | None = None) -> str:
    """Compute the next version.

    When the current tag sits on a counted prerelease line (`0.0.0-rc.86`) and the bump
    is `patch`, the next version is the next COUNTER value, not a core bump. A project
    that has cut 86 consecutive `-rc.N` releases is iterating toward a target version;
    emitting `0.0.1` there would silently declare it out of release-candidate status —
    a semantic claim the bump level never made.

    `minor` / `major` still bump the core and drop the prerelease: asking for a different
    target version IS the deliberate act of leaving the line.
    """
    major, minor, patch = current
    if level == "major":
        return f"{major + 1}.0.0"
    if level == "minor":
        return f"{major}.{minor + 1}.0"
    if level == "patch":
        if prerelease:
            m = PRERELEASE_COUNTER_RE.match(prerelease)
            if m:
                return f"{major}.{minor}.{patch}-{m.group('label')}.{int(m.group('n')) + 1}"
        return f"{major}.{minor}.{patch + 1}"
    print(f"invalid bump level: {level}", file=sys.stderr)
    sys.exit(2)


def main() -> int:
    parser = argparse.ArgumentParser(description="Compute next semver from current tag + bump.")
    parser.add_argument("--current", required=True, help="Current version tag (v1.2.3 or 1.2.3).")
    parser.add_argument(
        "--bump",
        default="auto",
        choices=("auto", "major", "minor", "patch"),
        help="Bump level. 'auto' derives from CHANGELOG.",
    )
    parser.add_argument("--changelog", type=Path, default=Path("CHANGELOG.md"))
    args = parser.parse_args()

    current = parse_semver(args.current)

    if args.bump == "auto":
        if not args.changelog.exists():
            print(f"changelog not found for auto-bump: {args.changelog}", file=sys.stderr)
            return 2
        unreleased = extract_unreleased_subsections(args.changelog)
        derived = derive_bump(unreleased)
        if derived is None:
            print("AMBIGUOUS")
            return 3
        bump = derived
    else:
        bump = args.bump

    next_version = bump_version(current, bump, prerelease=parse_prerelease(args.current))
    print(next_version)
    return 0


if __name__ == "__main__":
    sys.exit(main())
