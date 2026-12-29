"""Fails when the quality of LoopRag is below the recorded limits. It calls no model.

  python -m looprag_benchmark.gate <folder of the tuning half> <answers.jsonl> <limits.json>
"""

import json
import statistics
import sys
from pathlib import Path

from .score import found, states_the_fact

#: What LoopRag answers when the documents have no answer: `refusal.ts` has the same sentences.
REFUSALS = {
    "I cannot answer based on the provided context.",
    "Não consigo responder com base nos documentos.",
    "No puedo responder con base en los documentos.",
}


def measures(questions: dict[str, dict], records: list[dict]) -> dict[str, float]:
    answerable = [r for r in records if questions[r["id"]]["kind"] != "none"]
    without = [r for r in records if questions[r["id"]]["kind"] == "none"]
    return {
        "states_the_fact": statistics.mean(states_the_fact(questions[r["id"]], r["answer"]) for r in answerable),
        "documents_found": statistics.mean(found(questions[r["id"]], r["passages"]) == 1 for r in answerable),
        "refused_without_an_answer": statistics.mean(r["answer"] in REFUSALS for r in without),
    }


def main(arguments: list[str]) -> int:
    if len(arguments) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    folder, answers, limits = map(Path, arguments)
    questions = {q["id"]: q for q in json.loads((folder / "questions.json").read_text())}
    if any("-tuning-" not in name for name in questions):
        raise SystemExit("this check reads only the tuning half: nothing may be adjusted to the others")
    records = [json.loads(line) for line in answers.read_text().splitlines()]
    if {r["id"] for r in records} != set(questions):
        print("some questions have no answer in the file, so the scores would not be of the whole set")
        return 1
    measured, dropped = measures(questions, records), 0
    print("| Measure | This commit | Limit |\n| --- | --- | --- |")
    for name, limit in json.loads(limits.read_text()).items():
        print(f"| {name} | {measured[name]:.1%} | {limit:.1%} |")
    print()
    for name, limit in json.loads(limits.read_text()).items():
        if measured[name] < limit:
            dropped += 1
            print(f"::error::{name} dropped to {measured[name]:.1%}, below the limit of {limit:.1%}")
    return 1 if dropped else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
