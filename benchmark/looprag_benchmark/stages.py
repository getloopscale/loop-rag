"""Says at which stage LoopRag loses the documents that a question needs (#496).

  python -m looprag_benchmark.stages <folder of the questions> <output folder>
  python -m looprag_benchmark.stages <folder of the questions> <output before> <output after>

ranks.jsonl has the documents of the first 50 passages of each search. choices.jsonl has what the model saw and
chose, which the proxy reads from its calls: the product does not have to tell. A choice names documents, and
never has their text. The second form compares two runs on the same questions, in the stages that both have.
"""

import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

from .compare import interval

#: How the prompt that chooses the passages starts (packages/core/src/domain/pipeline/_internal/evidence.ts).
CHOOSER = "You choose the evidence for a question."
#: A passage in that prompt: its marker, then its document, headings and origin (citations.ts beside it).
PASSAGE = re.compile(
    r"^\[([a-z0-9_]{7,8})\] \((.+?)(?: > .*|; (?:from|by|last changed on|written on) .*)?\)$", re.MULTILINE)
SEARCHES = ("vector", "keyword", "hybrid")
DEPTHS = (5, 20, 50)


def row_of(question: dict) -> str:
    """Where a question counts in the table: with the documents it searches, unless its set says otherwise."""
    return question.get("row", question["group"])


def stem(name: str) -> str:
    return re.sub(r"\.(md|pdf|txt|html|docx)$", "", name)


def choice_in(messages: list[dict], reply: str) -> dict | None:
    """What the model saw and chose, when the call is the choice of passages."""
    if len(messages) != 2 or not str(messages[0].get("content")).startswith(CHOOSER):
        return None
    passages, _, question = messages[1]["content"].rpartition("Question: ")
    document_of = {marker: stem(name) for marker, name in PASSAGE.findall(passages)}
    used = " ".join(re.findall(r"^\s*USE:(.*)$", reply, re.MULTILINE)).lower()
    chosen = [document_of[marker] for marker in re.findall(r"[a-z0-9_]{7,8}", used) if marker in document_of]
    return {"question": question, "first": "already made: " not in passages.rpartition("\n\n")[2],
            "seen": list(dict.fromkeys(document_of.values())), "chosen": list(dict.fromkeys(chosen)),
            "searches": len(re.findall(r"^\s*(?:SEARCH|ALL):", reply, re.MULTILINE))}


def lines_of(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def per_answer(choices: list[dict]) -> dict[str, list[dict]]:
    """The calls of one answer as one record. Each answer starts with a call that names no earlier search."""
    found = defaultdict(list)
    for choice in choices:
        if choice["first"] or not found[choice["question"]]:
            found[choice["question"]].append({"seen": set(), "chosen": set()})
        for stage in ("seen", "chosen"):
            found[choice["question"]][-1][stage].update(choice[stage])
    return found


def questions_in(folder: Path) -> dict[str, dict]:
    return {one["id"]: one for one in json.loads((folder / "questions.json").read_text())}


def stages_of(questions: dict[str, dict], output: Path) -> dict[str, list[tuple[str, bool]]]:
    """For each stage, the question of each answer and whether every expected document was still there."""
    # An earlier run may have answered questions that a review took out since.
    ranks, answers, verdicts = ([one for one in lines_of(output / f"{name}.jsonl") if one["id"] in questions]
                                for name in ("ranks", "answers", "verdicts"))
    kept: dict[str, list[tuple[str, bool]]] = {}
    for search in SEARCHES:
        for depth in DEPTHS:
            kept[f"{search}, first {depth}"] = [
                (one["id"], set(questions[one["id"]]["documents"]) <= set(one[search][:depth])) for one in ranks]
    calls = per_answer(lines_of(output / "choices.jsonl"))
    for stage in ("seen", "chosen"):
        kept[f"{stage} by the model"] = [(key, set(one["documents"]) <= call[stage])
                                         for key, one in questions.items() for call in calls.get(one["text"], [])]
    kept["given to the answer"] = [
        (one["id"], set(questions[one["id"]]["documents"]) <= {stem(p["document"]) for p in one["passages"]})
        for one in answers]
    kept["right answers"] = [(one["id"], one["outcome"] == "correct") for one in verdicts if one.get("outcome")]
    return kept


def report(folder: Path, output: Path) -> str:
    questions = questions_in(folder)
    kept = stages_of(questions, output)
    answers, verdicts = lines_of(output / "answers.jsonl"), lines_of(output / "verdicts.jsonl")
    choices = per_answer(lines_of(output / "choices.jsonl"))
    groups = list(dict.fromkeys(map(row_of, questions.values())))
    lines = [f"| Every expected document | all | {' | '.join(groups)} |", "| --- |" + " --- |" * (len(groups) + 1)]
    for name, found in kept.items():
        shares = []
        for group in (None, *groups):
            marks = [mark for key, mark in found if group in (None, row_of(questions[key]))]
            shares.append(f"{100 * statistics.mean(marks):.1f}%" if marks else "")
        lines.append(f"| {name} | {' | '.join(shares)} |")
    if not answers:
        return "\n".join(lines)
    seconds = sorted(one["seconds"] for one in answers)
    outcomes = Counter(one.get("outcome", "not judged") for one in verdicts)
    lines += ["", f"Answers: {len(answers)}, failed: {sum('error' in one for one in answers)}, "
              f"with a choice of passages on record: {sum(map(len, choices.values()))}. Verdicts: {dict(outcomes)}. "
              f"Seconds: median {statistics.median(seconds):.1f}, "
              f"95th percentile {seconds[int(0.95 * (len(seconds) - 1))]:.1f}."]
    return "\n".join(lines)


def difference(folder: Path, before: Path, after: Path) -> str:
    questions = questions_in(folder)
    earlier, later = stages_of(questions, before), stages_of(questions, after)
    lines = ["| Every expected document | Questions | Before | After | Points | 95% interval |",
             "| --- | --- | --- | --- | --- | --- |"]

    def shares(found: list[tuple[str, bool]]) -> dict[str, float]:
        """The rounds of a question are not independent, so they count as one."""
        marks = defaultdict(list)
        for key, mark in found:
            marks[key].append(mark)
        return {key: statistics.fmean(of) for key, of in marks.items()}

    for name in earlier:
        old, new = shares(earlier[name]), shares(later[name])
        if not old or not new:
            continue  # One of the runs only searched.
        if old.keys() != new.keys():
            raise SystemExit(f"{name}: {len(old)} questions before and {len(new)} after, or not the same ones")
        for group in ("all", *dict.fromkeys(map(row_of, questions.values()))):
            asked = [key for key in sorted(old) if group in ("all", row_of(questions[key]))]
            if asked:
                points = [100 * (new[key] - old[key]) for key in asked]
                low, high = interval(points)
                lines.append(f"| {name} | {group} | {statistics.fmean(old[key] for key in asked):.1%} "
                             f"| {statistics.fmean(new[key] for key in asked):.1%} | {statistics.fmean(points):+.1f} "
                             f"| {low:+.1f} to {high:+.1f} |")
    return "\n".join(lines)


def main(arguments: list[str]) -> int:
    if len(arguments) == 3:
        print(difference(*map(Path, arguments)))
        return 0
    if len(arguments) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    print(report(Path(arguments[0]), Path(arguments[1])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
