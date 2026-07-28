"""Tests for check_acceptance_criteria — AC/DoD inventory + enforcement (GAP 1+2)."""
from __future__ import annotations

import subprocess
from pathlib import Path

from check_acceptance_criteria import categorize, check_acceptance_criteria, parse_criteria

PLAN = """# Plan: X

## Phase 1: Foo

### T1.1 — Bar

#### Acceptance Criteria
- [ ] Pass: coverage — `npm run coverage` >= 90% on changed files
- [ ] Pass: lint — zero warnings
- [ ] Pass: size — every changed file <= 500 lines
- [ ] Backward compatibility preserved across public API

#### DoD
- [ ] All tests passing
- [ ] Zero type errors

## Global Definition of Done
- [ ] CHANGELOG.md updated under [Unreleased]
- [ ] Runtime-metric proof — counter observed non-zero
"""


def _git(repo: Path, *a: str) -> str:
    return subprocess.run(["git", "-C", str(repo), *a],
                          capture_output=True, text=True, check=True).stdout


def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "r"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.email", "t@t.t")
    _git(repo, "config", "user.name", "t")
    return repo


def _commit(repo: Path, rel: str, content: str) -> str:
    p = repo / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding="utf-8")
    _git(repo, "add", rel)
    _git(repo, "commit", "-q", "-m", "c")
    return _git(repo, "rev-parse", "HEAD").strip()


def test_parse_extracts_all_checkboxes(tmp_path: Path) -> None:
    plan = tmp_path / "p.md"
    plan.write_text(PLAN, encoding="utf-8")
    criteria = parse_criteria(plan)
    texts = [c.text for c in criteria]
    assert any("coverage" in t for t in texts)
    assert any("Backward compatibility" in t for t in texts)
    assert any("CHANGELOG" in t for t in texts)
    assert len(criteria) == 8


def test_categorize_maps_known_patterns() -> None:
    assert categorize("Pass: coverage >= 90%") == "coverage"
    assert categorize("every changed file <= 500 lines") == "file_size"
    assert categorize("Backward compatibility preserved") == "backward_compat"
    assert categorize("CHANGELOG.md updated") == "changelog"
    assert categorize("Runtime-metric proof — counter non-zero") == "runtime_metric"
    assert categorize("Zero type errors") == "typecheck"


def test_file_size_violation_is_high_finding(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    # 501-line file violates the "<= 500 lines" criterion.
    sha = _commit(repo, "src/big.py", "x = 1\n" * 501)
    plan = repo / "p.md"
    plan.write_text(PLAN, encoding="utf-8")
    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha])
    codes = [f.code for f in report.findings]
    assert "file_size_exceeded" in codes
    assert report.has_high_or_blocker is True


def test_file_size_pass_when_within_budget(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    sha = _commit(repo, "src/ok.py", "x = 1\n" * 10)
    plan = repo / "p.md"
    plan.write_text(PLAN, encoding="utf-8")
    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha])
    assert "file_size_exceeded" not in [f.code for f in report.findings]


def test_changelog_criterion_unmet_is_flagged(tmp_path: Path) -> None:
    repo = _repo(tmp_path)
    sha = _commit(repo, "src/ok.py", "x = 1\n")  # CHANGELOG NOT touched
    plan = repo / "p.md"
    plan.write_text(PLAN, encoding="utf-8")
    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha])
    assert "changelog_not_updated" in [f.code for f in report.findings]


def test_non_auto_verifiable_criteria_surfaced(tmp_path: Path) -> None:
    """Backward-compat is not machine-checkable — it must be surfaced, not silently
    accepted as a ticked box."""
    repo = _repo(tmp_path)
    sha = _commit(repo, "CHANGELOG.md", "# Changelog\n")
    plan = repo / "p.md"
    plan.write_text(PLAN, encoding="utf-8")
    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha])
    codes = [f.code for f in report.findings]
    assert "criterion_requires_human_evidence" in codes


def test_no_criteria_returns_skip(tmp_path: Path) -> None:
    plan = tmp_path / "empty.md"
    plan.write_text("# Plan\n\n## Goal\nDo a thing.\n", encoding="utf-8")
    report = check_acceptance_criteria(plan, repo_root=None, shas=None)
    assert report.total_criteria == 0
    assert report.status == "SKIP"


def test_generated_and_append_only_files_are_exempt_from_size_budget(tmp_path: Path) -> None:
    """Lockfiles and CHANGELOG.md must never be size-flagged.

    Regression: the budget was applied to EVERY changed file. A lockfile is
    generated, and Unbreakable Rule 6 *requires* CHANGELOG.md to grow by
    appending — capping its size makes two unbreakable rules contradict each
    other, and makes every milestone that touches either file fail the gate.
    """
    repo = _repo(tmp_path)
    plan = tmp_path / "p.md"
    plan.write_text(PLAN, encoding="utf-8")

    big = "x\n" * 900
    sha = _commit(repo, "pnpm-lock.yaml", big)
    sha2 = _commit(repo, "CHANGELOG.md", big)

    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha, sha2])

    sized = [f for f in report.findings if f.code == "file_size_exceeded"]
    assert sized == [], f"generated/append-only files must not be size-flagged: {sized}"


