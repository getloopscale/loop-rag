#!/usr/bin/env bash
# Runs one package script in each of the given workspace packages, one after the other:
#   run-in-packages.sh lint looprag-core looprag-mcp
# Every package runs even after another fails, and the exit status is 1 when any failed. One at a
# time because a type-aware lint or a typecheck can pass 2 GB of memory (#234).
set -euo pipefail
[ "$#" -ge 2 ] || { echo "usage: $0 <script> <package>..." >&2; exit 2; }
script=$1
shift
status=0
for package in "$@"; do
  echo "::group::$package: $script"
  result=0
  pnpm --filter "$package" run "$script" || result=$?
  echo "::endgroup::"
  if [ "$result" -ne 0 ]; then
    echo "::error::$package: $script failed"
    status=1
  fi
done
exit "$status"
