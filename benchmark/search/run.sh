#!/usr/bin/env bash
# Compares the search by words of two versions of LoopRag, with 5,000 and with 50,000 documents (#545).
#   DATABASE=postgres://... benchmark/search/run.sh <checkout of the version before> <output folder>
# DATABASE is a server where it may create databases. It calls no model. Only numbers go to the output.
set -euo pipefail

before="$(cd "$1" && pwd)"
mkdir -p "$2"
output="$(cd "$2" && pwd)"
after="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
tsx="$after/packages/core/node_modules/.bin/tsx"

cd "$after/benchmark"
uv run python -m looprag_benchmark.many_documents build "$work"
"$tsx" search/split.mjs "$work/files" >"$work/passages.jsonl"
for size in 5000 50000; do
  for version in before after; do
    psql "$DATABASE/postgres" --quiet --command "CREATE DATABASE many_$version"
    mkdir -p "$output/$version"
    "$tsx" search/rank.mjs "${!version}/packages/core" "$DATABASE/many_$version" "$work/passages.jsonl" \
      "$work/names-$size.json" "$work/questions.json" >"$output/$version/$size.jsonl"
    psql "$DATABASE/postgres" --quiet --command "DROP DATABASE many_$version"
  done
done
uv run python -m looprag_benchmark.many_documents report "$work" "$output/before" "$output/after" | tee "$output/report.md"
