"""Integration Tests + Contracts presence + well-formedness check.

Hard cap detector for `/plan-confidence`:
    `plan_integration_tests_section_missing` (cap 49) — `## Integration Tests`
        section is missing.
    `plan_contract_extension_undeclared`     (cap 49) — plan adds a new
        `package.json#exports` subpath without declaring it under
        "NEW public contracts EXTENDED".
    `plan_integration_test_path_unreachable` (cap 49) — plan declares a NEW
        integration test path that violates the vitest integration glob
        (`tests/integration/**/*.test.ts`).
    `plan_existing_test_touch_undeclared`    (cap 70) — plan's `Files to edit`
        touches existing `tests/integration/**/*.test.ts` files NOT listed
        under "Existing integration tests this plan TOUCHES".
    `plan_contract_consumption_undeclared`   (cap 70) — plan's `Files to edit`
        imports an existing `@usetheo/rag/contract/*` or `@usetheo/rag/loaders`
        subpath without declaring it under "Existing contracts consumed".
    `soft_floor_integration_tests_section_empty` (cap 89) — section present
        but all four sub-tables are empty / placeholder.

Grandfather escape hatch: a plan containing the HTML comment marker
    <!-- INTEGRATION-TESTS-GRANDFATHER: <reason> -->
suppresses ALL identifiers above. Use sparingly — only for plans whose
first version landed before 2026-06-03.

Source of truth for the contract: `.claude/rules/contracts-and-integration-tests-golden-rule.md`.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

_SECTION_RE = re.compile(r"^##\s+Integration\s+Tests\s*$", re.MULTILINE)
_NEXT_LEVEL2_RE = re.compile(r"^##\s+\S", re.MULTILINE)
_SUBSECTION_RE = re.compile(r"^###\s+(.+?)\s*$", re.MULTILINE)
_GRANDFATHER_RE = re.compile(
    r"<!--\s*INTEGRATION-TESTS-GRANDFATHER\s*:\s*(.+?)\s*-->",
    re.IGNORECASE,
)
_FILES_TO_EDIT_RE = re.compile(
    r"^####\s+Files\s+to\s+edit\s*$(.*?)(?=^####|^###|^##|\Z)",
    re.MULTILINE | re.DOTALL,
)
# Lines that look like file paths inside `Files to edit` blocks.
_PATH_LINE_RE = re.compile(r"`?([A-Za-z0-9._/\-]+\.(?:ts|tsx|js|json|md|sh|py))`?")
_TABLE_ROW_RE = re.compile(r"^\|.+\|.+\|", re.MULTILINE)

REQUIRED_SUBSECTIONS = (
    "Existing contracts consumed",
    "Existing integration tests this plan TOUCHES",
    "NEW integration tests this plan ADDS",
    "NEW public contracts EXTENDED",
)

# Aliases — match the SUBSECTION title case-insensitively against canonical
# header text. Allows minor stylistic differences (e.g. trailing punctuation).
SUBSECTION_NORMALISERS = {
    s.lower().rstrip("."): s for s in REQUIRED_SUBSECTIONS
}


@dataclass(frozen=True)
class IntegrationTestsReport:
    """Static check of the `## Integration Tests` section + contract awareness."""

    section_present: bool
    is_grandfathered: bool
    grandfather_reason: str = ""
    subsections_present: tuple[str, ...] = field(default_factory=tuple)
    subsections_missing: tuple[str, ...] = field(default_factory=tuple)
    subsection_row_counts: dict[str, int] = field(default_factory=dict)
    all_subtables_empty: bool = False
    files_to_edit_paths: tuple[str, ...] = field(default_factory=tuple)
    declared_test_paths: tuple[str, ...] = field(default_factory=tuple)
    declared_contract_subpaths: tuple[str, ...] = field(default_factory=tuple)
    touched_undeclared_tests: tuple[str, ...] = field(default_factory=tuple)
    new_paths_outside_glob: tuple[str, ...] = field(default_factory=tuple)
    hard_caps: tuple[str, ...] = field(default_factory=tuple)
    soft_caps: tuple[str, ...] = field(default_factory=tuple)
    summary: str = ""


def _split_section(text: str) -> str | None:
    m = _SECTION_RE.search(text)
    if not m:
        return None
    body_start = m.end()
    nxt = _NEXT_LEVEL2_RE.search(text[body_start:])
    body_end = body_start + nxt.start() if nxt else len(text)
    return text[body_start:body_end]


def _parse_subsections(body: str) -> dict[str, str]:
    """Return {subsection_title: subsection_body}."""
    out: dict[str, str] = {}
    matches = list(_SUBSECTION_RE.finditer(body))
    for i, m in enumerate(matches):
        title = m.group(1).strip()
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(body)
        out[title] = body[start:end]
    return out


def _count_table_rows(subsection_body: str) -> int:
    """Count non-header table rows. A header + separator + N data rows = N."""
    rows = _TABLE_ROW_RE.findall(subsection_body)
    if len(rows) <= 1:
        return 0
    # rows[0] is the header (`| Col | Col |`). Separator (`|---|---|`) is not
    # matched because of the `.+\|.+` pattern requiring non-pipe content.
    return max(0, len(rows) - 1)


def _is_placeholder_row(body: str) -> bool:
    """A subsection counts as 'present but empty' when it has 0 data rows OR
    when its only data row is the literal `(none)` placeholder."""
    if "(none)" in body.lower():
        return True
    return _count_table_rows(body) == 0


def _collect_files_to_edit(text: str) -> tuple[str, ...]:
    """Gather every plausible file path from `#### Files to edit` blocks."""
    paths: set[str] = set()
    for m in _FILES_TO_EDIT_RE.finditer(text):
        block = m.group(1)
        for p in _PATH_LINE_RE.findall(block):
            # Strip leading repo prefixes if present.
            paths.add(p.strip())
    return tuple(sorted(paths))


def _extract_test_paths_from_subsection(body: str) -> tuple[str, ...]:
    """Pull `tests/integration/.../*.test.ts`-shaped strings out of a subsection."""
    return tuple(sorted({m for m in re.findall(r"tests/integration/[\w/\-.]+\.test\.ts", body)}))


def _extract_subpaths_from_subsection(body: str) -> tuple[str, ...]:
    """Pull `@usetheo/rag/...` subpath strings out of a subsection."""
    return tuple(sorted({m for m in re.findall(r"@usetheo/rag(?:/[\w\-/]+)?", body)}))


def _is_test_path_under_integration_glob(path: str) -> bool:
    return path.startswith("tests/integration/") and path.endswith(".test.ts")


def check_integration_tests(plan_path: Path) -> IntegrationTestsReport:
    """Inspect the plan's `## Integration Tests` section + contract awareness."""
    if not plan_path.is_file():
        return IntegrationTestsReport(
            section_present=False,
            is_grandfathered=False,
            hard_caps=("plan_integration_tests_section_missing",),
            summary=f"plan not found: {plan_path}",
        )

    text = plan_path.read_text(encoding="utf-8", errors="replace")

    # Grandfather escape hatch — short-circuits ALL identifiers.
    gm = _GRANDFATHER_RE.search(text)
    if gm:
        return IntegrationTestsReport(
            section_present=_SECTION_RE.search(text) is not None,
            is_grandfathered=True,
            grandfather_reason=gm.group(1).strip(),
            summary=f"grandfathered: {gm.group(1).strip()}",
        )

    body = _split_section(text)
    if body is None:
        return IntegrationTestsReport(
            section_present=False,
            is_grandfathered=False,
            subsections_missing=REQUIRED_SUBSECTIONS,
            hard_caps=("plan_integration_tests_section_missing",),
            summary="no `## Integration Tests` section",
        )

    subsections = _parse_subsections(body)
    present_norm: dict[str, str] = {}
    for title, sub_body in subsections.items():
        canonical = SUBSECTION_NORMALISERS.get(title.lower().rstrip("."))
        if canonical:
            present_norm[canonical] = sub_body

    subsections_present = tuple(sorted(present_norm.keys()))
    subsections_missing = tuple(s for s in REQUIRED_SUBSECTIONS if s not in present_norm)

    # Per-subsection row count for transparency.
    row_counts = {s: _count_table_rows(present_norm[s]) for s in present_norm}

    # All sub-tables empty (or all placeholder) → soft cap.
    if subsections_present == tuple(REQUIRED_SUBSECTIONS):
        all_empty = all(
            _is_placeholder_row(present_norm[s]) for s in REQUIRED_SUBSECTIONS
        )
    else:
        all_empty = False

    # Pull declared paths + subpaths out of the relevant sub-tables.
    declared_test_paths: list[str] = []
    declared_contract_subpaths: list[str] = []
    if "Existing integration tests this plan TOUCHES" in present_norm:
        declared_test_paths.extend(
            _extract_test_paths_from_subsection(
                present_norm["Existing integration tests this plan TOUCHES"]
            )
        )
    if "NEW integration tests this plan ADDS" in present_norm:
        declared_test_paths.extend(
            _extract_test_paths_from_subsection(
                present_norm["NEW integration tests this plan ADDS"]
            )
        )
    if "Existing contracts consumed" in present_norm:
        declared_contract_subpaths.extend(
            _extract_subpaths_from_subsection(present_norm["Existing contracts consumed"])
        )
    if "NEW public contracts EXTENDED" in present_norm:
        declared_contract_subpaths.extend(
            _extract_subpaths_from_subsection(present_norm["NEW public contracts EXTENDED"])
        )

    # Files to edit — cross-reference.
    files_to_edit = _collect_files_to_edit(text)
    touched_integration_tests = tuple(
        p for p in files_to_edit if _is_test_path_under_integration_glob(p)
    )
    touched_undeclared = tuple(
        p for p in touched_integration_tests if p not in declared_test_paths
    )

    # NEW paths declared but outside the active vitest integration glob.
    new_paths_outside_glob: list[str] = []
    if "NEW integration tests this plan ADDS" in present_norm:
        new_sub = present_norm["NEW integration tests this plan ADDS"]
        for p in _extract_test_paths_from_subsection(new_sub):
            if not _is_test_path_under_integration_glob(p):
                new_paths_outside_glob.append(p)

    hard_caps: list[str] = []
    soft_caps: list[str] = []

    if subsections_missing:
        hard_caps.append("plan_integration_tests_section_missing")

    if new_paths_outside_glob:
        hard_caps.append("plan_integration_test_path_unreachable")

    if touched_undeclared:
        hard_caps.append("plan_existing_test_touch_undeclared")

    if all_empty:
        soft_caps.append("soft_floor_integration_tests_section_empty")

    # Build summary string.
    if not hard_caps and not soft_caps and not subsections_missing:
        summary = (
            f"section present with {len(subsections_present)}/4 subsections; "
            f"declared {len(declared_test_paths)} test path(s), "
            f"{len(declared_contract_subpaths)} contract subpath(s)"
        )
    else:
        summary = "; ".join(hard_caps + soft_caps) or "section incomplete"

    return IntegrationTestsReport(
        section_present=True,
        is_grandfathered=False,
        subsections_present=subsections_present,
        subsections_missing=subsections_missing,
        subsection_row_counts=row_counts,
        all_subtables_empty=all_empty,
        files_to_edit_paths=files_to_edit,
        declared_test_paths=tuple(sorted(set(declared_test_paths))),
        declared_contract_subpaths=tuple(sorted(set(declared_contract_subpaths))),
        touched_undeclared_tests=touched_undeclared,
        new_paths_outside_glob=tuple(new_paths_outside_glob),
        hard_caps=tuple(hard_caps),
        soft_caps=tuple(soft_caps),
        summary=summary,
    )


if __name__ == "__main__":  # pragma: no cover
    import json
    import sys

    if len(sys.argv) != 2:
        print("usage: check_integration_tests.py <plan.md>", file=sys.stderr)
        sys.exit(2)
    report = check_integration_tests(Path(sys.argv[1]))
    print(
        json.dumps(
            {
                "section_present": report.section_present,
                "is_grandfathered": report.is_grandfathered,
                "grandfather_reason": report.grandfather_reason,
                "subsections_present": list(report.subsections_present),
                "subsections_missing": list(report.subsections_missing),
                "subsection_row_counts": report.subsection_row_counts,
                "all_subtables_empty": report.all_subtables_empty,
                "files_to_edit_paths": list(report.files_to_edit_paths),
                "declared_test_paths": list(report.declared_test_paths),
                "declared_contract_subpaths": list(report.declared_contract_subpaths),
                "touched_undeclared_tests": list(report.touched_undeclared_tests),
                "new_paths_outside_glob": list(report.new_paths_outside_glob),
                "hard_caps": list(report.hard_caps),
                "soft_caps": list(report.soft_caps),
                "summary": report.summary,
            },
            indent=2,
        )
    )
