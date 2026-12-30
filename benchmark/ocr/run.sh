#!/usr/bin/env bash
# Measures OCR on real pages (#538): benchmark/ocr/run.sh development|reserved <output folder> [engine ...]
# It calls no paid model. The pages stay in a temporary folder and only numbers go to the output.
set -euo pipefail

half="$1" output="$2"
shift 2
engines=("${@:-product}")
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
parts="$(nproc)"
mkdir -p "$output"

cd "$here"
uv run --group ocr python -m looprag_benchmark.ocr_pages "$half" "$work/pages"

# The models of PP-OCRv6 come with the Python package that this measurement already compares with.
LOOPRAG_OCR_MODELS="$(uv run --group ocr python -c 'import rapidocr, pathlib; print(pathlib.Path(rapidocr.__file__).parent / "models")')"
export LOOPRAG_OCR_MODELS

arguments=()
for engine in "${engines[@]}"; do
  started="$SECONDS" running=()
  for ((part = 0; part < parts; part++)); do
    if [[ "$engine" == product || "$engine" == wasm-* ]]; then
      ../packages/core/node_modules/.bin/tsx ocr/read-product.mjs "$engine" "$work/pages" "$part" "$parts" > "$work/$engine-$part.jsonl" 2> "$work/$engine-$part.log" &
    else
      uv run --group ocr python ocr/read_other.py "$engine" "$work/pages" "$part" "$parts" \
        > "$work/$engine-$part.jsonl" 2> "$work/$engine-$part.log" &
    fi
    running+=("$!")
  done
  # A reader that dies must stop the run: its pages would count as badly read.
  for process in "${running[@]}"; do
    wait "$process" || { echo "a reader of $engine stopped" >&2; tail -n 5 "$work/$engine"-*.log >&2; exit 1; }
  done
  cat "$work/$engine"-*.jsonl > "$work/$engine.jsonl"
  echo "$engine read $(wc -l < "$work/$engine.jsonl") pages in $((SECONDS - started)) seconds"
  arguments+=("$engine=$work/$engine.jsonl")
done

uv run --group ocr python -m looprag_benchmark.ocr_score "$output/ocr-$half.csv" "$work/pages/pages.json" "${arguments[@]}" | tee "$output/ocr-$half.md"
