"""Tests for flip_milestone_checkbox.py."""
from __future__ import annotations

import subprocess
from pathlib import Path

from flip_milestone_checkbox import flip


def test_flips_unchecked_milestone(roadmap_pre_flip: Path) -> None:
    text = roadmap_pre_flip.read_text(encoding="utf-8")
    new_text, status = flip(text, "M2")
    assert status == "flipped"
    assert "### M2 — [x] Streaming" in new_text
    # Untouched milestones keep their state
    assert "### M0 — [x] Skeleton" in new_text
    assert "### M3 — [ ] Quotas" in new_text


def test_idempotent_when_already_x(roadmap_pre_flip: Path) -> None:
    text = roadmap_pre_flip.read_text(encoding="utf-8")
    new_text, status = flip(text, "M0")
    assert status == "already-x"
    assert new_text == text


def test_returns_not_found_for_missing_milestone(roadmap_pre_flip: Path) -> None:
    text = roadmap_pre_flip.read_text(encoding="utf-8")
    new_text, status = flip(text, "M99")
    assert status == "not-found"
    assert new_text == text


def test_only_targets_requested_milestone(roadmap_pre_flip: Path) -> None:
    """M2 flip MUST NOT touch M3 — both are [ ] before."""
    text = roadmap_pre_flip.read_text(encoding="utf-8")
    new_text, status = flip(text, "M2")
    assert status == "flipped"
    assert new_text.count("### M3 — [ ]") == 1  # M3 stays unchecked


def test_multi_flip_invariant_triggers_on_duplicate_header(tmp_path: Path) -> None:
    """If ROADMAP.md somehow has two `### M2 — [ ] ...` headers, abort."""
    body = (
        "### M2 — [ ] First duplicate\n\n**Objective:** a.\n\n"
        "**Definition of done:**\n\n- [ ] x.\n\n**Dependencies:** none.\n\n---\n\n"
        "### M2 — [ ] Second duplicate\n\n**Objective:** b.\n\n"
        "**Definition of done:**\n\n- [ ] y.\n\n**Dependencies:** none.\n\n---\n\n"
    )
    new_text, status = flip(body, "M2")
    assert status == "multi-flip"
    assert new_text == body


def test_cli_runs_against_real_file(roadmap_pre_flip: Path, tmp_path: Path) -> None:
    """End-to-end via CLI; --commit OFF (no git side effect)."""
    script = Path(__file__).parent.parent / "scripts" / "flip_milestone_checkbox.py"
    runs_dir = tmp_path / "roadmap-runs"
    result = subprocess.run(
        [
            "python3", str(script),
            "--roadmap", str(roadmap_pre_flip),
            "--milestone-id", "M2",
            "--version", "0.5.0",
            "--roadmap-runs-dir", str(runs_dir),
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    assert "FLIPPED M2" in result.stdout
    assert "### M2 — [x] Streaming" in roadmap_pre_flip.read_text(encoding="utf-8")
    # Audit file created
    run_files = list(runs_dir.glob("M2-*.md"))
    assert len(run_files) == 1
    audit_content = run_files[0].read_text(encoding="utf-8")
    assert "milestone_id: M2" in audit_content
    assert "status: completed" in audit_content


def test_cli_returncode_1_on_multi_flip(tmp_path: Path) -> None:
    """CLI exits 1 when invariant violated."""
    bad_roadmap = tmp_path / "bad.md"
    bad_roadmap.write_text(
        "### M2 — [ ] One\n\n**Definition of done:**\n\n- [ ] a.\n\n---\n\n"
        "### M2 — [ ] Two\n\n**Definition of done:**\n\n- [ ] b.\n\n---\n\n",
        encoding="utf-8",
    )
    script = Path(__file__).parent.parent / "scripts" / "flip_milestone_checkbox.py"
    result = subprocess.run(
        ["python3", str(script), "--roadmap", str(bad_roadmap), "--milestone-id", "M2", "--version", "0.1.0"],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 1
    assert "single-flip invariant" in result.stderr


def test_cli_returncode_2_on_invalid_milestone_id(roadmap_pre_flip: Path) -> None:
    script = Path(__file__).parent.parent / "scripts" / "flip_milestone_checkbox.py"
    result = subprocess.run(
        ["python3", str(script), "--roadmap", str(roadmap_pre_flip), "--milestone-id", "not-valid", "--version", "0.1.0"],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 2
    assert "invalid milestone_id" in result.stderr


# ── #142 ────────────────────────────────────────────────────────────────────────────
# O flip acontecia e a auditoria ia para um caminho que ninguem le, quebrando o hard gate
# `cycle-roadmap § No silent flip`. Dois defeitos distintos, um teste cada.


def test_run_file_default_dir_is_under_dot_claude() -> None:
    """DEFEITO 1: o default gravava na RAIZ do repo, criando um diretorio orfao.

    Medido no pos-merge do v9-M2: o script imprimiu sucesso apontando para
    `knowledge-base/roadmap-runs/M2-2026-07-27.md` enquanto o run-file real seguia em
    `.claude/knowledge-base/roadmap-runs/` com `checkbox_flipped_at: null`. O gate passou
    despercebido porque a saida dizia OK.
    """
    import flip_milestone_checkbox as mod

    parser = mod.build_parser() if hasattr(mod, "build_parser") else None
    if parser is not None:
        default = parser.get_default("roadmap_runs_dir")
    else:  # o parser vive dentro de main(); le o default pelo argparse reconstruido
        import argparse
        import inspect

        src = inspect.getsource(mod)
        assert "roadmap-runs-dir" in src
        default = None
        for line in src.split("\n"):
            if 'default=Path("' in line and "roadmap-runs" in line:
                default = line.split('default=Path("')[1].split('"')[0]
        assert default is not None, "default do --roadmap-runs-dir nao encontrado"
        del argparse
    assert str(default).startswith(".claude/"), (
        f"o run-file iria para {default!r}, fora da knowledge-base real"
    )


def test_completes_the_existing_run_file_instead_of_creating_a_second(tmp_path: Path) -> None:
    """DEFEITO 2: o nome divergia da convencao, criando um SEGUNDO arquivo.

    Os run-files reais deste projeto sao `{roadmap}-{milestone}-{data-do-run}.md` (ex.:
    `v9-M2-2026-07-26.md`), criados no inicio do milestone com `status: in_progress`. O
    script gravava `{milestone}-{hoje}.md` — nome diferente —, entao mesmo com o caminho
    certo ele criaria um arquivo NOVO e deixaria o verdadeiro com `checkbox_flipped_at:
    null`. Dois run-files para o mesmo milestone e pior que nenhum: um deles mente por
    omissao, e quem auditar vai achar o errado primeiro.
    """
    from flip_milestone_checkbox import write_run_file

    runs = tmp_path / "roadmap-runs"
    runs.mkdir()
    existing = runs / "v9-M2-2026-07-26.md"
    existing.write_text(
        "---\nmilestone_id: M2\nstatus: in_progress\ncheckbox_flipped_at: null\n"
        "flip_commit_sha: null\n---\n\n# Milestone M2\n",
        encoding="utf-8",
    )

    target = write_run_file(runs, "M2", None, None, "abc1234")

    assert target == existing, f"criou {target.name} em vez de completar {existing.name}"
    body = existing.read_text(encoding="utf-8")
    assert "status: completed" in body
    assert "abc1234" in body
    assert "checkbox_flipped_at: null" not in body
    assert len(list(runs.glob("*.md"))) == 1, "criou um segundo run-file para o mesmo milestone"
