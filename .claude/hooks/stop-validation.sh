#!/bin/bash
# Stop hook: end-of-session sanity checks for Theo Database (Go + K8s).
#
# Behavior (all warn-first — output is advisory context for Claude, never blocking):
#   1. TDD gate: for every changed Go production file (cmd/, internal/, pkg/, api/),
#      check whether a matching _test.go exists in the same package. If not, warn.
#   2. Locked-item drift: if CLAUDE.md was modified in lines touching the locked
#      anchors (Stack alvo, Postgres versions, anchor dogfood, Git rules,
#      extension whitelist), warn — strategic review required.
#   3. Pre-release honesty: if README.md was modified, scan for production-ready claims.
#   4. CHANGELOG discipline (Inquebrável Rule 6): if Go source under cmd/internal/pkg/api/
#      changed but CHANGELOG.md did not, warn.
#
# Always exit 0 — stdout is fed back to Claude.

set -uo pipefail

PROJECT_DIR="${CLAUDE_PROJECT_DIR:-.}"
cd "$PROJECT_DIR"

# ----------------------------------------------------------------------------
# Collect ALL modified files (unstaged + staged + last commit)
# ----------------------------------------------------------------------------
UNSTAGED=$(git diff --name-only 2>/dev/null || true)
STAGED=$(git diff --cached --name-only 2>/dev/null || true)
LAST_COMMIT=$(git diff --name-only HEAD~1..HEAD 2>/dev/null || true)

ALL_FILES=$(echo -e "${UNSTAGED}\n${STAGED}\n${LAST_COMMIT}" | sort -u | grep -v '^$' || true)

if [ -z "$ALL_FILES" ]; then
  exit 0
fi

WARNINGS=()

# ----------------------------------------------------------------------------
# 1. TDD gate (warn-first) — Go convention: foo_test.go next to foo.go
# ----------------------------------------------------------------------------
# Scope: production Go under cmd/, internal/, pkg/, api/. Exclude:
#   - _test.go files themselves
#   - zz_generated_*.go (controller-runtime / deepcopy generated)
#   - doc.go (package-level docs)
SRC_CHANGED=$(echo "$ALL_FILES" | grep -E '^(cmd|internal|pkg|api)/.+\.go$' \
  | grep -vE '_test\.go$' \
  | grep -vE '(^|/)zz_generated[^/]*\.go$' \
  | grep -vE '(^|/)doc\.go$' || true)

