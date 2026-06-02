#!/usr/bin/env python3
"""
check_layer_imports.py — DIP layer import validator (multi-language).

Invoked by core/hooks/boundary-check.sh on Edit/Write of a file. Reads
project.yaml.architecture.layers, extracts imports from the new file content
using language-specific parsers, and validates that each import respects
the source layer's may_import allowlist.

Languages: go, python, typescript, rust.

Exit codes:
    0  no violation
    1  parse error / config error (hook treats as advisory)
    2  violation detected (hook blocks)
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Optional


def _glob_to_regex(pattern: str) -> re.Pattern:
    """Convert a glob with ** support to a regex anchored at start and end."""
    i = 0
    out = ["^"]
    n = len(pattern)
    while i < n:
        c = pattern[i]
        if c == "*":
            if i + 1 < n and pattern[i + 1] == "*":
                # ** — match any sequence including /
                # consume trailing /
                i += 2
                if i < n and pattern[i] == "/":
                    out.append("(?:.*/)?")
                    i += 1
                else:
                    out.append(".*")
                continue
            out.append("[^/]*")
        elif c == "?":
            out.append("[^/]")
        elif c in ".+()|^$\\{}[]":
            out.append("\\" + c)
        else:
            out.append(c)
        i += 1
    out.append("$")
    return re.compile("".join(out))


def _glob_match(path: str, pattern: str) -> bool:
    return _glob_to_regex(pattern).match(path) is not None

try:
    import yaml
except ImportError:
    print("ERROR: PyYAML required", file=sys.stderr)
    sys.exit(1)


# --- import extractors per language ---------------------------------------

GO_IMPORT_RE = re.compile(
    r'^\s*import\s+(?:\(\s*(?P<block>[^)]*)\s*\)|"(?P<single>[^"]+)")',
    re.MULTILINE,
)
GO_QUOTED_PATH_RE = re.compile(r'"([^"]+)"')

PY_IMPORT_RE = re.compile(
    r'^\s*(?:from\s+(?P<from>[a-zA-Z_][\w.]*)\s+import\b|import\s+(?P<direct>[a-zA-Z_][\w.]*(?:\s*,\s*[a-zA-Z_][\w.]*)*))',
    re.MULTILINE,
)

TS_IMPORT_RE = re.compile(
    r'(?:^|\n)\s*(?:import\s+(?:[^"\']+\s+from\s+)?["\'](?P<spec>[^"\']+)["\']'
    r'|export\s+(?:\*|\{[^}]*\})\s+from\s+["\'](?P<spec2>[^"\']+)["\']'
    r'|require\(\s*["\'](?P<spec3>[^"\']+)["\']\s*\))',
)

RS_USE_RE = re.compile(
    r'^\s*(?:pub\s+)?use\s+([a-zA-Z_][\w]*(?:\s*::\s*[a-zA-Z_][\w*]*)*)',
    re.MULTILINE,
)
RS_EXTERN_RE = re.compile(
    r'^\s*extern\s+crate\s+([a-zA-Z_][\w]*)',
    re.MULTILINE,
)


def extract_go_imports(content: str) -> list[str]:
    out: list[str] = []
    for m in GO_IMPORT_RE.finditer(content):
        block = m.group("block")
        single = m.group("single")
        if single:
            out.append(single)
        elif block:
            for q in GO_QUOTED_PATH_RE.findall(block):
                out.append(q)
    return out


def extract_python_imports(content: str) -> list[str]:
    out: list[str] = []
    for m in PY_IMPORT_RE.finditer(content):
        from_part = m.group("from")
        direct = m.group("direct")
        if from_part:
            out.append(from_part)
        elif direct:
            for name in (n.strip() for n in direct.split(",")):
                if name:
                    out.append(name)
    return out


def extract_ts_imports(content: str) -> list[str]:
    out: list[str] = []
    for m in TS_IMPORT_RE.finditer(content):
        spec = m.group("spec") or m.group("spec2") or m.group("spec3")
        if spec:
            out.append(spec)
    return out


def extract_rust_imports(content: str) -> list[str]:
    out: list[str] = []
    for m in RS_USE_RE.finditer(content):
        path = m.group(1).replace(" ", "")
        if path:
            out.append(path)
    for m in RS_EXTERN_RE.finditer(content):
        out.append(m.group(1))
    return out


EXTRACTORS = {
    "go": extract_go_imports,
    "python": extract_python_imports,
    "typescript": extract_ts_imports,
    "rust": extract_rust_imports,
}


# --- layer matching -------------------------------------------------------

def find_layer(file_path: str, layers: list[dict]) -> Optional[dict]:
    """Return the first layer whose `path` glob matches the file."""
    norm = file_path.lstrip("./")
    for layer in layers:
        pattern = layer.get("path", "").lstrip("./")
        if _glob_match(norm, pattern):
            return layer
    return None


def import_belongs_to_layer(
    import_spec: str,
    layers: list[dict],
    *,
    module_prefix: Optional[str],
    language: str,
) -> Optional[dict]:
    """
    Map an import spec to a layer.

    Strategy:
    - Go: import is a full path like 'github.com/foo/bar/internal/cnpg'.
          Match against layer paths by extracting the suffix after module_prefix.
    - Python: import is dotted like 'myapp.app.service'. Translate to path-like
              'myapp/app/service' and match against layer paths.
    - TypeScript: import spec may be relative ('./domain/order') or absolute
                  ('@myorg/pkg', 'myapp/domain/order'). Strip leading @org/, attempt match.
    - Rust: import is `myapp::domain` etc. Map to path 'src/domain'.

    Returns the matched layer, or None if the import is external/stdlib/unmappable.
    """
    candidate_paths: list[str] = []
    if language == "go":
        if module_prefix and import_spec.startswith(module_prefix.rstrip("/") + "/"):
            tail = import_spec[len(module_prefix.rstrip("/")) + 1:]
            candidate_paths.append(tail + "/anyfile.go")
        else:
            return None
    elif language == "python":
        spec = import_spec
        if module_prefix and spec.startswith(module_prefix + "."):
            spec = spec[len(module_prefix) + 1:]
        elif spec == module_prefix:
            return None  # importing the package root, not mappable to a layer
        as_path = spec.replace(".", "/")
        candidate_paths.append(as_path + ".py")
        candidate_paths.append(as_path + "/__init__.py")
    elif language == "typescript":
        spec = import_spec
        if spec.startswith("@"):
            parts = spec.split("/", 2)
            if len(parts) >= 3:
                spec = parts[2]
            else:
                return None
        spec = spec.lstrip("./")
        if not spec or spec.startswith("node:"):
            return None
        candidate_paths.append(spec + ".ts")
        candidate_paths.append(spec + ".tsx")
        candidate_paths.append(spec + "/index.ts")
    elif language == "rust":
        # Idiomatic Rust: crate root is src/lib.rs (or src/main.rs).
        # `mycrate::app::service` and `crate::app::service` both map to src/app/service.rs.
        head = import_spec.split("::", 1)
        rooted = None
        if len(head) == 2 and module_prefix and head[0] == module_prefix:
            rooted = head[1]
        elif len(head) == 2 and head[0] == "crate":
            rooted = head[1]
        if rooted:
            as_path = rooted.replace("::", "/")
            candidate_paths.append("src/" + as_path + ".rs")
            candidate_paths.append("src/" + as_path + "/mod.rs")
        else:
            return None
    else:
        return None

    for cp in candidate_paths:
        layer = find_layer(cp, layers)
        if layer:
            return layer
    return None


# --- main -----------------------------------------------------------------

def load_yaml(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8")) or {}


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate DIP layer imports.")
    parser.add_argument("--file", required=True, help="File path (relative to project root)")
    parser.add_argument("--content-file", required=True, help="Path containing the new file content to check")
    parser.add_argument("--project-yaml", required=True, help="Path to .claude/project.yaml")
    parser.add_argument("--adapter", required=True, help="Path to adapters/languages/<lang>.yaml")
    args = parser.parse_args()

    try:
        project = load_yaml(Path(args.project_yaml))
        adapter = load_yaml(Path(args.adapter))
        content = Path(args.content_file).read_text(encoding="utf-8", errors="replace")
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    language = adapter.get("language")
    if language not in EXTRACTORS:
        print(f"ERROR: unsupported language '{language}'", file=sys.stderr)
        return 1

    layers = (project.get("architecture") or {}).get("layers") or []
    if not layers:
        return 0  # no architecture rules declared; nothing to enforce

    src_layer = find_layer(args.file, layers)
    if not src_layer:
        return 0  # edited file is outside any declared layer

    may_import = set(src_layer.get("may_import") or [])

    # module_prefix is consumed by python/go/rust to map dotted/crate-prefixed
    # imports to file paths. Without it, intra-project imports look external
    # (no layer match) and the gate silently passes — the very class of
    # silent-failure this whole skill exists to prevent. Emit a structured
    # warning to stderr so consumers see it; cycles-doctor surfaces it as WARN.
    module_prefix = (project.get("project") or {}).get("module_prefix")
    if not module_prefix and language in ("python", "go", "rust"):
        warning = {
            "warning": "module_prefix_missing",
            "language": language,
            "file": args.file,
            "reason": (
                f"project.yaml.project.module_prefix is not declared for "
                f"language={language}; intra-project DIP checks may silently "
                f"pass when imports use the project's own package/crate name. "
                f"Declare module_prefix (e.g., for Python: project.module_prefix: "
                f"my_package) to enable accurate layer resolution."
            ),
        }
        print(json.dumps(warning), file=sys.stderr)

    imports = EXTRACTORS[language](content)

    for spec in imports:
        target_layer = import_belongs_to_layer(
            spec, layers, module_prefix=module_prefix, language=language,
        )
        if not target_layer:
            continue
        if target_layer["name"] == src_layer["name"]:
            continue
        if target_layer["name"] not in may_import:
            violation = {
                "file": args.file,
                "source_layer": src_layer["name"],
                "target_layer": target_layer["name"],
                "violation_import": spec,
                "reason": (
                    f"layer '{src_layer['name']}' may not import '{target_layer['name']}' "
                    f"(may_import={sorted(may_import) or '[]'})"
                ),
            }
            json.dump(violation, sys.stdout)
            sys.stdout.write("\n")
            return 2

    # --- public_surface guard ----------------------------------------------
    # If the edited file is under public_surface.paths, no import may match
    # any forbidden_imports glob (mapped via the same layer resolution).
    public_surface = (project.get("architecture") or {}).get("public_surface") or {}
    public_paths = public_surface.get("paths") or []
    forbidden = public_surface.get("forbidden_imports") or []

    is_public = any(_glob_match(args.file.lstrip("./"), p.lstrip("./")) for p in public_paths)
    if is_public and forbidden:
        # Build pseudo-layers from forbidden_imports patterns for reuse of
        # import_belongs_to_layer. Each forbidden path becomes a layer named after itself.
        forbidden_layers = [{"name": p, "path": p, "may_import": []} for p in forbidden]
        for spec in imports:
            hit = import_belongs_to_layer(
                spec, forbidden_layers, module_prefix=module_prefix, language=language,
            )
            if hit:
                violation = {
                    "file": args.file,
                    "source_layer": "public_surface",
                    "target_layer": hit["name"],
                    "violation_import": spec,
                    "reason": (
                        f"public_surface file may not import from '{hit['name']}' "
                        f"(forbidden_imports={forbidden})"
                    ),
                }
                json.dump(violation, sys.stdout)
                sys.stdout.write("\n")
                return 2

    return 0


if __name__ == "__main__":
    sys.exit(main())
