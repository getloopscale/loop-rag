"""EnterpriseRAG-Bench, a benchmark that somebody else wrote: https://github.com/onyx-dot-app/EnterpriseRAG-Bench

  python -m looprag_benchmark.enterprise build <folder> <documents>
  python -m looprag_benchmark.enterprise answers <folder> <answers.jsonl> <output folder>
  python -m looprag_benchmark.enterprise report <folder> <output folder> <judge model> <correction: yes|no> <dollars>

`build` downloads its files and writes them as `measure` reads them: every document that a question
needs, and others drawn at random up to the number asked for (0 is all of them, about 512,000).
`answers` writes the answers in the form that its own script scores. That script gives the scores,
as its authors published it, and `report` only shows them. Its data is never stored in this repository.
"""

import hashlib
import json
import random
import re
import statistics
import sys
import urllib.request
import zipfile
from collections.abc import Iterable
from pathlib import Path

RELEASE = "https://github.com/onyx-dot-app/EnterpriseRAG-Bench/releases/download/v1.0.0"
DOCUMENTS = "all_documents.zip", "9d1174928696ad08bc15f3f104739519de633c1605a4ec2034e0e3c0087bc5cd"
QUESTIONS = "questions.jsonl", "f9524b9157cd43aae36b99333a124738804306ea6d07f332d49faa6d3d147905"
#: The judge of the entries that its authors ran. Another one gives other scores.
OFFICIAL_JUDGE = "gpt-5.4"
IDENTIFIER = re.compile(r"dsid_[0-9a-f]{32}")
LANGUAGE = "en"


def download(name: str, digest: str, folder: Path) -> Path:
    target = folder / name
    if not target.exists():
        with urllib.request.urlopen(f"{RELEASE}/{name}", timeout=600) as source, target.open("wb") as file:
            while block := source.read(1 << 20):
                file.write(block)
    with target.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != digest:
            raise SystemExit(f"{name} is not the file that was measured before")
    return target


def chosen(every: list[str], needed: set[str], size: int) -> list[str]:
    """The documents that the questions need, and others up to `size`. The same ones every time."""
    if missing := needed - set(every):
        raise SystemExit(f"{len(missing)} documents of the questions are not in the archive")
    if size == 0:
        return sorted(every)
    others = sorted(set(every) - needed)
    room = min(len(others), max(0, size - len(needed)))
    return sorted(needed | set(random.Random("enterprise").sample(others, room)))


def write_set(archive: Path, questions: list[dict], folder: Path, size: int) -> dict[str, int]:
    files, sources = folder / "files", folder / "sources"
    files.mkdir(parents=True, exist_ok=True)
    needed = {identifier for question in questions for identifier in question["expected_doc_ids"]}
    with zipfile.ZipFile(archive) as documents:
        members = {found[0]: name for name in documents.namelist() if (found := IDENTIFIER.search(Path(name).name))}
        identifiers = chosen(list(members), needed, size)
        for identifier in identifiers:
            member = Path(members[identifier])
            content = documents.read(members[identifier])
            # The place of a document in its source is a part of what it says, as in a connector.
            (files / f"{LANGUAGE}-{member.parent.name}-{member.name}").write_bytes(content)
            # The script that scores reads the documents in this form, to check a document we found.
            place = sources / member.parent.name
            place.mkdir(parents=True, exist_ok=True)
            title, _, body = content.decode().partition("\n")
            document = {"dataset_doc_uuid": identifier, "title": title.strip(), "content": body.strip()}
            (place / f"{identifier}.json").write_text(json.dumps(document, ensure_ascii=False))
    ours = [{"id": q["question_id"], "language": LANGUAGE, "kind": q["question_type"], "text": q["question"],
             "answer": q["gold_answer"], "must_say": [], "documents": q["expected_doc_ids"]} for q in questions]
    (folder / "questions.json").write_text(json.dumps(ours, ensure_ascii=False, indent=1) + "\n")
    (folder / "questions.jsonl").write_text("".join(json.dumps(q, ensure_ascii=False) + "\n" for q in questions))
    return {"documents": len(identifiers), "documents_in_all": len(members), "questions": len(questions)}


def build(folder: Path, size: int) -> dict[str, int]:
    folder.mkdir(parents=True, exist_ok=True)
    questions = [json.loads(line) for line in download(*QUESTIONS, folder).read_text().splitlines()]
    archive = download(*DOCUMENTS, folder)
    written = write_set(archive, questions, folder, size)
    archive.unlink()
    (folder / "size.json").write_text(json.dumps(written) + "\n")
    return written


def identifiers_in(names: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(match[0] for name in names if (match := IDENTIFIER.search(name))))