if [ -n "$SRC_CHANGED" ]; then
  MISSING_TESTS=()
  while IFS= read -r src_file; do
    [ -z "$src_file" ] && continue

    pkg_dir=$(dirname "$src_file")
    base_no_ext=$(basename "$src_file" .go)

    # Candidate: <name>_test.go in the same package directory
    if [ -f "${pkg_dir}/${base_no_ext}_test.go" ]; then
      continue
    fi

    # Fallback: ANY *_test.go in the same package directory (Go tests are package-level,
    # not file-level — a single suite per package is idiomatic)
    found=$(find "$pkg_dir" -maxdepth 1 -name '*_test.go' -print -quit 2>/dev/null || true)
    if [ -n "$found" ]; then
      continue
    fi

    MISSING_TESTS+=("$src_file")
  done <<< "$SRC_CHANGED"

  if [ ${#MISSING_TESTS[@]} -gt 0 ]; then
    msg="TDD gate (warn-first) — Inquebrável Rule 5 + 7: the following Go source files have no _test.go in their package:"
    for f in "${MISSING_TESTS[@]}"; do
      msg+="\n    - $f"
    done
    msg+="\n  Theo Database testing rules require unit tests for every translation (TheoDatabaseCluster spec → CNPG resources). See .claude/rules/testing.md."
    WARNINGS+=("$msg")
  fi
fi

# ----------------------------------------------------------------------------
# 2. Locked-item drift in CLAUDE.md
# ----------------------------------------------------------------------------
# Theo Database locks: Stack alvo (CNPG/ArgoCD/Barman/PgBouncer/cert-manager/External Secrets),
# Postgres versions (16, 17), anchor dogfood (control-plane-self-host),
# Inquebrável Git rules, extension whitelist.
if echo "$ALL_FILES" | grep -qE '^CLAUDE\.md$'; then
  DIFF=$(git diff CLAUDE.md 2>/dev/null || true)
  if [ -n "$DIFF" ]; then
    if echo "$DIFF" | grep -qE '^[-+].*(Stack alvo|Cloud Native PG|CNPG|ArgoCD|Barman|PgBouncer|cert-manager|External Secrets|controller-runtime|grpc-gateway)'; then
      WARNINGS+=("CLAUDE.md was modified in lines that touch the locked Stack alvo (§ 2). Stack changes require ADR — confirm strategic review before considering the task done.")
    fi
    if echo "$DIFF" | grep -qE '^[-+].*(Postgres 16|Postgres 17|PostgreSQL 16|PostgreSQL 17|Versões suportadas)'; then
      WARNINGS+=("CLAUDE.md was modified in lines that touch the supported Postgres versions. Per § 2, MVP supports 16 and 17 only — expansion requires ADR.")
    fi
    if echo "$DIFF" | grep -qE '^[-+].*(control-plane-self-host|anchor scenario|Anchor scenario)'; then
      WARNINGS+=("CLAUDE.md was modified in lines that touch the dogfood anchor scenario. Per dogfood-golden-rule.md, the anchor MUST NOT be silently swapped — ADR required.")
    fi
    if echo "$DIFF" | grep -qE '^[-+].*(pg_stat_statements|pgcrypto|postgis|pg_trgm|uuid-ossp|pgvector|whitelist curada)'; then
      WARNINGS+=("CLAUDE.md was modified in lines that touch the extension whitelist (§ 4.2). Adding/removing an extension requires an ADR.")
    fi
    if echo "$DIFF" | grep -qE '^[-+].*(git checkout|git revert|git push --force|git reset --hard)'; then
      WARNINGS+=("CLAUDE.md was modified in lines that touch the Inquebrável Git rules. These are NON-NEGOTIABLE — softening requires explicit policy reversal at the team level.")
    fi
  fi
fi

# ----------------------------------------------------------------------------
# 3. README.md production claims
# ----------------------------------------------------------------------------
if echo "$ALL_FILES" | grep -qE '^README\.md$'; then
  README_DIFF=$(git diff README.md 2>/dev/null || true)
  if echo "$README_DIFF" | grep -qiE '^\+.*\bproduction[[:space:]]?-?[[:space:]]?(ready|grade)\b'; then
    WARNINGS+=("README.md introduces a 'production-ready' claim. Theo Database is pre-release until v1.0 with PRD §11 acceptance criteria green AND /dogfood EVIDENCE_SUFFICIENT per dogfood-golden-rule.md. Invoke /dogfood before publishing.")
  fi
  if echo "$README_DIFF" | grep -qiE '^\+.*\b(99\.9|99\.95|99\.99)[[:space:]]?%[[:space:]]?(uptime|sla)'; then
    WARNINGS+=("README.md introduces a specific SLA/uptime number. Per CLAUDE.md § 6 (Honestidade pré-release), specific SLAs require ≥ 90 days of measurement in real production. Remove or qualify.")
  fi
fi

# ----------------------------------------------------------------------------
# 4. CHANGELOG discipline (Inquebrável Rule 6) — Go layout
# ----------------------------------------------------------------------------
if [ -f "CHANGELOG.md" ]; then
  CODE_OR_TESTS=$(echo "$ALL_FILES" | grep -E '^(cmd|internal|pkg|api|test)/.+\.go$' || true)
  if [ -n "$CODE_OR_TESTS" ] && ! echo "$ALL_FILES" | grep -qE '^CHANGELOG\.md$'; then
    WARNINGS+=("CHANGELOG.md not updated despite changes under cmd/, internal/, pkg/, api/, or test/. Inquebrável Rule 6: every code change updates the [Unreleased] section.")
  fi
fi

# ----------------------------------------------------------------------------
# Report
# ----------------------------------------------------------------------------
if [ ${#WARNINGS[@]} -gt 0 ]; then
  echo "============================================"
  echo "  STOP VALIDATION — ADVISORY WARNINGS"
  echo "============================================"
  echo ""
  for w in "${WARNINGS[@]}"; do
    echo -e "  [WARN] $w"
    echo ""
  done
  echo "--------------------------------------------"
  echo "These are advisory (warn-first). Address them or document why they are intentional before considering the session complete."
fi

exit 0
