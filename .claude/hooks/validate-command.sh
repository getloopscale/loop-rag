#!/bin/bash
# PreToolUse hook for Bash: blocks destructive commands.
# Reflects the Inquebrável git rules from /home/paulo/.claude/CLAUDE.md.
# Exit 0 = allow, Exit 2 = block (stderr is shown to Claude).

set -euo pipefail

INPUT=$(cat)
COMMAND=$(echo "$INPUT" | jq -r '.tool_input.command // empty')

if [ -z "$COMMAND" ]; then
  exit 0
fi

# --- Inquebrável git rules (CLAUDE.md PARTE I §4) ---
if echo "$COMMAND" | grep -qE 'git[[:space:]]+checkout([[:space:]]|$)'; then
  echo "BLOCKED: 'git checkout' is forbidden by Inquebrável Rule 4. Use 'git switch' or 'git restore' instead." >&2
  exit 2
fi

if echo "$COMMAND" | grep -qE 'git[[:space:]]+revert([[:space:]]|$)'; then
  echo "BLOCKED: 'git revert' is forbidden by Inquebrável Rule 4. Create a new commit that reverses the change explicitly." >&2
  exit 2
fi

if echo "$COMMAND" | grep -qE 'git[[:space:]]+push[[:space:]]+(-f([[:space:]]|$)|--force([[:space:]]|$))'; then
  echo "BLOCKED: force push is forbidden. Use --force-with-lease only when explicitly authorized." >&2
  exit 2
fi

if echo "$COMMAND" | grep -qE 'git[[:space:]]+reset[[:space:]]+--hard'; then
  echo "BLOCKED: 'git reset --hard' is forbidden. Use 'git stash' or create a branch instead." >&2
  exit 2
fi

# --- No work directly on main (CLAUDE.md PARTE I §4) ---
BRANCH=$(git branch --show-current 2>/dev/null || echo "unknown")
if [ "$BRANCH" = "main" ]; then
  if echo "$COMMAND" | grep -qE 'git[[:space:]]+commit([[:space:]]|$)'; then
    echo "BLOCKED: never commit directly to main (Inquebrável Rule 4). Create a feature branch with 'git switch -c'." >&2
    exit 2
  fi
fi

# --- rm -rf on dangerous paths ---
if echo "$COMMAND" | grep -qE 'rm[[:space:]]+-rf?[[:space:]]+(/[[:space:]]*$|/[[:space:]]|/\*|~[[:space:]]*$|~[[:space:]]|\$HOME|/home([[:space:]]|/|$)|/etc([[:space:]]|/|$)|/usr([[:space:]]|/|$)|/var([[:space:]]|/|$)|/bin([[:space:]]|/|$)|/lib([[:space:]]|/|$)|/opt([[:space:]]|/|$)|/boot([[:space:]]|/|$)|/root([[:space:]]|/|$))'; then
  echo "BLOCKED: 'rm -rf' on a system path. Scope deletions to project-relative paths or /tmp/." >&2
  exit 2
fi

