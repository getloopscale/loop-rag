"""Two sets that somebody else wrote, with the questions that issue #492 fixed before any run.

  python -m looprag_benchmark.external build wixqa|wixqa-pilot|vidore|vidore-pilot <folder>
  python -m looprag_benchmark.external report <folder> <output folder>

WixQA (https://huggingface.co/datasets/Wix/WixQA, MIT) has the articles of a help center and 200 questions
written by experts. ViDoRe V3 (https://huggingface.co/datasets/vidore/vidore_v3_hr, CC BY 4.0) has reports
in English as PDF files, and the same questions in six languages. A pilot has 10 questions that are not in
the final set, to measure the cost. The files are downloaded, and never stored in this repository.
"""

import hashlib
import json
import random
import statistics
import sys
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

SEED = 20261229
PILOT = 10
IN_EACH = 100
WIXQA = "https://huggingface.co/datasets/Wix/WixQA/resolve/d662dc42479c14e202eccd832f8c4b66a035c4cc"
VIDORE = "https://huggingface.co/datasets/vidore/vidore_v3_hr/resolve/0cdf0979f2c5a0fd3e335e6373b9da48a9fe3bc3"
DIGESTS = {
    "wixqa_expertwritten/test.jsonl": "a1bb6888a8394f980bc88f0d09b873fcd283ff4c9782600bc203f8103c2f1bad",
    "wixqa_simulated/test.jsonl": "9a2b9f42c081467b3de5bd92511e770bca3cc7977f169526fd78dd3c985ac4a8",
    "queries/test-00000-of-00001.parquet": "bbf0bfa70498e036e93b4b4567e37ce23ad3a658f2b7dd3567bbd70285c03606",
    "qrels/test-00000-of-00001.parquet": "cebab8cba5e9c283de546a88ed1a99df2e4aa7fdfd6ea14e6332f94fda80040a",
}
#: The documents of both sets are in English, whatever the language of the question.
GROUP = "en"


def download(base: str, name: str, folder: Path) -> Path:
    target = folder / name.replace("/", "-")
    with urllib.request.urlopen(f"{base}/{name}", timeout=600) as source, target.open("wb") as file:
        while block := source.read(1 << 20):
            file.write(block)
    if name in DIGESTS:
        with target.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != DIGESTS[name]:
                raise SystemExit(f"{name} is not the file that issue #492 names")
    return target


def question(identifier: str, language: str, kind: str, text: str, answer: str, documents: list[str]) -> dict:
    """`documents` has the main source first. Questions of one main source are drawn together (`cluster`)."""
    return {"id": identifier, "language": language, "group": GROUP, "kind": kind, "text": text, "answer": answer,
            "must_say": [], "documents": documents, "cluster": documents[0]}


def wixqa_questions(rows: list[dict], kind: str, pilot: bool) -> list[dict]:
    every = [question(f"wixqa-{kind}-{number:03}", "en", kind, row["question"], row["answer"],
                      [f"{GROUP}-{article}" for article in row["article_ids"]]) for number, row in enumerate(rows)]
    return random.Random(SEED).sample(every, PILOT) if pilot else every


