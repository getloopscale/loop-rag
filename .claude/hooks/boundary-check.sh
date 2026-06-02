#!/bin/bash
# cycles-engine PreToolUse hook for Edit/Write — enforces architectural boundaries.
#
# Universal guards (always enforced):
#   - .claude/knowledge-base/references/ and .claude/knowledge-base/tools/ are read-only
#
# Project-specific guards (driven by .claude/project.yaml):
#   - DIP layer imports — delegates to core/scripts/check_layer_imports.py
#   - public_surface forbidden_imports — TODO Phase 2.1
#
# If .claude/project.yaml is absent, only universal guards apply.
#
# Exit 0 = allow, Exit 2 = block (stderr message shown to Claude).

set -euo pipefail

INPUT=$(cat)
FILE_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // .tool_input.filePath // empty')
[ -z "$FILE_PATH" ] && exit 0

CONTENT=$(echo "$INPUT" | jq -r '.tool_input.new_string // .tool_input.content // empty')

# --- Guard 1 (universal): read-only knowledge-base subdirs ----------------
if echo "$FILE_PATH" | grep -qE '(^|/)\.claude/knowledge-base/(references|tools)/'; then
  echo '{"decision":"block","reason":"BOUNDARY VIOLATION: .claude/knowledge-base/references/ and .claude/knowledge-base/tools/ are read-only study material. Capture findings in .claude/knowledge-base/discoveries/blueprints/ instead."}' >&2
  exit 2
fi

# --- Resolve engine + consumer paths --------------------------------------
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-$(pwd)}"
CYCLES_ENGINE_DIR="${CYCLES_ENGINE_DIR:-}"

# Resolution order:
#   1. $CYCLES_ENGINE_DIR (explicit override) — uses canonical core/ layout.
#   2. $CLAUDE_PROJECT_DIR/.claude/cycles-engine/ (submodule convention — D1.v2).
#   3. $CLAUDE_PROJECT_DIR/.claude/ self-contained copy layout
#      (.claude/scripts/ + .claude/adapters/) — Copy adoption strategy.
#   4. Walk up from this script's location (engine repo local dev).
#
# We export two vars for the call site:
#   $HELPER_SCRIPT — path to check_layer_imports.py
#   $ADAPTERS_DIR  — directory containing adapters/languages/$LANG.yaml
HELPER_SCRIPT=""
ADAPTERS_DIR=""

if [ -n "$CYCLES_ENGINE_DIR" ] && [ -f "$CYCLES_ENGINE_DIR/core/scripts/check_layer_imports.py" ]; then
  HELPER_SCRIPT="$CYCLES_ENGINE_DIR/core/scripts/check_layer_imports.py"
  ADAPTERS_DIR="$CYCLES_ENGINE_DIR/adapters"
fi

if [ -z "$HELPER_SCRIPT" ]; then
  SUBMODULE_CANDIDATE="$PROJECT_DIR/.claude/cycles-engine"
  if [ -d "$SUBMODULE_CANDIDATE/core/rules" ] && [ -d "$SUBMODULE_CANDIDATE/adapters/languages" ]; then
    HELPER_SCRIPT="$SUBMODULE_CANDIDATE/core/scripts/check_layer_imports.py"
    ADAPTERS_DIR="$SUBMODULE_CANDIDATE/adapters"
  fi
fi

if [ -z "$HELPER_SCRIPT" ]; then
  CONSUMER_CANDIDATE="$PROJECT_DIR/.claude"
  if [ -f "$CONSUMER_CANDIDATE/scripts/check_layer_imports.py" ] && [ -d "$CONSUMER_CANDIDATE/adapters/languages" ]; then
    HELPER_SCRIPT="$CONSUMER_CANDIDATE/scripts/check_layer_imports.py"
    ADAPTERS_DIR="$CONSUMER_CANDIDATE/adapters"
  fi
fi

if [ -z "$HELPER_SCRIPT" ]; then
  THIS_DIR="$(cd "$(dirname "$0")" && pwd)"
  CANDIDATE="$(dirname "$(dirname "$THIS_DIR")")"
  if [ -d "$CANDIDATE/core/rules" ] && [ -d "$CANDIDATE/adapters/languages" ]; then
    HELPER_SCRIPT="$CANDIDATE/core/scripts/check_layer_imports.py"
    ADAPTERS_DIR="$CANDIDATE/adapters"
  fi
fi

PROJECT_YAML="$PROJECT_DIR/.claude/project.yaml"

# --- Guard 2 (project-specific): DIP layer imports ------------------------
if [ -f "$PROJECT_YAML" ] && [ -n "$HELPER_SCRIPT" ] && command -v python3 >/dev/null 2>&1; then
  LANGUAGE=$(python3 -c "
import sys, yaml
try:
    with open('$PROJECT_YAML') as fh:
        d = yaml.safe_load(fh) or {}
    print((d.get('stack') or {}).get('language') or '')
except Exception:
    pass
" 2>/dev/null)

  if [ -n "$LANGUAGE" ]; then
    ADAPTER="$ADAPTERS_DIR/languages/$LANGUAGE.yaml"
    if [ -f "$ADAPTER" ]; then
      TMP_CONTENT=$(mktemp)
      trap 'rm -f "$TMP_CONTENT"' EXIT
      printf '%s' "$CONTENT" > "$TMP_CONTENT"

      # Normalize FILE_PATH to project-relative
      REL_FILE="$FILE_PATH"
      case "$REL_FILE" in
        "$PROJECT_DIR"/*) REL_FILE="${REL_FILE#"$PROJECT_DIR"/}" ;;
      esac

      HELPER_OUT=$(python3 "$HELPER_SCRIPT" \
        --file "$REL_FILE" \
        --content-file "$TMP_CONTENT" \
        --project-yaml "$PROJECT_YAML" \
        --adapter "$ADAPTER" 2>/dev/null) && HELPER_RC=0 || HELPER_RC=$?

      if [ "$HELPER_RC" = "2" ]; then
        # Pass helper JSON as-is for structured downstream consumption,
        # wrapped in the decision envelope expected by Claude Code hooks.
        python3 -c "
import json, sys
v = json.loads('''$HELPER_OUT''')
reason = (
    f\"DIP VIOLATION: {v.get('reason','')}\n\"
    f\"File: {v.get('file','')} (layer: {v.get('source_layer','?')})\n\"
    f\"Import: {v.get('violation_import','')}\"
)
print(json.dumps({'decision': 'block', 'reason': reason}))
" >&2
        exit 2
      fi
    fi
  fi
fi

exit 0
