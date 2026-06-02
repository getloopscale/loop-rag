#!/bin/bash
# cycles-engine PostToolUse hook for Edit/Write — advisory language-aware feedback.
#
# Behavior:
#   - Resolve consumer .claude/project.yaml + adapter for active language.
#   - For each `post_edit.cmds[]` entry in the adapter whose `when` pattern
#     matches the edited file, run the command (substituting ${FILE_PATH} and
#     ${PKG_DIR}) and surface the output to Claude as advisory context.
#   - NEVER blocks — always exits 0. Output to stdout is fed back to Claude.
#
# If project.yaml is absent or the language adapter has no post_edit.cmds,
# the hook is a no-op.

set -uo pipefail

INPUT=$(cat)
FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // .tool_input.filePath // empty')
[ -z "$FILE_PATH" ] && exit 0

PROJECT_DIR="${CLAUDE_PROJECT_DIR:-$(pwd)}"
CYCLES_ENGINE_DIR="${CYCLES_ENGINE_DIR:-}"

# Resolution order (D1.v2): explicit env > submodule > local dev path
if [ -z "$CYCLES_ENGINE_DIR" ]; then
  SUBMODULE_CANDIDATE="$PROJECT_DIR/.claude/cycles-engine"
  if [ -d "$SUBMODULE_CANDIDATE/core/rules" ] && [ -d "$SUBMODULE_CANDIDATE/adapters/languages" ]; then
    CYCLES_ENGINE_DIR="$SUBMODULE_CANDIDATE"
  else
    THIS_DIR="$(cd "$(dirname "$0")" && pwd)"
    CANDIDATE="$(dirname "$(dirname "$THIS_DIR")")"
    if [ -d "$CANDIDATE/core/rules" ] && [ -d "$CANDIDATE/adapters/languages" ]; then
      CYCLES_ENGINE_DIR="$CANDIDATE"
    fi
  fi
fi

PROJECT_YAML="$PROJECT_DIR/.claude/project.yaml"
[ -f "$PROJECT_YAML" ] || exit 0
[ -n "$CYCLES_ENGINE_DIR" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0

# Normalize FILE_PATH to absolute for command substitution
ABS_FILE_PATH="$FILE_PATH"
case "$FILE_PATH" in
  /*) ABS_FILE_PATH="$FILE_PATH" ;;
  *)  ABS_FILE_PATH="$PROJECT_DIR/$FILE_PATH" ;;
esac
PKG_DIR=$(dirname "$ABS_FILE_PATH")
export ABS_FILE_PATH PKG_DIR

# Resolve language + adapter cmds via Python (cleaner than yq dance)
ADAPTER_CMDS=$(python3 - "$PROJECT_YAML" "$CYCLES_ENGINE_DIR" "$FILE_PATH" <<'PY'
import sys, yaml, json, fnmatch, os
from pathlib import Path

project_yaml, engine_dir, file_path = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    project = yaml.safe_load(open(project_yaml)) or {}
except Exception:
    sys.exit(0)

language = (project.get("stack") or {}).get("language")
if not language:
    sys.exit(0)

adapter_path = Path(engine_dir) / "adapters" / "languages" / f"{language}.yaml"
if not adapter_path.is_file():
    sys.exit(0)

try:
    adapter = yaml.safe_load(adapter_path.read_text()) or {}
except Exception:
    sys.exit(0)

post = adapter.get("post_edit") or {}
if not post.get("enabled", False):
    sys.exit(0)

cmds = post.get("cmds") or []
basename = os.path.basename(file_path)

selected = []
for entry in cmds:
    when = entry.get("when", "*")
    if fnmatch.fnmatch(basename, when):
        selected.append({"tool": entry.get("tool"), "cmd": entry.get("cmd", "")})

print(json.dumps(selected))
PY
)

[ -z "$ADAPTER_CMDS" ] && exit 0

# For each selected cmd, substitute ${FILE_PATH} and ${PKG_DIR}, run, surface first lines.
echo "$ADAPTER_CMDS" | python3 -c "
import json, sys, subprocess, os, shlex
data = json.loads(sys.stdin.read() or '[]')
file_path = os.environ['ABS_FILE_PATH']
pkg_dir = os.environ['PKG_DIR']
for entry in data:
    tool = entry.get('tool') or '(unknown)'
    raw = (entry.get('cmd') or '').replace('\${FILE_PATH}', file_path).replace('\${PKG_DIR}', pkg_dir)
    if not raw.strip():
        continue
    try:
        r = subprocess.run(raw, shell=True, capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired:
        print(f'[{tool}] timed out (>15s) — run locally for full output')
        continue
    out = (r.stdout + r.stderr).strip()
    if not out:
        continue
    lines = out.splitlines()[:8]
    print(f'[{tool}] {len(out.splitlines())} lines, first 8:')
    for line in lines:
        print(f'  {line}')
    print()
" 2>/dev/null || true

exit 0
