#!/usr/bin/env python3
"""Fails when LoopRag starts to need another LoopScale module (#421).

  check_isolation.py [root]

LoopRag has to build, start and publish with public images, public actions and public packages.
This reads the files that bring something in from outside: workflows and actions, Dockerfiles,
compose files and package.json. dev/isolation/run.sh covers what the code calls while it runs.
"""

import json
import pathlib
import re
import sys

OWN = {"looprag", "loop-rag"}
# `owner/name` in a `uses:`, an image or a `FROM`.
OTHER_REPOSITORY = re.compile(r"\bgetloopscale/([a-z0-9][a-z0-9._-]*)", re.IGNORECASE)
REFERENCE = re.compile(r"^\s*(?:-\s*)?(?:uses|image|FROM)\b[:\s]", re.IGNORECASE)
MODULE_PACKAGE = re.compile(r"^(?:@(?:get)?loopscale/.+|loop[a-z][a-z0-9-]*)$")
DEPENDENCIES = ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies")

# Ties that still exist, each with the issue that removes it. An entry that no longer matches fails
# the check, so the list only gets shorter.
KNOWN = {
    (".github/workflows/publish.yml", "getloopscale/loop-runtime"): "#418",
}


def reference_files(root):
    for pattern in (".github/**/*.yml", ".github/**/*.yaml", "**/Dockerfile*", "**/*compose*.y*ml"):
        for path in root.glob(pattern):
            if "node_modules" not in path.parts:
                yield path


def ties(root):
    """Every (file, module) that comes from another LoopScale module."""
    for path in sorted(set(reference_files(root))):
        for line in path.read_text().splitlines():
            code = line.split(" #", 1)[0]
            if not REFERENCE.match(code):
                continue
            for name in OTHER_REPOSITORY.findall(code):
                if name.lower() not in OWN:
                    yield str(path.relative_to(root)), f"getloopscale/{name}"

    manifests = [root / "package.json", *sorted(root.glob("packages/*/package.json"))]
    contents = {path: json.loads(path.read_text()) for path in manifests if path.exists()}
    workspace = {manifest.get("name") for manifest in contents.values()}
    for path, manifest in contents.items():
        for field in DEPENDENCIES:
            for name in manifest.get(field, {}):
                if MODULE_PACKAGE.match(name) and name not in workspace:
                    yield str(path.relative_to(root)), name


def main(root):
    found = set(ties(root))
    new = sorted(found - KNOWN.keys())
    gone = sorted(KNOWN.keys() - found)
    for path, module in new:
        print(f"::error file={path}::{path} needs {module}. LoopRag has to run without other LoopScale modules.")
    for path, module in gone:
        print(f"::error file={path}::{path} no longer needs {module}. Remove it from KNOWN in check_isolation.py.")
    for path, module in sorted(found & KNOWN.keys()):
        print(f"known: {path} needs {module}, see {KNOWN[(path, module)]}")
    return 1 if new or gone else 0


if __name__ == "__main__":
    sys.exit(main(pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()))