# --- .claude/knowledge-base/references/ is read-only study material ---
# Only block clear WRITE/MODIFY operations targeting .claude/knowledge-base/references/.
# Read-only ops (test, ls, cat, head, tail, find, grep, for-loops, Read/Glob tools)
# are explicitly allowed — they are needed for /discover-execute and /discover-plan.
#
# Anchor the verb to a shell-segment boundary (start, space, `;`, `&&`, `||`, `|`, `(`)
# so substrings like "cp" inside "docker-compose" don't false-positive.
# Permits intermediate args/flags between verb and .claude/knowledge-base/references/ via `[^;&|]*`.
#
# Escape hatch: presence of `.claude/.references-bootstrap` marker file unblocks
# WRITE ops to references/ AND tools/. Use ONLY for initial population
# (git clone, bootstrap mv from another location). After the bootstrap,
# DELETE the marker — leaving it in place defeats the read-only invariant.
# Audit trail: every bootstrap MUST cite the source in CHANGELOG.md under Added/Changed.
#
# Known limitation: regex-based shell parsing cannot distinguish bare `rm .claude/knowledge-base/references/`
# from `rm` appearing inside a quoted string (e.g., `echo 'this rm in a string'
# .claude/knowledge-base/references/foo`). The latter false-positives. Workaround: rephrase the echo
# without the verb-name keyword, or use `printf '%s\n' "$VAR"` style.
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-$(pwd)}"
if [ ! -f "$PROJECT_DIR/.claude/.references-bootstrap" ]; then
  if echo "$COMMAND" | grep -qE '(^|[[:space:]]|;|&&|\|\||\||\()[[:space:]]*((rm|mv|cp|sed[[:space:]]+-i|tee)[[:space:]]+[^;&|]*(\./)?.claude/knowledge-base/(references|tools)/|>{1,2}[[:space:]]+(\./)?.claude/knowledge-base/(references|tools)/)'; then
    echo "BLOCKED: '.claude/knowledge-base/references/' (projetos similares — inspiração) e '.claude/knowledge-base/tools/' (ferramentas que dependemos — CNPG/ArgoCD/k3d/rustfs) são read-only. Nunca modifique/delete/renomeie nada lá. Capture achados em .claude/knowledge-base/discoveries/blueprints/. Para bootstrap inicial (git clone, mv de outro lugar), crie '.claude/.references-bootstrap' (com rationale dentro) E cite a fonte no CHANGELOG.md; remova o marker assim que terminar." >&2
    exit 2
  fi
fi

# --- No Co-Authored-By trailers in commit messages (user policy 2026-05-22) ---
# Blocks any `git commit` whose message body contains the literal "Co-Authored-By"
# (case-insensitive). User policy: this project's git history must not carry
# co-authorship trailers. The check fires on the command text, which covers:
#   - inline:    git commit -m "msg ... Co-Authored-By: ..."
#   - heredoc:   git commit -m "$(cat <<'EOF' ... Co-Authored-By: ... EOF)"
#   - amend:     git commit --amend -m "... Co-Authored-By: ..."
# Workaround for false-positive: if you genuinely need to mention the literal
# string "Co-Authored-By" inside a commit message body (e.g., a CHANGELOG entry
# describing this policy), use printf via a temp file:
#   printf '%s\n' "..." > /tmp/msg && git commit -F /tmp/msg
# The -F path is the documented escape hatch; -F + a file with the trailer is
# also caught by reading the file content, but the hook only sees the command
# text so -F is the loophole. Use carefully; the policy is on the author.
if echo "$COMMAND" | grep -qE 'git[[:space:]]+commit' && echo "$COMMAND" | grep -qiE 'co-authored-by'; then
  echo "BLOCKED: 'Co-Authored-By:' trailers are forbidden on this project's commits (user policy carried over from prior project, 2026-05-22). Remove the trailer from the commit message body." >&2
  exit 2
fi

# --- Publish guards: project is pre-release ---
# Theo Database ships Go binaries (operator, theodb CLI) + Helm charts + OCI images.
# Block publish to known registries until v1.0 with dogfood evidence sufficient.
if echo "$COMMAND" | grep -qE '(helm[[:space:]]+push|docker[[:space:]]+push|skopeo[[:space:]]+copy|goreleaser[[:space:]]+release|gh[[:space:]]+release[[:space:]]+create)'; then
  echo "BLOCKED: Theo Database is pre-release. Publishing artifacts (Helm chart, OCI image, GitHub release) requires explicit human authorization plus PRD §11 criteria green and /dogfood EVIDENCE_SUFFICIENT per dogfood-golden-rule.md." >&2
  exit 2
fi

# --- pip / pip install / poetry inside .claude/knowledge-base/references/ (Python sub-projects exist there) ---
if echo "$COMMAND" | grep -qE '(pip|poetry|uv)[[:space:]]+install' && pwd | grep -q '.claude/knowledge-base/references/'; then
  echo "BLOCKED: never install dependencies inside .claude/knowledge-base/references/. Those are read-only clones." >&2
  exit 2
fi

exit 0
