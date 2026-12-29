"""Compares the outcome of the judge with answers that were read one by one with its verdict hidden.

  JUDGE_URL=... python -m looprag_benchmark.outcome_check <labelled.json> <output.jsonl>

Claude read the answers, so the labels come from a model of another company and not from a person. The
sample has two wrong answers of every three on purpose: the agreement is not the one of a whole run.
"""

import asyncio
import json
import sys
from collections import Counter
from pathlib import Path

from .agreement import ENOUGH, kappa
from .judge import AT_ONCE, outcome_of, the_judge


async def judge_labelled(llm, labelled: list[dict]) -> list[dict]:
    slots = asyncio.Semaphore(AT_ONCE)

    async def one(row: dict) -> dict:
        async with slots:
            judged = await outcome_of(llm, {"text": row["question"], "answer": row["reference"]}, row["answer"])
            return row | {"judge": judged.outcome, "given": judged.given, "reason": judged.reason}

    return await asyncio.gather(*map(one, labelled))


def agreement(rows: list[dict]) -> dict[str, float]:
    labels, judged = [row["label"] for row in rows], [row["judge"] for row in rows]
    return {"right, wrong or refused": kappa(labels, judged),
            "right or not": kappa([label == "correct" for label in labels], [each == "correct" for each in judged])}


def report(rows: list[dict]) -> str:
    lines = ["| Compared | Kappa |", "| --- | --- |"]
    lines += [f"| {name} | {value:.2f} |" for name, value in agreement(rows).items()]
    lines += ["", "| Label | Judge | Answers |", "| --- | --- | --- |"]
    pairs = Counter((row["label"], row["judge"]) for row in rows)
    return "\n".join(lines + [f"| {label} | {judge} | {count} |" for (label, judge), count in sorted(pairs.items())])


def main(arguments: list[str]) -> int:
    if len(arguments) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    rows = asyncio.run(judge_labelled(the_judge(), json.loads(Path(arguments[0]).read_text())))
    Path(arguments[1]).write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows))
    print(report(rows))
    return 0 if min(agreement(rows).values()) >= ENOUGH else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
