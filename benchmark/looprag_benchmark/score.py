"""What can be told without a model: did the answer say the fact, and did the search find its documents.

  python -m looprag_benchmark.score <folder of the half> <answers.jsonl>
"""

import json
import re
import statistics
import sys
from pathlib import Path

from .world import KINDS, LANGUAGES


def says(answer: str, spelling: str) -> bool:
    """The spelling is in the answer, and is not a part of a longer number or word."""
    return re.search(rf"(?<!\w)(?<!\d[.,]){re.escape(spelling)}(?!\w|[.,]\d)", answer, re.IGNORECASE) is not None


def states_the_fact(question: dict, answer: str) -> bool:
    return all(any(says(answer, spelling) for spelling in group) for group in question["must_say"])


def found(question: dict, passages: list[dict]) -> float:
    """The share of the documents of the answer that the search returned."""
    names = {Path(passage["document"]).stem for passage in passages}
    return len(names & set(question["documents"])) / len(question["documents"])


def table(questions: dict[str, dict], records: list[dict]) -> str:
    lines = ["| Questions | Asked | All documents found | States the fact |", "| --- | --- | --- | --- |"]

    def row(name: str, chosen: list[dict]) -> None:
        if not chosen:
            return
        complete = statistics.mean(found(questions[r["id"]], r["passages"]) == 1 for r in chosen)
        stated = statistics.mean(states_the_fact(questions[r["id"]], r["answer"]) for r in chosen)
        lines.append(f"| {name} | {len(chosen)} | {complete:.1%} | {stated:.1%} |")

    answerable = [r for r in records if questions[r["id"]]["kind"] != "none"]
    row("all with an answer", answerable)
    for kind in KINDS:
        row(kind, [r for r in answerable if questions[r["id"]]["kind"] == kind])
    for language in LANGUAGES:
        row(language, [r for r in answerable if questions[r["id"]]["language"] == language])
    return "\n".join(lines)


def main(arguments: list[str]) -> int:
    if len(arguments) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    questions = {q["id"]: q for q in json.loads((Path(arguments[0]) / "questions.json").read_text())}
    records = [json.loads(line) for line in Path(arguments[1]).read_text().splitlines()]
    print(table(questions, records))
    print("\nQuestions without an answer in the documents are not in this table: only a judge can tell a refusal.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