def test_preexisting_oversized_file_that_shrank_is_not_flagged(tmp_path: Path) -> None:
    """The gate catches regressions this milestone introduced, not inherited debt.

    A source file that was already over budget and got SMALLER is net-negative —
    exactly what a plan means by "no net growth allowed". Flagging it forces
    milestones to either bundle an unrelated refactor (violating "one milestone,
    one release cut") or to ship with a red gate.
    """
    repo = _repo(tmp_path)
    plan = tmp_path / "p.md"
    plan.write_text(PLAN, encoding="utf-8")

    _commit(repo, "src/big.ts", "a\n" * 900)          # pre-existing, over budget
    shrunk = _commit(repo, "src/big.ts", "a\n" * 850)  # this milestone: -50 lines

    report = check_acceptance_criteria(plan, repo_root=repo, shas=[shrunk])

    sized = [f for f in report.findings if f.code == "file_size_exceeded"]
    assert sized == [], f"a file that shrank must not be flagged as a size regression: {sized}"


def test_oversized_file_that_grew_is_still_flagged(tmp_path: Path) -> None:
    """The complement: growth past the budget IS this milestone's regression."""
    repo = _repo(tmp_path)
    plan = tmp_path / "p.md"
    plan.write_text(PLAN, encoding="utf-8")

    _commit(repo, "src/big.ts", "a\n" * 900)
    grew = _commit(repo, "src/big.ts", "a\n" * 950)

    report = check_acceptance_criteria(plan, repo_root=repo, shas=[grew])

    sized = [f for f in report.findings if f.code == "file_size_exceeded"]
    assert len(sized) == 1, f"growth past budget must still be flagged, got: {sized}"


def test_file_scoped_size_criterion_applies_only_to_that_file(tmp_path: Path) -> None:
    """`size — `env-guard.ts` <= 120 lines` bounds env-guard.ts, not every changed file.

    Regression: the parser pulled the NUMBER out of the criterion and applied it as a
    global ceiling. v9-M1 wrote a criterion scoped to one small new module; the gate
    then failed the slice over `app.ts` (725 lines, pre-existing), the ADR document
    (235), and the entrypoint itself — while the actual target, env-guard.ts at 110
    lines, was comfortably inside its budget. A plan that sets a tight bound on ONE
    file must not thereby impose that bound on the whole repo.
    """
    repo = _repo(tmp_path)
    plan = tmp_path / "p.md"
    plan.write_text(
        "# Plan\n\n## Phase 1\n\n### T1.1 — X\n\n#### Acceptance Criteria\n"
        "- [ ] Pass: size — `env-guard.ts` <= 120 lines\n",
        encoding="utf-8",
    )

    _commit(repo, "src/env-guard.ts", "x\n" * 110)          # the target, within budget
    # 300 lines: over the criterion's 120 but under the 500-line global default, so the
    # ONLY thing that could flag it is the scoped budget leaking out of its file.
    sha = _commit(repo, "src/app.ts", "y\n" * 300)

    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha])

    offenders = [f for f in report.findings if f.code == "file_size_exceeded"]
    assert offenders == [], f"a file-scoped budget must not bound other files: {offenders}"


def test_file_scoped_size_criterion_still_flags_its_own_target(tmp_path: Path) -> None:
    """The complement: the named file IS bound by its own budget."""
    repo = _repo(tmp_path)
    plan = tmp_path / "p.md"
    plan.write_text(
        "# Plan\n\n## Phase 1\n\n### T1.1 — X\n\n#### Acceptance Criteria\n"
        "- [ ] Pass: size — `env-guard.ts` <= 120 lines\n",
        encoding="utf-8",
    )

    _commit(repo, "src/env-guard.ts", "x\n" * 50)
    sha = _commit(repo, "src/env-guard.ts", "x\n" * 200)     # grew past its own budget

    report = check_acceptance_criteria(plan, repo_root=repo, shas=[sha])

    offenders = [f for f in report.findings if f.code == "file_size_exceeded"]
    assert len(offenders) == 1, f"the named target must still be bound: {offenders}"


# ── #135 — citacao de regra confundida com nome de arquivo de escopo ─────────────────
#
# `_SCOPED_FILE_RE` casava QUALQUER token pontilhado entre crases. Um criterio que cita
# a regra de onde o limite veio — "per `.claude/rules/architecture.md`" — registrava um
# orcamento contra um documento markdown que nunca sera um arquivo alterado, E, pior,
# perdia o limite GLOBAL: o `if named:` desviava para o ramo por-arquivo e `global_limit`
# ficava no default de 500. Um plano que APERTA o teto para 300 acabava afrouxando-o
# para 500 so por citar a fonte.
#
# O sinal que distingue alvo de citacao nao e a extensao — um plano pode legitimamente
# limitar um `.md`. E a PREPOSICAO que precede: "per X" / "in X" / "under X" citam;
# um nome solto e alvo.
def test_regra_citada_nao_vira_escopo_e_nao_perde_o_teto_global() -> None:
    from check_acceptance_criteria import Criterion, _file_size_budgets

    c = Criterion(
        text="size — every changed file <= 300 lines, per `.claude/rules/architecture.md`",
        category="file_size",
    )

    global_limit, per_file = _file_size_budgets([c])

    assert global_limit == 300, f"o teto global foi perdido: {global_limit}"
    assert per_file == {}, f"a regra citada virou escopo: {per_file}"


def test_alvo_real_convive_com_regra_citada_na_mesma_linha() -> None:
    # A forma que ja esta viva no plano do v9-M1: um alvo real E uma citacao, juntos.
    from check_acceptance_criteria import Criterion, _file_size_budgets

    c = Criterion(
        text="size — `env-guard.ts` <= 120 lines (well under the 500-line budget in `.claude/rules/architecture.md`)",
        category="file_size",
    )

    global_limit, per_file = _file_size_budgets([c])

    assert per_file == {"env-guard.ts": 120}, per_file
    assert "architecture.md" not in per_file
