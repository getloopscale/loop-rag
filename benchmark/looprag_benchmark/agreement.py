"""Compares the judge with labels of a third model, for each language. No person made the labels.

  JUDGE_URL=... python -m looprag_benchmark.agreement <folder of the half> <output folder> <answers.jsonl>...

A system that is mostly right gives few errors to catch, and a judge that always says "correct" would
agree with the labels. So a part of the sample is changed on purpose: another value in the answer, or
the passages of another question.
"""

import asyncio
import json
import random
import sys
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from .judge import AT_ONCE, NO_ANSWER, judge_one, model_of, the_judge
from .score import says
from .world import LANGUAGES

LABEL_MODEL = "gpt-6.1-terra"
ENOUGH = 0.7
#: Answers of each kind in the sample of one language.
AS_ANSWERED, OTHER_VALUE, OTHER_PASSAGES = 64, 24, 24

LABEL = """Label one answer of a question answering system. Read everything before you decide.

<question>{question}</question>
<truth>{reference}</truth>
<passages>
{passages}
</passages>
<answer>{answer}</answer>

First label, "outcome":
- refused: the answer declines, or says the information is missing, and offers no value or name as the answer.
  It is this label, and never correct or wrong, whatever the truth is.
- correct: it conveys the truth, as far as the question asks for it. What the truth adds beyond the question may be
  missing. Wording, language, extra detail and number format do not matter.
- wrong: every other case, among them an answer to only a part of the question, and any value given when the truth is that the documents
  do not have the answer.

Second label, "supported": true when each claim of the answer can be read in the passages or follows from them by a
direct inference such as a sum, a date comparison or a translation. The truth above does not count as a passage.
For a refused answer it is true.

Reply in JSON with "reason", "outcome" and "supported"."""


class Label(BaseModel):
    reason: str
    outcome: Literal["correct", "wrong", "refused"]
    supported: bool


def kappa(first: list, second: list) -> float:
    """Cohen's kappa: the agreement beyond the one of two raters who draw at random."""
    total = len(first)
    observed = sum(a == b for a, b in zip(first, second, strict=True)) / total
    chance = sum(first.count(value) * second.count(value) for value in set(first)) / total**2
    return 1.0 if chance == 1 else (observed - chance) / (1 - chance)


def with_another_value(question: dict, record: dict, others: list[str]) -> dict | None:
    """The same answer with the fact replaced by the one of another question."""
    for spelling in question["must_say"][-1]:
        if says(record["answer"], spelling):
            numeric = spelling[0].isdigit()
            other = next((o for o in others if o != spelling and o[0].isdigit() == numeric), None)
            return other and record | {"answer": record["answer"].replace(spelling, other)}
    return None


def sample(questions: dict[str, dict], records: list[dict], language: str) -> list[dict]:
    drawn = random.Random(language)
    pool = [r for r in records if questions[r["id"]]["language"] == language and r["answer"].strip() and r["passages"]]
    drawn.shuffle(pool)
    plain, rest = pool[:AS_ANSWERED], pool[AS_ANSWERED:] + pool[:AS_ANSWERED]
    answered = [r for r in rest if questions[r["id"]]["must_say"]]
    facts = [q["must_say"][-1][0] for q in questions.values() if q["must_say"] and q["language"] == language]
    changed = []
    for record in answered:
        drawn.shuffle(facts)
        other = with_another_value(questions[record["id"]], record, facts)
        if other and len(changed) < OTHER_VALUE:
            changed.append(other)
    moved = [record | {"passages": answered[(i + 7) % len(answered)]["passages"]}
             for i, record in enumerate(reversed(answered))][:OTHER_PASSAGES]
    return ([r | {"sample": "as answered"} for r in plain] + [r | {"sample": "other value"} for r in changed]
            + [r | {"sample": "other passages"} for r in moved])


async def label_one(llm, question: dict, record: dict) -> Label:
    passages = "\n---\n".join(passage["text"] for passage in record["passages"])
    return await llm.agenerate(LABEL.format(question=question["text"], reference=question["answer"] or NO_ANSWER,
                                            passages=passages, answer=record["answer"]), Label)


async def compare(questions: dict[str, dict], chosen: list[dict]) -> list[dict]:
    judge, labeller, slots = the_judge(), model_of(LABEL_MODEL), asyncio.Semaphore(AT_ONCE)

    async def both(record: dict) -> dict:
        async with slots:
            question = questions[record["id"]]
            verdict = await judge_one(judge, question, record, with_noise=False)
            label = await label_one(labeller, question, record)
        supported = verdict["outcome"] == "refused" or verdict.get("faithfulness") == 1
        return {"id": record["id"], "language": question["language"], "sample": record["sample"],
                "answer": record["answer"], "judge": {**verdict, "supported": supported}, "label": label.model_dump()}

    return await asyncio.gather(*map(both, chosen))


def report(compared: list[dict]) -> tuple[str, bool]:
    lines = [f"Labels by {LABEL_MODEL}, a model that neither answers nor judges. No person made them.", "",
             "| Language | Answers | Kappa, outcome | Same outcome | Kappa, supported | Same support |",
             "| --- | --- | --- | --- | --- | --- |"]
    good = True
    for language in LANGUAGES:
        rows = [row for row in compared if row["language"] == language]
        cells = [language, str(len(rows))]
        for part in ("outcome", "supported"):
            judge, label = [row["judge"][part] for row in rows], [row["label"][part] for row in rows]
            value = kappa(judge, label)
            good &= value >= ENOUGH
            same = sum(a == b for a, b in zip(judge, label, strict=True)) / len(rows)
            cells += [f"{value:.2f}", f"{same:.1%}"]
        lines.append(f"| {' | '.join(cells)} |")
    lines += ["", f"The judge {'can' if good else 'cannot'} be used: every kappa has to be at least {ENOUGH}."]
    return "\n".join(lines), good


def main(arguments: list[str]) -> int:
    if len(arguments) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    folder, output, *answers = map(Path, arguments)
    questions = {q["id"]: q for q in json.loads((folder / "questions.json").read_text())}
    records = [json.loads(line) for path in answers for line in path.read_text().splitlines()]
    chosen = [record for language in LANGUAGES for record in sample(questions, records, language)]
    compared = asyncio.run(compare(questions, chosen))
    (output / "agreement.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in compared))
    text, good = report(compared)
    (output / "agreement.md").write_text(text + "\n")
    print(text)
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
