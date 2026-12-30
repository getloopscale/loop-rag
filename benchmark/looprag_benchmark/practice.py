"""Questions to improve LoopRag with, from four sets that somebody else wrote. Issue #496 fixed the draw.

  python -m looprag_benchmark.practice build <part> <folder>

The parts are practice, practice-pilot, practice-check, practice-search, practice-new and practice-sealed.

MultiHop-RAG (https://huggingface.co/datasets/yixuantt/MultiHopRAG, ODC-BY) asks about several news articles.
T2-RAGBench (https://huggingface.co/datasets/G4KMU/t2-ragbench, CC BY 4.0) asks about tables in PDF pages.
BR-TaxQA-R (https://huggingface.co/datasets/unicamp-dl/BR-TaxQA-R, CC BY 4.0) asks in Portuguese about tax law.
WixQA (https://huggingface.co/datasets/Wix/WixQA, MIT) has the articles of a help center.
The files are downloaded, and never stored in this repository. No set here can prove that LoopRag is good:
the changes are chosen with them. practice-check has questions that the other two do not ask, to see whether
what a change gained there is still there. practice-search has the questions of practice, for a run that only
searches: no answer is written. practice-new and practice-sealed ask what none of the others does (#521):
the first confirms a change that practice chose, and the second stays closed until the last decision.

Some reference answers of these sets are wrong. practice_review.json has the ones that a review changed or took
out, each with its reason. A model did the review, without seeing an answer of any system.
"""

import hashlib
import json
import random
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import external
from .external import SEED, WIXQA, download, wixqa_questions

#: Questions of each set in the measurement, and in the pilot that measures its cost.
DRAWN, SPARE = 100, 5
PARTS = ("practice", "practice-pilot", "practice-check", "practice-search", "practice-new", "practice-sealed")
REVIEW = Path(__file__).with_name("practice_review.json")
#: A cited law with fewer characters than this is a page that says that the text is somewhere else.
WHOLE_TEXT = 1000
NEWS = "https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/71ac0d0bd1f951d2d6b70311f7d2ae404e1ffa82"
TABLES = "https://huggingface.co/datasets/G4KMU/t2-ragbench/resolve/adf7fe1541ac37351ce1142544d8e3b43010ed92"
TAX = "https://huggingface.co/datasets/unicamp-dl/BR-TaxQA-R/resolve/9f0f4263928c6152a40f888da3e63375a24bb0f3"

Built = tuple[dict[str, str], list[dict]]


def question(group: str, identifier: str, kind: str, text: str, answer: str, documents: list[str]) -> dict:
    language = "pt" if group == "tax" else "en"
    return external.question(f"{group}-{identifier}", language, kind, text, answer, documents) | {"group": group}


def drawn(every: list[dict], part: str) -> list[dict]:
    """Questions of one part. The help center has fewer than DRAWN left for the check, which takes them all."""
    chance = random.Random(SEED)
    mixed = chance.sample(every, DRAWN + SPARE)
    if part == "practice-check":
        asked = {one["text"] for one in mixed}
        rest = [one for one in every if one["text"] not in asked]
        return chance.sample(rest, min(DRAWN, len(rest)))
    if part in ("practice-new", "practice-sealed"):
        asked = {one["text"] for of in ("practice", "practice-pilot", "practice-check") for one in drawn(every, of)}
        rest = chance.sample(list({one["text"]: one for one in every if one["text"] not in asked}.values()), 2 * DRAWN)
        return rest[:DRAWN] if part == "practice-new" else rest[DRAWN:]
    return mixed[DRAWN:] if part == "practice-pilot" else mixed[:DRAWN]


def reviewed(questions: list[dict], review: dict[str, dict]) -> list[dict]:
    return [one | {"answer": review.get(one["id"], one)["answer"]}
            for one in questions if not review.get(one["id"], {}).get("removed")]


def news(corpus: list[dict], rows: list[dict]) -> Built:
    files, name_of = {}, {}
    for number, article in enumerate(corpus):
        name_of[article["url"]] = name = f"news-{number:04}"
        files[f"{name}.md"] = (f"# {article['title']}\n\n{article['source']}, {article['published_at']}\n\n"
                               f"{article['body']}\n")
    # The set has 301 questions without an answer. Our own questions measure the refusals.
    asked = [question("news", f"{number:04}", row["question_type"], row["query"], row["answer"],
                      list(dict.fromkeys(name_of[source["url"]] for source in row["evidence_list"])))
             for number, row in enumerate(rows) if row["evidence_list"]]
    return files, asked