def write_answers(folder: Path, records: list[dict], output: Path) -> None:
    """The answers of the first round, and the questions that were asked. It calls no model, so a saved run can be
    written again. A run without the citations, saved before they were or of a system that has none, has the documents
    that were given to the model in their place."""
    first = [record for record in records if record["round"] == 1]
    given = {record["id"]: identifiers_in(p["document"] for p in record["passages"]) for record in first}
    cites = any("cited" in record for record in first)
    lines = [{"question_id": record["id"], "answer": record["answer"],
              "document_ids": identifiers_in(record.get("cited", [])) if cites else given[record["id"]]}
             for record in first]
    (output / "enterprise-given.json").write_text(json.dumps({"cites": cites, "documents": given}) + "\n")
    asked = {line["question_id"] for line in lines}
    (output / "enterprise-answers.jsonl").write_text("".join(json.dumps(x, ensure_ascii=False) + "\n" for x in lines))
    questions = (folder / "questions.jsonl").read_text().splitlines(keepends=True)
    (folder / "asked.jsonl").write_text(
        "".join(line for line in questions if json.loads(line)["question_id"] in asked))


def shares_of_documents(folder: Path, output: Path) -> str:
    """How much of what the questions need was in the citations, and how much was given to the model."""
    needed = {question["question_id"]: set(question["expected_doc_ids"]) for question in map(
        json.loads, (folder / "asked.jsonl").read_text().splitlines()) if question["expected_doc_ids"]}
    answers = map(json.loads, (output / "enterprise-answers.jsonl").read_text().splitlines())
    cited = {answer["question_id"]: answer["document_ids"] for answer in answers}
    given = json.loads((output / "enterprise-given.json").read_text())

    def share(documents: dict[str, list[str]]) -> float:
        return 100 * statistics.mean(len(wanted & set(documents[one])) / len(wanted) for one, wanted in needed.items())

    text = "Of the documents that a question needs, by the references as published, on average. "
    if not needed:
        return text + "No question needs one."
    if not given["cites"]:
        return text + f"Given to the model: {share(given['documents']):.1f}%. The answers do not say what they cite, " \
                      "so the documents of the table are the ones that were given."
    return text + f"Cited: {share(cited):.1f}%. Given to the model: {share(given['documents']):.1f}%."


def differences(size: dict, asked: int, judge: str, corrected: bool) -> list[str]:
    """Why these scores cannot be put next to the ones of the leaderboard."""
    reasons = []
    if size["documents"] < size["documents_in_all"]:
        reasons.append(f"{size['documents']:,} of {size['documents_in_all']:,} documents, so the search is easier")
    if asked < size["questions"]:
        reasons.append(f"{asked} of {size['questions']} questions")
    if judge != OFFICIAL_JUDGE:
        reasons.append(f"the judge is {judge}, and not {OFFICIAL_JUDGE}")
    if not corrected:
        reasons.append("the correction of the reference documents was off")
    return reasons


def report(folder: Path, output: Path, judge: str, corrected: bool, dollars: float) -> tuple[str, bool]:
    results = json.loads((output / "enterprise-results.json").read_text())
    size = json.loads((folder / "size.json").read_text())
    asked = len((output / "enterprise-answers.jsonl").read_text().splitlines())
    total = results["aggregate_stats"]
    spent = sum(system["dollars"] for system in json.loads((output / "spent.json").read_text()).values())
    # Its script counts a call that failed as a wrong answer, and does not say so.
    whole = total["completed_questions"] == asked and spent < dollars
    lines = ["| Questions | Asked | Score | Correct | Complete | Documents cited | Invalid documents |",
             "| --- | --- | --- | --- | --- | --- | --- |"]
    rows = [("all", {**total, "count": total["completed_questions"]}), *results["question_type_stats"].items()]
    for name, row in rows:
        # Two kinds have no reference document, and the script gives a zero for them.
        no_documents = name in ("high_level", "info_not_found")
        documents = ("none", "none") if no_documents else (
            f"{row['average_recall_pct']:.1f}%", f"{row['average_invalid_extra_docs']:.2f}")
        lines.append(f"| {name} | {row['count']} | {row['combined_correctness_completeness_score']:.1f} | "
                     f"{row['average_correctness_pct']:.1f}% | {row['average_completeness_pct']:.1f}% | "
                     f"{documents[0]} | {documents[1]} |")
    lines += ["", shares_of_documents(folder, output)]
    reasons = differences(size, asked, judge, corrected)
    log = output / "proxy.log"
    refused = sum(line.startswith("judge:") for line in log.read_text().splitlines()) if log.exists() else 0
    lines += ["", f"The provider refused {refused} calls of the judge. The script asks up to three times."]
    lines += ["", "The leaderboard has the score of the whole set, scored the same way." if not reasons else
              f"Not comparable with the leaderboard: {'; '.join(reasons)}."]
    if not whole:
        lines += ["", "::error::the budget ended or a question has no score, so these numbers are not valid"]
    return "\n".join(lines), whole


def main(arguments: list[str]) -> int:
    match arguments:
        case ["build", folder, size]:
            print(json.dumps(build(Path(folder), int(size))))
        case ["answers", folder, answers, output]:
            write_answers(Path(folder), [json.loads(x) for x in Path(answers).read_text().splitlines()], Path(output))
        case ["report", folder, output, judge, correction, dollars]:
            text, whole = report(Path(folder), Path(output), judge, correction == "yes", float(dollars))
            print(text)
            return 0 if whole else 1
        case _:
            print(__doc__, file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
