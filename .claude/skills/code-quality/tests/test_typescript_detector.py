"""T1.2 — TypescriptDetector.detect_dead_code (knip wrapper) tests.

Per plan v1.3 § T1.2. Uses subprocess mocks because knip is not installed
in the test environment.
"""
from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from scripts.detectors.typescript import TypescriptDetector

pytestmark = pytest.mark.typescript


_KNIP_POSITIVE_JSON = json.dumps(
    {
        "files": ["src/orphan.ts"],
        "exports": [{"file": "src/foo.ts", "name": "unusedExport"}],
        "dependencies": [{"name": "unused-dep"}],
        "devDependencies": [],
        "duplicates": [],
    }
)


_KNIP_CLEAN_JSON = json.dumps(
    {
        "files": [],
        "exports": [],
        "dependencies": [],
        "devDependencies": [],
        "duplicates": [],
    }
)


def _mock_run(stdout: str, returncode: int = 1):
    """Build a CompletedProcess-shaped object for subprocess.run mock."""

    class _Result:
        def __init__(self):
            self.stdout = stdout
            self.stderr = ""
            self.returncode = returncode

    return _Result()


def test_typescript_detector_flags_unused_export(tmp_path: Path) -> None:
    """Knip reporting unusedExport MUST surface as ≥1 dead-code Finding."""
    detector = TypescriptDetector()
    with patch("subprocess.run", return_value=_mock_run(_KNIP_POSITIVE_JSON, 1)):
        findings = detector.detect_dead_code(tmp_path)
    dead = [f for f in findings if f.detector == "d1_dead_code"]
    assert len(dead) >= 1
    symbols = {f.symbol_or_line for f in dead}
    assert any("unusedExport" in s or "orphan.ts" in s or "unused-dep" in s for s in symbols)


def test_typescript_detector_flags_unused_file(tmp_path: Path) -> None:
    """An unreferenced .ts file in knip output MUST surface as a Finding."""
    detector = TypescriptDetector()
    with patch("subprocess.run", return_value=_mock_run(_KNIP_POSITIVE_JSON, 1)):
        findings = detector.detect_dead_code(tmp_path)
    assert any("orphan.ts" in f.symbol_or_line for f in findings if f.detector == "d1_dead_code")


def test_typescript_detector_no_findings_on_clean(tmp_path: Path) -> None:
    """Knip reporting empty arrays MUST produce zero dead-code Findings."""
    detector = TypescriptDetector()
    with patch("subprocess.run", return_value=_mock_run(_KNIP_CLEAN_JSON, 0)):
        findings = detector.detect_dead_code(tmp_path)
    dead = [f for f in findings if f.detector == "d1_dead_code"]
    assert dead == []


def test_typescript_detector_emits_auditor_unavailable_when_knip_missing(tmp_path: Path) -> None:
    detector = TypescriptDetector()
    with patch("subprocess.run", side_effect=FileNotFoundError("knip not found")):
        findings = detector.detect_dead_code(tmp_path)
    assert len(findings) == 1
    assert "auditor_unavailable_knip" in findings[0].allowlist_key
    assert findings[0].severity == "SOFT_CAP"


def test_typescript_detector_handles_malformed_json(tmp_path: Path) -> None:
    """EC-1 — malformed knip output emits Finding, never crashes."""
    detector = TypescriptDetector()
    with patch("subprocess.run", return_value=_mock_run("{ this is not json", 1)):
        findings = detector.detect_dead_code(tmp_path)
    assert len(findings) == 1
    assert "auditor_output_malformed" in findings[0].allowlist_key