def vidore_questions(queries: list[dict], relevant: dict[int, list[str]], pages: dict[int, frozenset],
                     pilot: bool) -> list[dict]:
    """The same question has the same pages in each language, so it is drawn once and asked in one language."""
    same = defaultdict(list)
    for query in queries:
        if query["language"] in ("portuguese", "spanish"):
            kind = pages[query["query_id"]], query["source_type"], query["query_format"], tuple(query["query_types"])
            same[kind].append(query)
    # Two questions with the same pages and form cannot be told apart, so neither is used.
    pairs = [{query["language"]: query for query in found} for found in same.values() if len(found) == 2]
    pairs = sorted((pair for pair in pairs if len(pair) == 2), key=lambda pair: pair["portuguese"]["query_id"])
    drawn = random.Random(SEED).sample(pairs, 2 * IN_EACH + PILOT)
    chosen, half = (drawn[2 * IN_EACH:], PILOT // 2) if pilot else (drawn[:2 * IN_EACH], IN_EACH)
    asked = []
    for position, pair in enumerate(chosen):
        language, code = ("portuguese", "pt") if position < half else ("spanish", "es")
        query = pair[language]
        kind = "human" if query["query_generator"] == "human" else "synthetic"
        asked.append(question(f"vidore-{code}-{query['query_id']:04}", code, kind, query["query"], query["answer"],
                              relevant[query["query_id"]]))
    return asked


def build_wixqa(folder: Path, files: Path, pilot: bool) -> list[dict]:
    corpus = download(WIXQA, "wix_kb_corpus/wix_kb_corpus.jsonl", folder)
    with corpus.open() as lines:
        for line in lines:
            article = json.loads(line)
            (files / f"{GROUP}-{article['id']}.md").write_text(f"# {article['title']}\n\n{article['contents']}\n")
    corpus.unlink()
    kind = "simulated" if pilot else "expert"
    name = "wixqa_simulated/test.jsonl" if pilot else "wixqa_expertwritten/test.jsonl"
    rows = [json.loads(line) for line in download(WIXQA, name, folder).read_text().splitlines()]
    return wixqa_questions(rows, kind, pilot)


def build_vidore(folder: Path, files: Path, pilot: bool) -> list[dict]:
    import pyarrow.parquet as parquet

    def table(name: str, columns: list[str]) -> list[dict]:
        path = download(VIDORE, f"{name}/test-00000-of-00001.parquet", folder)
        rows = parquet.read_table(path, columns=columns).to_pylist()
        path.unlink()
        return rows

    names = {row["doc_id"]: row["file_name"] for row in table("documents_metadata", ["doc_id", "file_name"])}
    for name in names.values():
        download(VIDORE, f"pdfs/{name}", folder).rename(files / f"{GROUP}-{name}")
    corpus = table("corpus", ["corpus_id", "doc_id"])
    document_of = {row["corpus_id"]: Path(names[row["doc_id"]]).stem for row in corpus}
    pages = defaultdict(set)
    for row in table("qrels", ["query_id", "corpus_id"]):
        pages[row["query_id"]].add(row["corpus_id"])
    relevant = {}
    for identifier, found in pages.items():
        # The document with the most relevant pages is the main source.
        counted = Counter(f"{GROUP}-{document_of[page]}" for page in found)
        relevant[identifier] = sorted(counted, key=lambda name: (-counted[name], name))
    queries = table("queries", ["query_id", "query", "language", "query_types", "query_format", "query_generator",
                                "source_type", "answer"])
    return vidore_questions(queries, relevant, {key: frozenset(found) for key, found in pages.items()}, pilot)


def build(name: str, folder: Path) -> dict:
    files = folder / "files"
    files.mkdir(parents=True, exist_ok=True)
    pilot = name.endswith("-pilot")
    questions = (build_wixqa if name.startswith("wixqa") else build_vidore)(folder, files, pilot)
    content = json.dumps(questions, ensure_ascii=False, indent=1) + "\n"
    (folder / "questions.json").write_text(content)
    return {"documents": len(list(files.iterdir())), "questions": len(questions),
            "main_sources": len({one["cluster"] for one in questions}),
            "sha256_of_the_questions": hashlib.sha256(content.encode()).hexdigest()}


def report(folder: Path, output: Path) -> str:
    kinds = {one["id"]: f"{one['language']}, {one['kind']}" for one in
             json.loads((folder / "questions.json").read_text())}
    verdicts = [json.loads(line) for line in (output / "verdicts.jsonl").read_text().splitlines()]
    answers = [json.loads(line) for line in (output / "answers.jsonl").read_text().splitlines()]
    lines = ["| Questions | Answers | Right | Wrong | Refused | Not judged |", "| --- | --- | --- | --- | --- | --- |"]
    for name in ("all", *sorted(set(kinds.values()))):
        found = [one.get("outcome") for one in verdicts if name in ("all", kinds[one["id"]])]
        if found:
            cells = [str(found.count(outcome)) for outcome in ("correct", "wrong", "refused", None)]
            lines.append(f"| {name} | {len(found)} | {' | '.join(cells)} |")
    failed = sum("error" in one for one in answers)
    return "\n".join([*lines, "", f"Failed: {failed}. Median seconds: "
                      f"{statistics.median(one['seconds'] for one in answers):.2f}. Median characters of an answer: "
                      f"{statistics.median(len(one['answer']) for one in answers):.0f}."])


SETS = ("wixqa", "wixqa-pilot", "vidore", "vidore-pilot")


def main(arguments: list[str]) -> int:
    if len(arguments) == 3 and arguments[0] == "build" and arguments[1] in SETS:
        print(json.dumps(build(arguments[1], Path(arguments[2]))))
        return 0
    if len(arguments) == 3 and arguments[0] == "report":
        print(report(Path(arguments[1]), Path(arguments[2])))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
