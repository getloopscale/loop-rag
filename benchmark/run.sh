#!/usr/bin/env bash
# Measures one system on one half of the questions.
#
#   OPENAI_API_KEY=... benchmark/run.sh <system> <questions> <dollars> <output folder> [rounds] [per kind]
#
# <questions> is tuning, held_out, proof, enterprise, history, or a set of external.py: wixqa, vidore and their -pilot,
# or one of the parts of practice.py, to improve LoopRag with: their report has the stages of stages.py.
# Needs Docker and uv. The system reaches the models only through the proxy, which holds the key
# and stops at the given number of dollars. JUDGE=yes judges the answers with RAGAS, NOISE_QUESTIONS
# is how many of them get the noise sensitivity, and AGREEMENT=yes compares the judge with labels.
# ANSWERS=<folder of an earlier run> judges those answers again and does not start the system.
# With ONLY_MISSING=yes it keeps the verdicts of that run, and judges the answers that have none.
# The system `noise-check` starts nothing: it tells how the noise is scored on answers of a known score.
# The system `outcome-check` starts nothing: it compares the judge with the answers of labelled.json.
# `enterprise` is EnterpriseRAG-Bench (enterprise.py): DOCUMENTS is how many of its documents to index,
# 0 for all, and its own script judges, with JUDGE_MODEL and, with CORRECTION=yes, its own correction
# of the reference documents. The leaderboard has scores of all the documents, with gpt-5.4 and CORRECTION.
# SETTINGS changes LoopRag for this run, as in "LOOPRAG_TRIALS=closest LOOPRAG_ANSWER_MODEL=gpt-6.1-sol".
set -euo pipefail
cd "$(dirname "$0")"
system=$1 half=$2 dollars=$3 output=$4
shift 4
mkdir -p "$output"
output=$(cd "$output" && pwd)
key=${OPENAI_API_KEY:?the proxy needs the key of the provider}
unset OPENAI_API_KEY

for setting in ${SETTINGS:-}; do
  case "$setting" in
    LOOPRAG_TRIALS=* | LOOPRAG_CHOICE_MODEL=* | LOOPRAG_ANSWER_MODEL=*) export "${setting?}" ;;
    *) echo "a run cannot change this setting: $setting" >&2; exit 2 ;;
  esac
done
echo "${SETTINGS:-none}" >"$output/settings.md"

measuring=(uv run --no-sync python)
stack() { :; }
# Defines `stack`, `start` and `health`. A library also changes `measuring`.
# shellcheck source=/dev/null
if [[ "$system" != *-check ]]; then source "stacks/$system.sh"; fi

finish() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    stack ps --all >&2 || true
    stack logs --no-color --tail 200 >&2 || true
    tail -20 "$output/proxy.log" >&2 || true
  fi
  stack down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [ -n "${proxy:-}" ]; then kill "$proxy" 2>/dev/null || true; fi
  exit "$status"
}
trap finish EXIT

if [ "${JUDGE:-}" = yes ] || [ "${AGREEMENT:-}" = yes ] || [[ "$system" = *-check ]]; then uv sync --locked --quiet --group judge; else uv sync --locked --quiet; fi
if [ "$half" = enterprise ]; then
  uv run --no-sync python -m looprag_benchmark.enterprise build "$output/set" "${DOCUMENTS:-5000}"
elif [[ "$half" = wixqa* || "$half" = vidore* ]]; then
  uv run --no-sync --with pyarrow==22.0.0 python -m looprag_benchmark.external build "$half" "$output/set" | tee "$output/set.json"
  cp "$output/set/questions.json" "$output/questions.json"
  # These questions do not say that they are about the documents.
  export ONYX_DOCUMENTS_ONLY=yes
elif [[ "$half" = practice* ]]; then
  uv run --no-sync python -m looprag_benchmark.practice build "$half" "$output/set" | tee "$output/set.json"
  cp "$output/set/questions.json" "$output/questions.json"
  if [ "$system" = looprag ]; then export STAGES=yes; fi
  if [ "$half" = practice-search ]; then set -- 0; JUDGE=no; fi
elif [[ "$half" = history* ]]; then
  uv run --no-sync python -m looprag_benchmark.history "$output/set" "$half" | tee "$output/set.json"
  cp "$output/set/questions.json" "$output/questions.json"
else
  uv run --no-sync python -m looprag_benchmark.build "$half" "$output/set"
