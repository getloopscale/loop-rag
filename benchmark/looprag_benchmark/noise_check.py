"""Scores the noise of answers whose right score is known, to tell whether the metric can be used.

  JUDGE_URL=... python -m looprag_benchmark.noise_check <folder of the tuning half> <output.jsonl>

The reference as the answer has no wrong claim, so its noise is 0. Another sentence of the same document
is true and answers something else, so its noise is 1. The passage is the whole document.
"""

import asyncio
import json
import statistics
import sys
from pathlib import Path

from .judge import AT_ONCE, NOISE, noise_of, the_judge
from .world import HALVES, LANGUAGES, build_world

#: One document has the whole answer to these.
KINDS = ("fact", "table", "scan")


def known_answers(half: str) -> list[dict]:
    known = []
    for language in LANGUAGES:
        world = build_world(language, half)
        texts = {document.id: [block if isinstance(block, str) else "\n".join(" | ".join(row) for row in block)
                               for block in document.blocks] for document in world.documents}
        facts = [question for question in world.questions if question.kind == "fact"]
        # The sentences that answer some question, by document. None of them answers another question.
        sentences = {name: [q.answer for q in facts if q.documents == [name]] for name in texts}
        for question in (q for q in world.questions if q.kind in KINDS):
            name = question.documents[0]
            one = {"language": language, "question": {"text": question.text, "answer": question.answer},
                   "passage": "\n".join(texts[name])}
            known.append(one | {"id": question.id, "answer": question.answer, "right_score": 0})
            others = [sentence for sentence in sentences[name] if sentence != question.answer]
            if question.kind == "fact" and others:
                known.append(one | {"id": question.id, "answer": others[0], "right_score": 1})
    return known


async def score(known: list[dict]) -> list[dict]:
    llm, slots = the_judge(), asyncio.Semaphore(AT_ONCE)

    async def one(row: dict) -> dict:
        async with slots:
            return row | {name: await noise_of(llm, name, row["question"], row["answer"], [row["passage"]])
                          for name in NOISE}

    return await asyncio.gather(*map(one, known))


def report(scored: list[dict]) -> str:
    lines = [f"| The answer is | Right score | Answers | {' | '.join(NOISE)} |", "| --- | --- | --- | --- | --- |"]
    for right, name in ((0, "the reference"), (1, "another sentence of the document")):
        rows = [row for row in scored if row["right_score"] == right]
        cells = [f"{statistics.fmean(row[metric] for row in rows):.2f}" for metric in NOISE]
        lines.append(f"| {name} | {right} | {len(rows)} | {' | '.join(cells)} |")
    return "\n".join(lines)


def main(arguments: list[str]) -> int:
    if len(arguments) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    ids = {q["id"] for q in json.loads((Path(arguments[0]) / "questions.json").read_text())}
    known = known_answers(HALVES[0])
    if not {row["id"] for row in known} <= ids:
        raise SystemExit("the metric is checked on the tuning half only")
    scored = asyncio.run(score(known))
    Path(arguments[1]).write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in scored))
    print(report(scored))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
