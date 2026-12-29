"""Applies the rule of issue #492 to the final runs of one external set.

  python -m looprag_benchmark.verdict <result.json> <output of looprag> <output of another>...

The measure is the share of right answers over all questions: a refusal, a wrong answer and a failure all
count as not right. Each folder is the output of `run.sh` with JUDGE=yes, and its name is the name of the
system. The controls are shown, and are not competitors.
"""

import json
import random
import statistics
import sys
from collections import defaultdict
from pathlib import Path

DRAWS = 10_000
MARGIN = -0.05
CONTROLS = ("bm25", "no-documents")


def interval(differences: dict[str, float], clusters: dict[str, str]) -> tuple[float, float]:
    """The 95% interval of the mean, by drawing the main sources again, each one with all its questions."""
    grouped = defaultdict(list)
    for key, value in differences.items():
        grouped[clusters[key]].append(value)
    groups, drawn, means = [grouped[name] for name in sorted(grouped)], random.Random(0), []
    for _ in range(DRAWS):
        chosen = drawn.choices(groups, k=len(groups))
        means.append(sum(map(sum, chosen)) / sum(map(len, chosen)))
    means.sort()
    return means[int(DRAWS * 0.025)], means[int(DRAWS * 0.975) - 1]


def claim(low: float) -> str:
    return "better" if low > 0 else "among the best" if low > MARGIN else "not shown"


def right(folder: Path, questions: dict[str, dict], ours: bool) -> dict[str, float]:
    """1 for a right answer. One that could not be judged counts against LoopRag and for the others."""
    verdicts = [json.loads(line) for line in (folder / "verdicts.jsonl").read_text().splitlines()]
    if sorted(verdict["id"] for verdict in verdicts) != sorted(questions):
        raise SystemExit(f"{folder.name} does not have one answer to each question")
    return {verdict["id"]: float(not ours if "error" in verdict else verdict["outcome"] == "correct")
            for verdict in verdicts}


def compare(questions: dict[str, dict], scores: dict[str, dict[str, float]]) -> dict:
    ours, *others = scores
    clusters = {key: question["cluster"] for key, question in questions.items()}
    parts = {"all": list(questions)}
    for key, question in questions.items():
        parts.setdefault(f"{question['language']}, {question['kind']}", []).append(key)
    rows = []
    for other in others:
        for part, keys in parts.items():
            differences = {key: scores[ours][key] - scores[other][key] for key in keys}
            low, high = interval(differences, clusters)
            rows.append({"system": other, "part": part, "questions": len(keys),
                         "difference": statistics.fmean(differences.values()), "low": low, "high": high})
    shares = {name: statistics.fmean(of.values()) for name, of in scores.items()}
    competitors = [name for name in others if name not in CONTROLS]
    best = max(competitors, key=shares.get)
    # The rule names the best competitor, and only on all the questions.
    low = next(row["low"] for row in rows if (row["system"], row["part"]) == (best, "all"))
    return {"right": shares, "differences": rows, "best_competitor": best, "result": claim(low)}


def report(result: dict) -> str:
    lines = ["| System | Right |", "| --- | --- |"]
    lines += [f"| {name} | {share:.1%} |" for name, share in result["right"].items()]
    lines += ["", "| LoopRag minus | Questions of | How many | Points | 95% interval |",
              "| --- | --- | --- | --- | --- |"]
    lines += [f"| {row['system']} | {row['part']} | {row['questions']} | {row['difference'] * 100:+.1f} "
              f"| {row['low'] * 100:+.1f} to {row['high'] * 100:+.1f} |" for row in result["differences"]]
    return "\n".join([*lines, "", f"Best competitor: {result['best_competitor']}. Result: {result['result']}."])


def main(arguments: list[str]) -> int:
    if len(arguments) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    results, *folders = map(Path, arguments)
    sets = {(folder / "questions.json").read_bytes() for folder in folders}
    if len(sets) != 1:
        raise SystemExit("the systems were not asked the same questions")
    questions = {question["id"]: question for question in json.loads(sets.pop())}
    scores = {folder.name: right(folder, questions, position == 0) for position, folder in enumerate(folders)}
    result = compare(questions, scores)
    results.write_text(json.dumps(result, indent=1) + "\n")
    print(report(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
