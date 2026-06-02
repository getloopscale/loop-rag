#!/usr/bin/env python3
"""
absorb_findings.py — inject /deps-audit findings into the plan as ADRs + tasks.

Reads the audit markdown report, extracts CVE findings + outdated entries,
and idempotently writes:
  - New ADR per HIGH+ CVE under `## ADRs`
  - New task per finding under `## Phase Z: Dep Hardening` (created on demand)
  - Plan version bump
  - Changelog entry

Idempotent: running twice does NOT duplicate. Each insertion checks for the
CVE id (regex CVE-\\d{4}-\\d+) already in the plan.

Exit codes:
    0  absorbed cleanly (or no findings to absorb, or already absorbed)
    1  generic error (file not found, parse failure)
    2  audit report has FAIL_INSECURE verdict — proceed but warn user that
       the underlying dep version still needs bumping in /implement
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from dataclasses import dataclass, field, asdict
from pathlib import Path


# Audit report patterns
_CVE_HEADING_RE = re.compile(
    r"^###\s+(CVE-\d{4}-\d+)\s+—\s+(CRITICAL|HIGH|MEDIUM|LOW)\s*\(([^)]+)\)\s*$",
    re.MULTILINE,
)
_FIXED_IN_RE = re.compile(r"^-\s*\*\*Fixed in:\*\*\s*(.+?)\s*$", re.MULTILINE)
_PATH_RE = re.compile(r"^-\s*\*\*Path:\*\*\s*(.+?)\s*$", re.MULTILINE)
_VERDICT_RE = re.compile(r"^\*\*Verdict:\*\*\s*(\S+)", re.MULTILINE)

# Plan patterns
_PLAN_VERSION_RE = re.compile(r"^(>?\s*\*?\*?Version\*?\*?\s*)(\d+)\.(\d+)(.*?)$", re.MULTILINE)
_VERSION_FRONTMATTER_RE = re.compile(r"^(version:\s*)(\d+)\.(\d+)(.*)$", re.MULTILINE)
_ADR_SECTION_RE = re.compile(r"^##\s+ADRs\s*$", re.MULTILINE)
_NEXT_H2_RE = re.compile(r"^##\s+\S", re.MULTILINE)


SEVERITY_RANK = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1}


@dataclass
class Finding:
    cve_id: str
    severity: str
    package: str          # e.g., "npm: foo@1.2.3"
    fixed_in: str = ""
    path: str = ""

    def adr_title(self) -> str:
        return f"Mitigate {self.cve_id} in {self.package}"

    def task_title(self) -> str:
        return f"Bump {self.package} to fix {self.cve_id}"


@dataclass
class AbsorbReport:
    plan: str
    audit: str
    severity_threshold: str
    findings_total: int
    findings_above_threshold: int
    adrs_inserted: int = 0
    adrs_skipped_existing: int = 0
    tasks_inserted: int = 0
    tasks_skipped_existing: int = 0
    plan_version_before: str = ""
    plan_version_after: str = ""
    dry_run: bool = False
    inserted_cves: list[str] = field(default_factory=list)
    skipped_cves: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def parse_audit(audit_path: Path) -> tuple[list[Finding], str]:
    """Return (findings, verdict)."""
    text = audit_path.read_text(encoding="utf-8")
    verdict_match = _VERDICT_RE.search(text)
    verdict = verdict_match.group(1) if verdict_match else "UNKNOWN"

    findings: list[Finding] = []
    cve_matches = list(_CVE_HEADING_RE.finditer(text))
    for i, m in enumerate(cve_matches):
        cve_id = m.group(1)
        severity = m.group(2)
        package = m.group(3).strip()
        body_start = m.end()
        body_end = cve_matches[i + 1].start() if i + 1 < len(cve_matches) else len(text)
        body = text[body_start:body_end]
        fixed_in_m = _FIXED_IN_RE.search(body)
        path_m = _PATH_RE.search(body)
        findings.append(Finding(
            cve_id=cve_id,
            severity=severity,
            package=package,
            fixed_in=fixed_in_m.group(1).strip() if fixed_in_m else "",
            path=path_m.group(1).strip() if path_m else "",
        ))
    return findings, verdict


def above_threshold(findings: list[Finding], threshold: str) -> list[Finding]:
    threshold_rank = SEVERITY_RANK.get(threshold.upper(), 3)
    return [f for f in findings if SEVERITY_RANK.get(f.severity, 0) >= threshold_rank]


def cve_already_in_plan(plan_text: str, cve_id: str) -> bool:
    return cve_id in plan_text


def find_section_body(text: str, heading_re: re.Pattern) -> tuple[int, int] | None:
    """Return (body_start, body_end) for a level-2 heading match, or None."""
    m = heading_re.search(text)
    if not m:
        return None
    body_start = m.end()
    nxt = _NEXT_H2_RE.search(text[body_start:])
    body_end = body_start + nxt.start() if nxt else len(text)
    return body_start, body_end


def render_adr(finding: Finding, next_adr_id: str) -> str:
    return (
        f"\n### {next_adr_id} — {finding.adr_title()}\n\n"
        f"**Decision:** address {finding.cve_id} ({finding.severity}) found by `/deps-audit` "
        f"in `{finding.package}` by bumping to a fixed version.\n\n"
        f"**Rationale:** the dependency is part of this plan; leaving an unmitigated "
        f"{finding.severity} CVE in a planned dep is unacceptable.\n\n"
        f"**Alternatives considered:**\n"
        f"  - Bump to fixed range `{finding.fixed_in or '<see audit report>'}` (CHOSEN).\n"
        f"  - Pin to a vulnerable version with an explicit allowlist entry — REJECTED unless an ADR explicitly justifies the exposure (none here).\n"
        f"  - Drop the dependency entirely — DEFERRED to a future plan if reasonable substitute exists.\n\n"
        f"**Consequences:** task in `## Phase Z: Dep Hardening` performs the bump. "
        f"`/plan-confidence` must re-score after absorption to clear `plan_dep_{finding.severity.lower()}_cve` hard cap.\n\n"
        f"**Path of vulnerability:** {finding.path or '(not declared in audit)'}\n"
        f"**Source:** auto-injected by `/deps-audit-absorb` on {dt.date.today().isoformat()}.\n"
    )


def render_task(finding: Finding, task_id: str) -> str:
    return (
        f"\n### {task_id} — {finding.task_title()}\n\n"
        f"#### Objective\n\n"
        f"Bump `{finding.package}` to a version that fixes `{finding.cve_id}` "
        f"(severity: {finding.severity}). Fixed range per audit: `{finding.fixed_in or '<refer to audit report>'}`.\n\n"
        f"#### Files to edit\n\n"
        f"- Project manifest (`package.json` for npm / `pyproject.toml` for python / `go.mod` / `Cargo.toml` per stack)\n"
        f"- Lockfile (`package-lock.json` / `pnpm-lock.yaml` / `poetry.lock` / `uv.lock` / `go.sum` / `Cargo.lock`) regenerated by package manager\n\n"
        f"#### TDD\n\n"
        f"- **RED:** verify the project's existing test suite still passes pre-bump (baseline).\n"
        f"- **GREEN:** after bumping, run the full test suite — no regressions.\n"
        f"- **REFACTOR:** if breaking changes between versions, adapt call sites; document in commit.\n\n"
        f"#### Acceptance Criteria\n\n"
        f"- [ ] `{finding.package}` resolved to version in fixed range `{finding.fixed_in or '<see audit>'}`\n"
        f"- [ ] `/deps-audit {{slug}}` (re-run) no longer reports `{finding.cve_id}`\n"
        f"- [ ] Project's existing test suite passes\n\n"
        f"#### DoD (Definition of Done)\n\n"
        f"- [ ] Manifest + lockfile committed together (atomic upgrade)\n"
        f"- [ ] Audit re-run is clean for this CVE\n"
        f"- [ ] CHANGELOG.md updated (`### Security` entry per Keep a Changelog)\n\n"
        f"**Source:** auto-injected by `/deps-audit-absorb` on {dt.date.today().isoformat()}.\n"
    )


def insert_after_section(plan: str, heading_re: re.Pattern, fragment: str) -> str:
    span = find_section_body(plan, heading_re)
    if span is None:
        # Append section + fragment at end of file
        return plan.rstrip() + "\n\n" + fragment.lstrip()
    body_start, body_end = span
    return plan[:body_end] + fragment + plan[body_end:]


def ensure_dep_hardening_phase(plan: str) -> str:
    """Insert the `## Phase Z: Dep Hardening` section if missing."""
    if re.search(r"^##\s+Phase\s+Z:\s+Dep\s+Hardening\s*$", plan, re.MULTILINE):
        return plan
    fragment = (
        "\n## Phase Z: Dep Hardening\n\n"
        "Tasks injected by `/deps-audit-absorb` to address findings from `/deps-audit`. "
        "Each task bumps one dependency to a CVE-free version.\n"
    )
    # Insert right before `## Coverage Matrix` if present, else append at EOF
    cov_match = re.search(r"^##\s+Coverage Matrix\s*$", plan, re.MULTILINE)
    if cov_match:
        return plan[:cov_match.start()] + fragment + "\n" + plan[cov_match.start():]
    return plan.rstrip() + "\n" + fragment


def bump_plan_version(plan: str) -> tuple[str, str, str]:
    """Bump minor version (1.0 → 1.1). Returns (new_plan, before, after)."""
    fm_match = _VERSION_FRONTMATTER_RE.search(plan)
    if fm_match:
        major, minor = int(fm_match.group(2)), int(fm_match.group(3))
        before = f"{major}.{minor}"
        after = f"{major}.{minor + 1}"
        new_plan = (
            plan[:fm_match.start()]
            + f"{fm_match.group(1)}{major}.{minor + 1}{fm_match.group(4)}"
            + plan[fm_match.end():]
        )
        return new_plan, before, after
    ver_match = _PLAN_VERSION_RE.search(plan)
    if ver_match:
        major, minor = int(ver_match.group(2)), int(ver_match.group(3))
        before = f"{major}.{minor}"
        after = f"{major}.{minor + 1}"
        new_plan = (
            plan[:ver_match.start()]
            + f"{ver_match.group(1)}{major}.{minor + 1}{ver_match.group(4)}"
            + plan[ver_match.end():]
        )
        return new_plan, before, after
    return plan, "(unknown)", "(unchanged)"


def next_adr_id(plan: str) -> str:
    """Find the next available D{N} id."""
    ids = re.findall(r"^###\s+D(\d+)\b", plan, re.MULTILINE)
    if not ids:
        return "D1"
    return f"D{max(int(i) for i in ids) + 1}"


def next_task_id(plan: str) -> str:
    """Find the next available T-deps.{N} id (namespaced to avoid colliding with planned tasks)."""
    ids = re.findall(r"^###\s+T-deps\.(\d+)\b", plan, re.MULTILINE)
    if not ids:
        return "T-deps.1"
    return f"T-deps.{max(int(i) for i in ids) + 1}"


def absorb(
    plan_path: Path, audit_path: Path, severity: str = "HIGH", dry_run: bool = False,
) -> AbsorbReport:
    plan = plan_path.read_text(encoding="utf-8")
    findings, verdict = parse_audit(audit_path)
    above = above_threshold(findings, severity)

    report = AbsorbReport(
        plan=str(plan_path), audit=str(audit_path),
        severity_threshold=severity.upper(),
        findings_total=len(findings),
        findings_above_threshold=len(above),
        dry_run=dry_run,
    )

    if verdict == "FAIL_INSECURE":
        report.notes.append("audit verdict is FAIL_INSECURE — plan absorption is correct, but /implement must perform the actual version bumps")

    if not above:
        report.notes.append("no findings above threshold; plan unchanged")
        return report

    original_plan = plan
    for finding in above:
        if cve_already_in_plan(plan, finding.cve_id):
            report.adrs_skipped_existing += 1
            report.tasks_skipped_existing += 1
            report.skipped_cves.append(finding.cve_id)
            continue
        # Ensure Phase Z exists
        plan = ensure_dep_hardening_phase(plan)
        # Insert ADR
        adr_id = next_adr_id(plan)
        plan = insert_after_section(plan, _ADR_SECTION_RE, render_adr(finding, adr_id))
        report.adrs_inserted += 1
        # Insert task (under Phase Z)
        task_id = next_task_id(plan)
        phase_re = re.compile(r"^##\s+Phase\s+Z:\s+Dep\s+Hardening\s*$", re.MULTILINE)
        plan = insert_after_section(plan, phase_re, render_task(finding, task_id))
        report.tasks_inserted += 1
        report.inserted_cves.append(finding.cve_id)

    # Bump version + changelog entry
    if report.adrs_inserted > 0:
        plan, before, after = bump_plan_version(plan)
        report.plan_version_before = before
        report.plan_version_after = after
        changelog = (
            f"\n> **v{after} changelog ({dt.date.today().isoformat()}):** absorbed "
            f"{report.adrs_inserted} finding(s) from `/deps-audit`: "
            f"{', '.join(report.inserted_cves)}.\n"
        )
        # Insert changelog after the version line at top of file
        if "Version" in plan or "version:" in plan:
            ver_pos = max(plan.find("Version"), plan.find("version:"))
            line_end = plan.find("\n", ver_pos) + 1 if ver_pos != -1 else 0
            plan = plan[:line_end] + changelog + plan[line_end:]

    if not dry_run and plan != original_plan:
        plan_path.write_text(plan, encoding="utf-8")

    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Inject /deps-audit findings into a plan.")
    parser.add_argument("--plan", required=True, help="path to the plan markdown")
    parser.add_argument("--audit", required=True, help="path to the audit report markdown")
    parser.add_argument("--severity", default="HIGH",
                        choices=["CRITICAL", "HIGH", "MEDIUM", "LOW"])
    parser.add_argument("--dry-run", action="store_true",
                        help="parse + compute changes but do NOT write")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    plan_path = Path(args.plan).resolve()
    audit_path = Path(args.audit).resolve()
    if not plan_path.is_file():
        print(f"ERROR: plan not found: {plan_path}", file=sys.stderr)
        return 1
    if not audit_path.is_file():
        print(f"ERROR: audit not found: {audit_path}", file=sys.stderr)
        return 1

    try:
        report = absorb(plan_path, audit_path, severity=args.severity, dry_run=args.dry_run)
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if args.json:
        json.dump(asdict(report), sys.stdout, indent=2, default=str)
        sys.stdout.write("\n")
    else:
        print(f"plan:                  {report.plan}")
        print(f"audit:                 {report.audit}")
        print(f"severity threshold:    {report.severity_threshold}")
        print(f"findings total:        {report.findings_total}")
        print(f"findings above:        {report.findings_above_threshold}")
        print(f"adrs inserted:         {report.adrs_inserted}")
        print(f"adrs skipped:          {report.adrs_skipped_existing}")
        print(f"tasks inserted:        {report.tasks_inserted}")
        print(f"tasks skipped:         {report.tasks_skipped_existing}")
        print(f"plan version:          {report.plan_version_before} -> {report.plan_version_after}")
        if report.inserted_cves:
            print(f"inserted CVEs:         {', '.join(report.inserted_cves)}")
        if report.skipped_cves:
            print(f"skipped (already in):  {', '.join(report.skipped_cves)}")
        for note in report.notes:
            print(f"NOTE: {note}")

    # exit 2 when audit had FAIL_INSECURE — surfacing that the dep version
    # bump still needs to happen in /implement
    if any("FAIL_INSECURE" in n for n in report.notes):
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
