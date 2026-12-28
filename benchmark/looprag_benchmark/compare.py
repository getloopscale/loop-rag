"""Compares LoopRag with the other systems, with a 95% interval for each difference.

  python -m looprag_benchmark.compare <folder of the half> <output of looprag> <output of another system>...

Each folder is the output of `run.sh` with JUDGE=yes, and its name is the name of the system.
"""

import json
import random
import statistics
import sys
from pathlib import Path

DRAWS = 10_000
#: The name of each measure, and whether a higher value is better.
MEASURES = {
    "correct and supported": True,
    "correct": True,
    "right refusals": True,
    "faithfulness": True,
    "context recall": True,
    "context precision": True,
    "noise sensitivity": False,
}


def values(question: dict, verdict: dict) -> dict[str, float]:
    """What one answer adds to each measure. A measure that does not apply to it is not there."""
    if question["kind"] == "none":
        measured = {"right refusals": float(verdict["outcome"] == "refused")}
    else:
        correct = verdict["outcome"] == "correct"
        measured = {"correct": float(correct),
                    "correct and supported": float(correct and verdict.get("faithfulness") == 1)}
    for name in ("faithfulness", "context recall", "context precision", "noise sensitivity"):
        value = verdict.get(name.replace(" ", "_"))
        if value is not None:
            measured[name] = value
    return measured


def by_question(questions: dict[str, dict], verdicts: list[dict]) -> dict[str, dict[str, float]]:
    """Measure, then question: the mean of the rounds, since the rounds of a question are not independent."""
    rounds: dict[str, dict[str, list[float]]] = {name: {} for name in MEASURES}
    for verdict in verdicts:
        for name, value in values(questions[verdict["id"]], verdict).items():
            rounds[name].setdefault(verdict["id"], []).append(value)
    return {name: {key: statistics.mean(of) for key, of in asked.items()} for name, asked in rounds.items()}


def interval(differences: list[float]) -> tuple[float, float]:
    """The 95% interval of the mean, by drawing the questions again."""
    drawn = random.Random(0)
    means = sorted(statistics.fmean(drawn.choices(differences, k=len(differences))) for _ in range(DRAWS))
    return means[int(DRAWS * 0.025)], means[int(DRAWS * 0.975) - 1]


def result(low: float, high: float, higher_is_better: bool) -> str:
    if not higher_is_better:
        low, high = -high, -low
    return "better" if low > 0 else "worse" if high < 0 else "no difference shown"


def read(folder: Path, questions: dict[str, dict]) -> dict:
    lines = [json.loads(line) for line in (folder / "verdicts.jsonl").read_text().splitlines()]
    asked = sorted((verdict["id"], verdict["round"]) for verdict in lines)
    rounds = {number for _, number in asked}
    if asked != sorted((name, number) for name in questions for number in rounds):
        raise SystemExit(f"{folder.name}: some questions are missing, repeated or of another half")
    if any("error" in verdict for verdict in lines):
        raise SystemExit(f"{folder.name}: some answers were not judged, so the comparison would hide them")
    answers = [json.loads(line) for line in (folder / "answers.jsonl").read_text().splitlines()]
    spent = json.loads((folder / "spent.json").read_text())
    return {"name": folder.name, "rounds": len(rounds), "measures": by_question(questions, lines),
            "seconds": statistics.median(answer["seconds"] for answer in answers),
            # The indexing is in it, because the proxy counts one total for each system.
            "dollars": spent[folder.name]["dollars"] / len(answers) if folder.name in spent else None}


def compare(ours: dict, theirs: dict) -> list[dict]:
    rows = []
    for name, higher_is_better in MEASURES.items():
        mine, other = ours["measures"][name], theirs["measures"][name]
        both = sorted(mine.keys() & other.keys())
        if not both:
            continue
        differences = [mine[key] - other[key] for key in both]
        low, high = interval(differences)
        rows.append({"system": theirs["name"], "measure": name, "questions": len(both),
                     "difference": statistics.fmean(differences), "low": low, "high": high,
                     "looprag": result(low, high, higher_is_better)})
    return rows


def report(systems: list[dict], rows: list[dict]) -> str:
    lines = [f"| System | Rounds | {' | '.join(MEASURES)} | Median seconds | Dollars per question |",
             "| --- " * (len(MEASURES) + 4) + "|"]
    for system in systems:
        cells = [f"{statistics.fmean(of.values()):.1%}" if (of := system["measures"][name]) else "not measured"
                 for name in MEASURES]
        dollars = "not measured" if system["dollars"] is None else f"{system['dollars']:.5f}"
        lines.append(f"| {system['name']} | {system['rounds']} | {' | '.join(cells)} "
                     f"| {system['seconds']:.2f} | {dollars} |")
    lines += ["", "LoopRag minus the other system, in points, on the questions where both have the measure. "
              "Lower is better for noise sensitivity only.", "",
              "| Other system | Measure | Questions | Difference | 95% interval | LoopRag is |",
              "| --- | --- | --- | --- | --- | --- |"]
    lines += [f"| {row['system']} | {row['measure']} | {row['questions']} | {row['difference'] * 100:+.1f} "
              f"| {row['low'] * 100:+.1f} to {row['high'] * 100:+.1f} | {row['looprag']} |" for row in rows]
    return "\n".join(lines)


def main(arguments: list[str]) -> int:
    if len(arguments) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    folder, *outputs = map(Path, arguments)
    questions = {q["id"]: q for q in json.loads((folder / "questions.json").read_text())}
    ours, *others = [read(output, questions) for output in outputs]
    print(report([ours, *others], [row for other in others for row in compare(ours, other)]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
