"""TypeScript detector — wraps knip (D1) + npm registry lookup (D2) + stryker (D4).

T1.2 implementation: detect_dead_code via knip subprocess.
T2.3 implementation: detect_symbol_fabrication via tree-sitter + npm lookup.
Other methods still stubs (T3.1 / T4.2).
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

from scripts import _registry
from scripts._shared import Finding, safe_parse_json, sanitize_symbol, to_rel_path
from scripts.check_symbol_fab import extract_imports_and_calls

from . import BaseDetector

_TS_NODE_BUILTINS = frozenset(
    {
        "fs", "path", "os", "util", "crypto", "http", "https", "url", "stream",
        "events", "buffer", "child_process", "cluster", "dgram", "dns", "net",
        "querystring", "readline", "tls", "tty", "vm", "zlib", "assert",
        "string_decoder", "process", "module", "perf_hooks", "worker_threads",
        "console", "timers", "domain", "punycode", "v8", "inspector",
    }
)

_KNIP_TIMEOUT_SEC = 120


class TypescriptDetector(BaseDetector):
    language = "typescript"
    manifest_marker = "package.json"

    def detect_dead_code(self, repo_root: Path) -> list[Finding]:
        """Run knip against `repo_root` and parse JSON into Findings.

        knip emits exit code 0 (no findings) or 1 (findings). Exit code > 1
        signals tool error and is treated as `auditor_unavailable_knip`.
        """
        cmd = ["npx", "--yes", "knip", "--reporter", "json"]
        try:
            result = subprocess.run(
                cmd,
                cwd=str(repo_root),
                capture_output=True,
                text=True,
                timeout=_KNIP_TIMEOUT_SEC,
                check=False,
            )
        except FileNotFoundError:
            return [self._auditor_unavailable("knip not found in PATH (install via npm i -g knip)")]
        except subprocess.TimeoutExpired:
            return [self._auditor_unavailable(f"knip timed out after {_KNIP_TIMEOUT_SEC}s")]
        except (subprocess.SubprocessError, OSError) as e:
            return [self._auditor_unavailable(f"knip invocation failed: {e}")]

        if result.returncode > 1:
            return [
                self._auditor_unavailable(
                    f"knip exit code {result.returncode}: {result.stderr.strip()[:200]}"
                )
            ]

        data, parse_finding = safe_parse_json(result.stdout, "knip")
        if parse_finding is not None:
            # Re-emit with TypeScript-specific language metadata + safe allowlist_key.
            return [
                Finding(
                    detector="d1_dead_code",
                    language="typescript",
                    severity="SOFT_CAP",
                    file_path=".",
                    symbol_or_line="knip",
                    message=f"knip JSON output failed to parse: {parse_finding.message}",
                    allowlist_key="typescript|.|dead_code|auditor_output_malformed_knip",
                )
            ]
        findings = self._parse_knip_json(data, repo_root)
        return findings + self._detect_orphan_public_api(repo_root, findings)

    def _detect_orphan_public_api(self, repo_root: Path, ja_achados: list[Finding]) -> list[Finding]:
        """Segunda passada de D1: simbolos vivos APENAS por estarem publicados (#138).

        knip trata cada subpath declarado em `exports` do package.json como entry point,
        entao tudo alcancavel por `@usetheo/rag/eval` fica invisivel a primeira passada.
        Medido no v9-M2: 8 modulos, ~773 LoC, 14 simbolos exportados com ZERO consumidores,
        e /code-quality reportou PASS_WITH_CAVEATS sem um unico achado de dead code. Quanto
        mais publico o orfao, menos o gate o enxergava — o inverso do que a golden rule
        § 5 promete ("No exported symbol unreachable from a caller or a test").

        A correcao NAO e parar de tratar o subpath como entry point. Publicar e um sinal
        legitimo de API publica, e um simbolo publicado sem consumidor interno pode ser
        deliberado — uma lib existe para ser usada de fora. O que estava errado era tratar
        a publicacao como PROVA DE USO. Entao: roda D1 de novo com `--include-entry-exports`
        (flag de primeira classe do knip — Regra 9, nada reimplementado) e reporta a
        DIFERENCA numa categoria propria.

        SOFT_CAP, nao HARD, de proposito: "vivo apenas por estar publicado" e um sinal para
        um humano decidir, nao um defeito provado. Marcar como HARD reprovaria toda lib
        cujo consumidor e externo ao repositorio.
        """
        cmd = ["npx", "--yes", "knip", "--reporter", "json", "--include-entry-exports"]
        try:
            result = subprocess.run(
                cmd, cwd=str(repo_root), capture_output=True, text=True,
                timeout=_KNIP_TIMEOUT_SEC, check=False,
            )
        except (FileNotFoundError, subprocess.SubprocessError, OSError):
            # Silencioso de proposito: a primeira passada ja reportou indisponibilidade do
            # knip se fosse o caso. Um segundo `auditor_unavailable` seria ruido duplicado.
            return []
        if result.returncode > 1:
            return []

        data, parse_finding = safe_parse_json(result.stdout, "knip")
        if parse_finding is not None or not isinstance(data, dict):
            return []

        # A diferenca e o que importa: um simbolo que a passada 1 JA acusou esta morto por
        # motivo proprio e ja tem um finding HARD. Reporta-lo de novo seria contar a mesma
        # morte duas vezes, em severidades diferentes.
        ja = {f.symbol_or_line for f in ja_achados}
        orfas: list[Finding] = []
        for export in data.get("exports", []) or []:
            file_path = export.get("file", "<unknown>")
            name = export.get("name", "<unknown>")
            rel = self._safe_relative(file_path, repo_root)
            chave = f"{name} @ {rel}"
            if chave in ja:
                continue
            orfas.append(Finding(
                detector="d1_dead_code",
                language="typescript",
                severity="SOFT_CAP",
                file_path=rel,
                symbol_or_line=chave,
                message=(
                    f"orphan public API: '{name}' has no consumer inside the repository and "
                    f"is reachable only because a package.json `exports` subpath publishes it"
                ),
                allowlist_key=f"typescript|{rel}|orphan_public_api|{sanitize_symbol(name)}",
            ))
        return orfas

    def _find_self_package_name(self, changed_files: list[Path]) -> str | None:
        """Walk up from any changed file to find the repo's package.json#name.

        Used to skip self-reference imports (`@scope/pkg-name` and its subpaths) when the
        codebase is the package being imported — pre-publication code legitimately self-references
        via workspace links (file:..) before the package ships to the npm registry. Cached on
        the detector instance after first lookup.
        """
        if hasattr(self, "_cached_self_name"):
            return self._cached_self_name
        self._cached_self_name = None
        for src_file in changed_files:
            try:
                cur = src_file.resolve().parent if src_file.exists() else Path.cwd()
            except OSError:
                continue
            for parent in [cur, *cur.parents]:
                pkg_json = parent / "package.json"
                if pkg_json.is_file():
                    try:
                        data = json.loads(pkg_json.read_text(encoding="utf-8"))
                        name = data.get("name")
                        # We want the OUTERMOST (root) name when nested workspaces exist —
                        # keep walking up after finding a name. A demo subdir's package name
                        # is shadowed by the root package's name.
                        if isinstance(name, str) and name:
                            self._cached_self_name = name
                    except (json.JSONDecodeError, OSError):
                        pass
            if self._cached_self_name:
                break
        return self._cached_self_name

    @staticmethod
    def _is_self_reference(module: str, self_name: str | None) -> bool:
        if not self_name:
            return False
        return module == self_name or module.startswith(self_name + "/")

    def _workspace_package_names(self, changed_files: list[Path]) -> set[str]:
        """Every package name declared in this monorepo's workspace.

        The self-reference skip above exists because "pre-publication code
        legitimately self-references via workspace links before the package
        ships to the npm registry". That rationale is identical for a SIBLING
        package — `packages/mcp` importing `@usetheo/rag-sdk` is a workspace
        link, not a fabricated dependency — but the original patch only
        generalised to `self`. Without this, every unpublished workspace
        package is a HARD `symbol_fabrication` finding purely because the
        registry answers 404, which is the correct answer for code that has
        not shipped yet.
        """
        if hasattr(self, "_cached_ws_names"):
            return self._cached_ws_names
        names: set[str] = set()
        roots: set[Path] = set()
        for src_file in changed_files:
            for parent in [src_file, *src_file.parents]:
                if (parent / "pnpm-workspace.yaml").is_file() or (
                    parent / "package.json"
                ).is_file() and (parent / "packages").is_dir():
                    roots.add(parent)
                    break
        for root in roots:
            for manifest in (root / "packages").glob("*/package.json"):
                try:
                    name = json.loads(manifest.read_text(encoding="utf-8")).get("name")
                except (OSError, json.JSONDecodeError):
                    continue
                if isinstance(name, str) and name:
                    names.add(name)
        self._cached_ws_names = names
        return names

    def detect_symbol_fabrication(self, changed_files: list[Path]) -> list[Finding]:
        """T2.3 — Validate imports against npm. Skip relative + node: builtins + monorepo subpath (EC-16) + self-references (patch 2026-05-30)."""
        findings: list[Finding] = []
        self_name = self._find_self_package_name(changed_files)
        workspace_names = self._workspace_package_names(changed_files)
        for src_file in changed_files:
            if not src_file.exists():
                continue
            rel = to_rel_path(src_file)
            for sym in extract_imports_and_calls(src_file, "typescript"):
                if sym.kind != "import":
                    continue
                module = sym.module
                if not module:
                    continue
                # Relative imports
                if module.startswith("./") or module.startswith("../") or module == "." or module == "..":
                    continue
                # Node builtins
                if module.startswith("node:"):
                    continue
                top = module.split("/")[0] if not module.startswith("@") else "/".join(module.split("/")[:2])
                if top in _TS_NODE_BUILTINS:
                    continue
                # Patch 2026-05-30 — Self-reference (the workspace IS the package being imported)
                if self._is_self_reference(module, self_name):
                    continue
                # Package name for npm lookup
                pkg = module if module.startswith("@") else module.split("/")[0]
                # A sibling workspace package is a workspace link, not a
                # registry dependency — see _workspace_package_names.
                if pkg in workspace_names:
                    continue
                exists = _registry.package_exists_on_npm(pkg)
                if exists is True:
                    continue
                sanitized = sanitize_symbol(pkg)
                if exists is False:
                    findings.append(
                        Finding(
                            detector="d2_symbol_fab",
                            language="typescript",
                            severity="HARD",
                            file_path=rel,
                            symbol_or_line=f"import from '{module}'",
                            message=f"Fabricated npm package '{pkg}' (not found on registry)",
                            allowlist_key=f"typescript|{rel}|symbol_fab|{sanitized}",
                        )
                    )
                else:
                    findings.append(
                        Finding(
                            detector="d2_symbol_fab",
                            language="typescript",
                            severity="SOFT_FLOOR",
                            file_path=rel,
                            symbol_or_line=f"import from '{module}'",
                            message=f"Could not verify npm package '{pkg}' (ambiguous response)",
                            allowlist_key=f"typescript|{rel}|symbol_fab|symbol_fab_unverifiable_{sanitized}",
                        )
                    )
        return findings

    def detect_orphan_exports(self, repo_root: Path) -> list[Finding]:
        raise NotImplementedError("T3.1: cross-package wiring detector not yet implemented")

    def detect_mutation_score(self, critical_paths: list[Path]) -> list[Finding]:
        raise NotImplementedError("T4.2: stryker wrapper not yet implemented")

    # ------------------------------------------------------------------
    # internal helpers
    # ------------------------------------------------------------------

    def _parse_knip_json(self, data: dict, repo_root: Path) -> list[Finding]:
        findings: list[Finding] = []

        for file_path in data.get("files", []) or []:
            findings.append(self._make_finding(file_path, "unimported file", "file", repo_root))

        for export in data.get("exports", []) or []:
            file_path = export.get("file", "<unknown>")
            name = export.get("name", "<unknown>")
            findings.append(
                self._make_finding(file_path, f"unused export '{name}'", name, repo_root)
            )

        for dep in data.get("dependencies", []) or []:
            name = dep.get("name") if isinstance(dep, dict) else str(dep)
            findings.append(
                self._make_finding("package.json", f"unused dependency '{name}'", name, repo_root)
            )

        for dep in data.get("devDependencies", []) or []:
            name = dep.get("name") if isinstance(dep, dict) else str(dep)
            findings.append(
                self._make_finding(
                    "package.json", f"unused devDependency '{name}'", name, repo_root
                )
            )

        return findings

    def _make_finding(
        self, file_path: str, message: str, symbol: str, repo_root: Path
    ) -> Finding:
        rel = self._safe_relative(file_path, repo_root)
        sanitized = sanitize_symbol(symbol)
        return Finding(
            detector="d1_dead_code",
            language="typescript",
            severity="HARD",
            file_path=rel,
            symbol_or_line=f"{symbol} @ {rel}",
            message=message,
            allowlist_key=f"typescript|{rel}|dead_code|{sanitized}",
        )

    @staticmethod
    def _safe_relative(file_path: str, repo_root: Path) -> str:
        path = Path(file_path)
        if path.is_absolute():
            try:
                return path.relative_to(repo_root.resolve()).as_posix()
            except ValueError:
                return path.as_posix().lstrip("/")
        return path.as_posix()

    def _auditor_unavailable(self, reason: str) -> Finding:
        return Finding(
            detector="d1_dead_code",
            language="typescript",
            severity="SOFT_CAP",
            file_path=".",
            symbol_or_line="knip",
            message=f"Knip auditor unavailable: {reason}",
            allowlist_key="typescript|.|dead_code|auditor_unavailable_knip",
        )
