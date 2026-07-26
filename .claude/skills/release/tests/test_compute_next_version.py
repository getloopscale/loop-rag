"""Tests for compute_next_version.py — including the prerelease-line convention."""
from __future__ import annotations

import pytest

from compute_next_version import bump_version, parse_semver


def test_parse_accepts_plain_and_v_prefixed() -> None:
    assert parse_semver("1.2.3") == (1, 2, 3)
    assert parse_semver("v1.2.3") == (1, 2, 3)


@pytest.mark.parametrize(
    ("current", "bump", "expected"),
    [
        ("v1.2.3", "patch", "1.2.4"),
        ("v1.2.3", "minor", "1.3.0"),
        ("v1.2.3", "major", "2.0.0"),
    ],
)
def test_bump_core_semver(current: str, bump: str, expected: str) -> None:
    assert bump_version(parse_semver(current), bump) == expected


def test_prerelease_line_increments_the_counter_not_the_core() -> None:
    """A project on a running `-rc.N` line must stay on it.

    Regression: `bump_version` dropped the prerelease and bumped the core, so
    `v0.0.0-rc.86` + patch produced `0.0.1`. This repo has cut **86 consecutive**
    `0.0.0-rc.N` releases; emitting `0.0.1` would silently declare the project out of
    release-candidate status — a semantic claim nobody made. The next version on an
    established prerelease line is the next counter value.
    """
    assert bump_version(parse_semver("v0.0.0-rc.86"), "patch", prerelease="rc.86") == "0.0.0-rc.87"
    assert bump_version(parse_semver("v0.0.0-rc.9"), "patch", prerelease="rc.9") == "0.0.0-rc.10"


def test_prerelease_ignored_when_bump_is_major_or_minor() -> None:
    """Leaving the prerelease line is a deliberate act, so major/minor still bump core.

    `-rc.N` counts iterations WITHIN a target version; asking for a minor/major is asking
    for a different target, which legitimately resets the line.
    """
    assert bump_version(parse_semver("v0.0.0-rc.86"), "minor", prerelease="rc.86") == "0.1.0"
    assert bump_version(parse_semver("v0.0.0-rc.86"), "major", prerelease="rc.86") == "1.0.0"