def test_cross_workspace_import_is_not_fabrication(tmp_path: Path) -> None:
    """A sibling workspace package is not a fabricated npm package.

    Regression: `_is_self_reference` skipped a package importing ITSELF, but not
    a package importing a SIBLING in the same monorepo. Unpublished workspace
    packages legitimately return 404 from the registry — the exact rationale
    `_find_self_package_name`'s own docstring gives for the self-reference skip.
    In theo-rag this made every `@usetheo/rag-*` import a HARD
    `symbol_fabrication_typescript` finding, capping /code-quality at FAIL_HARD
    (49) on a tree that typechecks clean and ships 2602 green tests.
    """
    root = tmp_path
    (root / "pnpm-workspace.yaml").write_text("packages:\n  - 'packages/*'\n", encoding="utf-8")
    (root / "package.json").write_text(json.dumps({"name": "root", "private": True}), encoding="utf-8")

    lib = root / "packages" / "lib"
    lib.mkdir(parents=True)
    (lib / "package.json").write_text(json.dumps({"name": "@acme/lib"}), encoding="utf-8")

    app = root / "packages" / "app"
    app.mkdir(parents=True)
    (app / "package.json").write_text(
        json.dumps({"name": "@acme/app", "dependencies": {"@acme/lib": "workspace:*"}}),
        encoding="utf-8",
    )
    src = app / "src.ts"
    src.write_text("import { thing } from '@acme/lib';\nexport const x = thing;\n", encoding="utf-8")

    detector = TypescriptDetector()
    # `@acme/lib` is unpublished, so the registry legitimately answers "absent".
    with patch("scripts.detectors.typescript._registry.package_exists_on_npm", return_value=False):
        findings = detector.detect_symbol_fabrication([src])

    fabricated = [f for f in findings if "@acme/lib" in f.message]
    assert fabricated == [], (
        f"a sibling workspace package must not be reported as fabricated: {fabricated}"
    )


# ── #138 — subpath publicado tratado como prova de uso ───────────────────────────────
#
# `code-quality-golden-rule.md § 5` define D1 como "No exported symbol unreachable from
# a caller or a test". knip trata cada subpath declarado em `exports` do package.json
# como ENTRY POINT, entao tudo alcancavel por `@usetheo/rag/eval` fica invisivel ao
# detector. Medido no v9-M2: 8 modulos / ~773 LoC / 14 simbolos exportados com ZERO
# consumidores, e `/code-quality` reportou PASS_WITH_CAVEATS sem um unico achado.
#
# Quanto mais publico o orfao, menos o gate o enxerga — exatamente ao contrario do que
# a regra promete.
#
# A correcao NAO e deixar de tratar o subpath como entry point: publicar e um sinal
# legitimo de API publica, e um simbolo publicado sem consumidor interno pode ser
# deliberado. E rodar D1 uma SEGUNDA vez com `--include-entry-exports` (flag de primeira
# classe do knip) e reportar a DIFERENCA como categoria propria, soft-cap: "isto esta
# vivo apenas por estar publicado".
_KNIP_ENTRY_EXPORTS_JSON = json.dumps(
    {
        "files": [],
        "exports": [
            {"file": "packages/core/src/domain/eval/northstar-verdict.ts", "name": "computeNorthStarVerdict"},
        ],
        "dependencies": [],
        "devDependencies": [],
    }
)

_KNIP_EMPTY_JSON = json.dumps({"files": [], "exports": [], "dependencies": [], "devDependencies": []})


def test_orfao_atras_de_subpath_publicado_e_reportado(tmp_path: Path) -> None:
    """Passada 1 limpa + passada 2 acusando => finding de API publica orfa."""
    detector = TypescriptDetector()

    saidas = [_mock_run(_KNIP_EMPTY_JSON, 0), _mock_run(_KNIP_ENTRY_EXPORTS_JSON, 1)]
    with patch("subprocess.run", side_effect=saidas):
        findings = detector.detect_dead_code(tmp_path)

    orfas = [f for f in findings if "orphan_public_api" in f.allowlist_key]
    assert len(orfas) == 1, [f.allowlist_key for f in findings]
    assert orfas[0].severity == "SOFT_CAP", orfas[0].severity
    assert "computeNorthStarVerdict" in orfas[0].symbol_or_line


def test_nao_duplica_o_que_a_primeira_passada_ja_acusou(tmp_path: Path) -> None:
    """Um simbolo morto que a passada 1 ja pegou nao pode reaparecer como orfa publica —
    seria a MESMA morte contada duas vezes, uma como HARD e outra como SOFT_CAP."""
    detector = TypescriptDetector()

    saidas = [_mock_run(_KNIP_ENTRY_EXPORTS_JSON, 1), _mock_run(_KNIP_ENTRY_EXPORTS_JSON, 1)]
    with patch("subprocess.run", side_effect=saidas):
        findings = detector.detect_dead_code(tmp_path)

    orfas = [f for f in findings if "orphan_public_api" in f.allowlist_key]
    assert orfas == [], [f.allowlist_key for f in orfas]