fi
OPENAI_API_KEY=$key uv run --no-sync python -m looprag_benchmark.proxy "$output/spent.json" "$dollars" "$output/choices.jsonl" 2>"$output/proxy.log" &
proxy=$!
export JUDGE_URL=http://127.0.0.1:8090/judge/v1
if [[ "$system" = *-check ]]; then
  curl --silent --output /dev/null --retry 20 --retry-delay 1 --retry-all-errors http://127.0.0.1:8090/
  known=$output/set
  if [ "$system" = outcome-check ]; then known=labelled.json; fi
  uv run --no-sync python -m "looprag_benchmark.${system//-/_}" "$known" "$output/$system.jsonl" | tee "$output/report.md"
  exit 0
fi
if [ -n "${ANSWERS:-}" ]; then
  cp "$ANSWERS/answers.jsonl" "$ANSWERS/run.json" "$output/"
  if [ "${ONLY_MISSING:-}" = yes ]; then cp "$ANSWERS/verdicts.jsonl" "$output/"; fi
else
  start
  curl --silent --fail --output /dev/null --retry 200 --retry-delay 3 --retry-all-errors "$health"
  export LOOPRAG_ADMIN_BOOTSTRAP_TOKEN=benchmark-bootstrap
  "${measuring[@]}" -m looprag_benchmark.measure "$system" "$output/set" "$output/answers.jsonl" "$@" | tee "$output/run.json"
fi
agreed=0
if [ "${AGREEMENT:-}" = yes ]; then
  uv run --no-sync python -m looprag_benchmark.agreement "$output/set" "$output" "$output/answers.jsonl" || agreed=$?
fi
if [ "$half" = enterprise ]; then
  uv run --no-sync python -m looprag_benchmark.enterprise answers "$output/set" "$output/answers.jsonl" "$output"
  if [ "${JUDGE:-}" = yes ]; then
    model=${JUDGE_MODEL:-gpt-5.6-luna} correction=(--no-correction)
    if [ "${CORRECTION:-}" = yes ]; then correction=(--updated-questions-file "$output/set/corrected.jsonl"); fi
    judge=$output/set/judge
    git init --quiet "$judge"
    git -C "$judge" sparse-checkout set src
    git -C "$judge" fetch --quiet --depth 1 --filter=blob:none \
      https://github.com/onyx-dot-app/EnterpriseRAG-Bench d36685e273713975ee20299bbf1ab64165575b3c
    git -C "$judge" -c advice.detachedHead=false checkout --quiet FETCH_HEAD
    mkdir -p "$judge/generated_data"
    ln -s "$output/set/sources" "$judge/generated_data/sources"
    python=$(uv run --no-sync python -c 'import sys; print(sys.executable)')
    (cd "$judge" && LLM_API_KEY=the-proxy-has-the-key OPENAI_BASE_URL=$JUDGE_URL LLM_MODEL_NAME=$model \
      "$python" -m src.scripts.answer_evaluation.metrics_based_eval --parallelism 4 "${correction[@]}" \
      --answers-file "$output/enterprise-answers.jsonl" --questions-file "$output/set/asked.jsonl" \
      --results-file "$output/enterprise-results.json") </dev/null >"$output/judge.log"
    {
      echo "### $system, EnterpriseRAG-Bench"
      echo
      uv run --no-sync python -m looprag_benchmark.enterprise report \
        "$output/set" "$output" "$model" "${CORRECTION:-no}" "$dollars" || touch "$output/set/not-valid"
      echo
      echo '```json'
      cat "$output/run.json" "$output/spent.json"
      echo '```'
    } | tee "$output/report.md"
    if [ -f "$output/set/not-valid" ]; then exit 1; fi
  fi
  exit 0
fi
if [ "${JUDGE:-}" = yes ]; then
  uv run --no-sync python -m looprag_benchmark.judge \
    "$output/set" "$output/answers.jsonl" "$output/verdicts.jsonl" "${NOISE_QUESTIONS:-0}"
fi
{
  echo "### $system, $half"
  echo
  echo "Settings of the run: $(cat "$output/settings.md")"
  echo
  if [[ "$half" = wixqa* || "$half" = vidore* ]]; then
    cat "$output/set.json"
    if [ "${JUDGE:-}" = yes ]; then uv run --no-sync python -m looprag_benchmark.external report "$output/set" "$output"; fi
  elif [[ "$half" = practice* || "$half" = history* ]]; then
    cat "$output/set.json"
    uv run --no-sync python -m looprag_benchmark.stages "$output/set" "$output"
  else
    uv run --no-sync python -m looprag_benchmark.score "$output/set" "$output/answers.jsonl"
  fi
  echo
  echo '```json'
  cat "$output/run.json" "$output/spent.json"
  echo '```'
  if [ -f "$output/agreement.md" ]; then cat "$output/agreement.md"; fi
} | tee "$output/report.md"
exit "$agreed"