def tables(rows: list[dict]) -> Built:
    """The files are the addresses of the pages, relative to the set."""
    files, asked = {}, []
    for row in rows:
        name = "finance-" + row["file_name"].removeprefix("pdf/").replace("/", "-")
        files[name] = f"data/FinQA/{row['split']}/{row['file_name']}"
        asked.append(question("finance", row["id"], "table", row["question"], str(row["original_answer"]),
                              [Path(name).stem]))
    return files, asked


def tax(laws: list[dict], rows: list[dict]) -> Built:
    files, name_of = {}, {}
    for number, law in enumerate(laws):
        name = f"tax-{number:04}"
        files[f"{name}.md"] = f"# {law['filename'].removesuffix('.txt')}\n\n{law['filedata']}\n"
        if len(law["filedata"]) >= WHOLE_TEXT:
            name_of[law["filename"]] = name
    asked = []
    for number, row in enumerate(rows):
        cited = list(dict.fromkeys(source.get("file") for source in row["formatted_references"] or []))
        if cited and all(name in name_of for name in cited):
            asked.append(question("tax", f"{number:04}", "law", row["question_text"], " ".join(row["answer"]),
                                  [name_of[name] for name in cited]))
    return files, asked


def help_center(rows: list[dict], kind: str = "simulated") -> list[dict]:
    """The ones simulated from chats are too few for the last two parts. Those have the ones written from articles."""
    if kind == "synthetic":
        return [question("help", f"article-{number:04}", kind, row["question"], row["answer"],
                         [f"help-{article}" for article in row["article_ids"]]) for number, row in enumerate(rows)]
    seen = {one["text"] for one in wixqa_questions(rows, "simulated", pilot=True)}
    return [question("help", f"{number:03}", "simulated", row["question"], row["answer"],
                     [f"help-{article}" for article in row["article_ids"]])
            for number, row in enumerate(rows) if row["question"] not in seen]


def build(part: str, folder: Path) -> dict:
    files = folder / "files"
    files.mkdir(parents=True, exist_ok=True)

    def taken(base: str, name: str) -> str:
        path = download(base, name, folder)
        content = path.read_text()
        path.unlink()
        return content

    def rows_of(base: str, name: str) -> list[dict]:
        return [json.loads(line) for line in taken(base, name).splitlines()]

    written, asked = news(json.loads(taken(NEWS, "corpus.json")), json.loads(taken(NEWS, "MultiHopRAG.json")))
    laws, about_tax = tax(json.loads(taken(TAX, "referred_legal_documents_QA_2024_v1.1.json")),
                          json.loads(taken(TAX, "questions_QA_2024_v1.1.json")))
    for name, content in (written | laws).items():
        (files / name).write_text(content)
    pages, about_tables = tables(
        [row for split in ("dev", "test") for row in rows_of(TABLES, f"data/FinQA/{split}/metadata.jsonl")])
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda page: download(TABLES, page[1], folder).rename(files / page[0]), pages.items()))
    for article in rows_of(WIXQA, "wix_kb_corpus/wix_kb_corpus.jsonl"):
        (files / f"help-{article['id']}.md").write_text(f"# {article['title']}\n\n{article['contents']}\n")
    kind = "synthetic" if part in ("practice-new", "practice-sealed") else "simulated"
    about_help = help_center(rows_of(WIXQA, f"wixqa_{kind}/test.jsonl"), kind)

    questions = reviewed([one for every in (asked, about_tables, about_tax, about_help) for one in drawn(every, part)],
                         json.loads(REVIEW.read_text()))
    content = json.dumps(questions, ensure_ascii=False, indent=1) + "\n"
    (folder / "questions.json").write_text(content)
    names = {path.stem for path in files.iterdir()}
    if missing := {name for one in questions for name in one["documents"]} - names:
        raise SystemExit(f"{len(missing)} expected documents are not in the set")
    return {"documents": len(names), "questions": len(questions),
            "sha256_of_the_questions": hashlib.sha256(content.encode()).hexdigest()}


def main(arguments: list[str]) -> int:
    if len(arguments) == 3 and arguments[0] == "build" and arguments[1] in PARTS:
        print(json.dumps(build(arguments[1], Path(arguments[2]))))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
