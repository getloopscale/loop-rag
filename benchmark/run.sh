#!/usr/bin/env bash
# Measures one system on one half of the questions.
#
#   OPENAI_API_KEY=... benchmark/run.sh <system> <tuning|held_out> <dollars> <output folder> [rounds] [per kind]
#
# Needs Docker and uv. The system reaches the models only through the proxy, which holds the key
# and stops at the given number of dollars. JUDGE=yes judges the answers with RAGAS, NOISE_QUESTIONS
# is how many of them get the noise sensitivity, and AGREEMENT=yes compares the judge with labels.
# ANSWERS=<folder of an earlier run> judges those answers again and does not start the system.
set -euo pipefail
cd "$(dirname "$0")"
system=$1 half=$2 dollars=$3 output=$4
shift 4
mkdir -p "$output"
output=$(cd "$output" && pwd)
key=${OPENAI_API_KEY:?the proxy needs the key of the provider}
unset OPENAI_API_KEY

measuring=(uv run --no-sync python)
# Defines `stack`, `start` and `health`. A library also changes `measuring`.
# shellcheck source=/dev/null
source "stacks/$system.sh"

finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    stack ps --all >&2 || true
    stack logs --no-color --tail 60 >&2 || true
    tail -20 "$output/proxy.log" >&2 || true
  fi
  stack down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [ -n "${proxy:-}" ]; then kill "$proxy" 2>/dev/null || true; fi
  exit "$status"
}
trap finish EXIT

if [ "${JUDGE:-}" = yes ] || [ "${AGREEMENT:-}" = yes ]; then uv sync --locked --quiet --group judge; else uv sync --locked --quiet; fi
uv run --no-sync python -m looprag_benchmark.build "$half" "$output/set"
OPENAI_API_KEY=$key uv run --no-sync python -m looprag_benchmark.proxy "$output/spent.json" "$dollars" 2>"$output/proxy.log" &
proxy=$!
if [ -n "${ANSWERS:-}" ]; then
  cp "$ANSWERS/answers.jsonl" "$ANSWERS/run.json" "$output/"
else
  start
  curl --silent --fail --output /dev/null --retry 200 --retry-delay 3 --retry-all-errors "$health"
  export LOOPRAG_ADMIN_BOOTSTRAP_TOKEN=benchmark-bootstrap
  "${measuring[@]}" -m looprag_benchmark.measure "$system" "$output/set" "$output/answers.jsonl" "$@" | tee "$output/run.json"
fi
export JUDGE_URL=http://127.0.0.1:8090/judge/v1
agreed=0
if [ "${AGREEMENT:-}" = yes ]; then
  uv run --no-sync python -m looprag_benchmark.agreement "$output/set" "$output" "$output/answers.jsonl" || agreed=$?
fi
if [ "${JUDGE:-}" = yes ]; then
  uv run --no-sync python -m looprag_benchmark.judge \
    "$output/set" "$output/answers.jsonl" "$output/verdicts.jsonl" "${NOISE_QUESTIONS:-0}"
fi
{
  echo "### $system, $half"
  echo
  uv run --no-sync python -m looprag_benchmark.score "$output/set" "$output/answers.jsonl"
  echo
  echo '```json'
  cat "$output/run.json" "$output/spent.json"
  echo '```'
  if [ -f "$output/agreement.md" ]; then cat "$output/agreement.md"; fi
} | tee "$output/report.md"
exit "$agreed"
