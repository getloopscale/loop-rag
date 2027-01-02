"""The search by words with 5,000 and with 50,000 documents, in two versions of LoopRag (#545).

  python -m looprag_benchmark.many_documents build <folder>
  python -m looprag_benchmark.many_documents report <folder> <ranks before> <ranks after>

The questions are the ones of `practice`. The documents that fill the collection come from the archive of
EnterpriseRAG-Bench, drawn at random: its questions are never downloaded here. It calls no model. Each folder of
ranks has one file for each size, with the documents of the first 200 passages of each question.
"""

import json
import random
import shutil
import statistics
import sys
import zipfile
from pathlib import Path

from . import practice
from .compare import interval
from .enterprise import DOCUMENTS, IDENTIFIER, chosen, download
from .stages import lines_of

SIZES = (5_000, 50_000)
DEPTHS = (10, 50, 200)


def collections(ours: list[str], others: list[str], needed: set[str]) -> dict[int, list[str]]:
    """The names in each collection. The small one has every document that a question needs, and is a part of ours."""
    small, large = SIZES
    return {small: chosen(ours, needed, small),
            large: sorted([*ours, *random.Random("many").sample(sorted(others), large - len(ours))])}


def build(folder: Path) -> dict[str, int]:
    practice.build("practice", folder)
    files = folder / "files"
    ours = sorted(path.name for path in files.iterdir())
    needed = {name for one in json.loads((folder / "questions.json").read_text()) for name in one["documents"]}
    archive = download(*DOCUMENTS, folder)
    with zipfile.ZipFile(archive) as documents:
        members = {Path(name).name: name for name in documents.namelist() if IDENTIFIER.search(Path(name).name)}
        names = collections(ours, list(members), {name for name in ours if Path(name).stem in needed})
        for name in set(names[SIZES[1]]) - set(ours):
            with documents.open(members[name]) as source, (files / name).open("wb") as file:
                shutil.copyfileobj(source, file)
    archive.unlink()
    for size, of in names.items():
        (folder / f"names-{size}.json").write_text(json.dumps(of))
    return {str(size): len(of) for size, of in names.items()}


def shares(questions: dict[str, dict], ranks: list[dict], depth: int) -> dict[str, bool]:
    return {one["id"]: set(questions[one["id"]]["documents"]) <= set(one["documents"][:depth]) for one in ranks}


def report(folder: Path, before: Path, after: Path) -> str:
    questions = {one["id"]: one for one in json.loads((folder / "questions.json").read_text())}
    lines = ["| Documents | First passages | Questions | Before | After | Points | 95% interval |",
             "| --- | --- | --- | --- | --- | --- | --- |"]
    times = ["", "| Documents | Version | Median, ms | 95th percentile, ms |", "| --- | --- | --- | --- |"]
    for size in SIZES:
        runs = [lines_of(of / f"{size}.jsonl") for of in (before, after)]
        for depth in DEPTHS:
            old, new = (shares(questions, ranks, depth) for ranks in runs)
            if old.keys() != questions.keys() or new.keys() != questions.keys():
                raise SystemExit(f"{size}: a search is missing")
            for group in ("all", "en", "pt"):
                asked = [key for key, one in questions.items() if group in ("all", one["language"])]
                points = [100.0 * (new[key] - old[key]) for key in asked]
                low, high = interval(points)
                lines.append(f"| {size:,} | {depth} | {group}, {len(asked)} "
                             f"| {statistics.fmean(map(old.get, asked)):.1%} "
                             f"| {statistics.fmean(map(new.get, asked)):.1%} | {statistics.fmean(points):+.1f} "
                             f"| {low:+.1f} to {high:+.1f} |")
        for version, ranks in zip(("before", "after"), runs, strict=True):
            took = sorted(one["milliseconds"] for one in ranks)
            slow = took[int(0.95 * (len(took) - 1))]
            times.append(f"| {size:,} | {version} | {statistics.median(took):.0f} | {slow:.0f} |")
    return "\n".join([*lines, *times])


def main(arguments: list[str]) -> int:
    if len(arguments) == 2 and arguments[0] == "build":
        print(json.dumps(build(Path(arguments[1]))))
    elif len(arguments) == 4 and arguments[0] == "report":
        print(report(*map(Path, arguments[1:])))
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
