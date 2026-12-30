"""How well an engine reads the pages of `ocr_pages`. No model judges anything here.

  python -m looprag_benchmark.ocr_score <numbers.csv> <pages.json> <engine>=<readings.jsonl> ...

A reading is a line `{"id", "text", "seconds", "megabytes"}`. The report has numbers and no text of a page,
because the logs of this repository are public and some pages have names of people. The file has the
numbers of each page, to compare what would happen if one engine read only the pages that another cannot.
"""

import csv
import json
import re
import statistics
import sys
import unicodedata
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

#: A number stays whole, so that one wrong digit loses it: 1.250,40
WORD = re.compile(r"\w+(?:[.,/:%-]+\w+)*")


def words(text: str) -> list[str]:
    return WORD.findall(unicodedata.normalize("NFKC", text).casefold())


def plain(word: str) -> str:
    return "".join(letter for letter in unicodedata.normalize("NFD", word) if not unicodedata.combining(letter))


def shared(wanted: list[str], found: list[str]) -> float:
    return sum((Counter(wanted) & Counter(found)).values()) / len(wanted)


def in_order(wanted: list[str], found: list[str]) -> float:
    """Of each two words that are once on the page and once in the reading: the share in the same order."""
    once = [word for word, times in Counter(wanted).items() if times == 1]
    places = {word: place for place, word in enumerate(found)}
    times = Counter(found)
    seen = [places[word] for word in once if times[word] == 1]
    pairs = [first < second for first, second in combinations(seen, 2)]
    return sum(pairs) / len(pairs) if pairs else 0.0


def compare(page: dict, text: str) -> dict:
    """`blocks` is the text of the page in its order, and `aside` what the reference does not ask for."""
    found, wanted = words(text), words(" ".join(page["blocks"]))
    known = Counter(wanted) + Counter(words(page["aside"]))
    invented = sum((Counter(found) - known).values())
    if not wanted:
        return {"invented": invented}
    result = {"words": shared(wanted, found)}
    if page.get("ordered", True):
        result["order"] = in_order(wanted, found)
    accented = [word for word in wanted if plain(word) != word]
    if accented:
        result["accents"] = shared(accented, found)
    return {**result, "invented": invented}


def percent(values: list[float], pick=statistics.median) -> str:
    return f"{100 * pick(values):.1f}" if values else "-"


def worst_tenth(values: list[float]) -> float:
    return statistics.fmean(sorted(values)[: max(1, len(values) // 10)])


def report(pages: list[dict], readings: dict[str, list[dict]]) -> str:
    lines = ["# OCR on real pages", "",
             "Shares in %. A page is one value: the median, the mean of the worst tenth, and the pages with less than "
             "half of their words.", "",
             "| Engine | Language | Kind | Pages | Words | Worst tenth | Under half | Order | Accents | "
             "Seconds of CPU | Largest memory, MB |", "|---|---|---|---|---|---|---|---|---|---|---|"]
    without_words = ["", "Pages with no words:", "", "| Engine | Pages | With invented text | Invented words |",
                     "|---|---|---|---|"]
    for engine, rows in readings.items():
        read = {row["id"]: row for row in rows}
        groups = defaultdict(list)
        for page in pages:
            row = read.get(page["id"], {"text": "", "seconds": 0, "megabytes": 0})
            groups[page["language"], page["kind"]].append((compare(page, row["text"]), row))
        for (language, kind), found in sorted(groups.items()):
            scores, rows = zip(*found, strict=True)
            shares = [score["words"] for score in scores if "words" in score]
            if not shares:
                invented = [score["invented"] for score in scores]
                without_words.append(f"| {engine} | {len(found)} | {sum(map(bool, invented))} | {sum(invented)} |")
                continue
            cells = [len(found), percent(shares), percent(shares, worst_tenth),
                     percent([share < 0.5 for share in shares], statistics.fmean),
                     percent([score["order"] for score in scores if "order" in score]),
                     percent([score["accents"] for score in scores if "accents" in score]),
                     f"{statistics.median(row['seconds'] for row in rows):.1f}",
                     round(max(row["megabytes"] for row in rows))]
            lines.append(" | ".join(["| " + engine, language, kind, *map(str, cells)]) + " |")
    return "\n".join(lines + without_words) + "\n"


def by_page(pages: list[dict], readings: dict[str, list[dict]]) -> list[dict]:
    known = {page["id"]: page for page in pages}
    return [{"engine": engine, "id": row["id"], "language": known[row["id"]]["language"],
             "kind": known[row["id"]]["kind"], **compare(known[row["id"]], row["text"]),
             "read": len(words(row["text"])), "lines": row.get("lines"), "confidence": row.get("confidence"),
             "seconds": row["seconds"], "megabytes": row["megabytes"]}
            for engine, rows in readings.items() for row in rows]


def main() -> None:
    pages = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    readings = {}
    for argument in sys.argv[3:]:
        engine, path = argument.split("=", 1)
        with open(path, encoding="utf-8") as file:
            readings[engine] = [json.loads(line) for line in file]
    with open(sys.argv[1], "w", encoding="utf-8", newline="") as file:
        columns = ["engine", "id", "language", "kind", "words", "order", "accents", "invented", "read", "lines",
                   "confidence", "seconds", "megabytes"]
        writer = csv.DictWriter(file, columns)
        writer.writeheader()
        writer.writerows(by_page(pages, readings))
    print(report(pages, readings))


if __name__ == "__main__":
    main()
