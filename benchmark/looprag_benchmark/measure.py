"""Gives the files of one half to a system, asks every question, and writes down what came back.

  python -m looprag_benchmark.measure <system> <folder of the half> <output.jsonl> [rounds] [questions per kind]

With STAGES=yes, ranks.jsonl beside the output gets what each search of LoopRag finds.
"""

import importlib
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .systems.base import System

#: The module and the class of each system. A module with the name of its library would hide the library.
SYSTEMS = {
    "looprag": ("looprag", "LoopRag"), "lightrag": ("lightrag", "LightRag"), "r2r": ("r2r", "R2R"),
    "ragflow": ("ragflow", "RagFlow"), "onyx": ("onyx", "Onyx"), "dify": ("dify", "Dify"),
    "openrag": ("openrag", "OpenRag"), "langchain": ("langchain_recipe", "LangChain"),
    "llamaindex": ("llamaindex_recipe", "LlamaIndex"), "haystack": ("haystack_recipe", "Haystack"),
    "txtai": ("txtai_recipe", "Txtai"), "llmware": ("llmware_recipe", "LlmWare"),
    "bm25": ("controls", "Bm25"), "no-documents": ("controls", "NoDocuments"),
}
AT_ONCE = 4


def choose(questions: list[dict], per_kind: int | None) -> list[dict]:
    """The first questions of each kind in each language, or all of them."""
    if per_kind is None:
        return questions
    taken: dict[tuple, int] = {}
    chosen = []
    for question in questions:
        group = question["language"], question["kind"]
        taken[group] = taken.get(group, 0) + 1
        if taken[group] <= per_kind:
            chosen.append(question)
    return chosen


def group_of(question: dict) -> str:
    """The files to search: the ones in the language of the question, unless the set says otherwise."""
    return question.get("group", question["language"])


def ask_one(system: System, question: dict, turn: int) -> dict:
    started = time.monotonic()
    record = {"id": question["id"], "round": turn}
    try:
        reply = system.ask(question["text"], group_of(question))
        record |= {"answer": reply.answer, "passages": reply.passages}
        if reply.cited is not None:
            record["cited"] = reply.cited
    except Exception as error:
        # A failed question counts as a wrong answer. The report gives how many there were.
        record |= {"answer": "", "passages": [], "error": f"{type(error).__name__}: {error}"[:300]}
    return record | {"seconds": round(time.monotonic() - started, 3)}


def measure(system: System, folder: Path, output: Path, rounds: int, per_kind: int | None,
            with_ranks: bool = False) -> dict:
    questions = choose(json.loads((folder / "questions.json").read_text()), per_kind)
    started, refused = time.monotonic(), {}
    for group in sorted({group_of(question) for question in questions}):
        # A file that a system does not take stays out, and its questions count.
        refused |= system.prepare(sorted((folder / "files").glob(f"{group}-*")), group)
    indexed = time.monotonic() - started
    if with_ranks:
        with output.with_name("ranks.jsonl").open("w") as lines, ThreadPoolExecutor(AT_ONCE) as pool:
            for found in pool.map(lambda one: {"id": one["id"]} | system.ranks(one["text"], group_of(one)), questions):
                lines.write(json.dumps(found) + "\n")
    failures = asked = 0
    with output.open("w") as lines, ThreadPoolExecutor(AT_ONCE) as pool:
        for turn in range(1, rounds + 1):
            for record in pool.map(lambda question, turn=turn: ask_one(system, question, turn), questions):
                failures += "error" in record
                asked += 1
                if asked % 50 == 0:
                    print(f"{asked} answers", file=sys.stderr, flush=True)
                lines.write(json.dumps(record, ensure_ascii=False) + "\n")
    return {"questions": len(questions), "rounds": rounds, "failures": failures, "seconds_to_index": round(indexed),
            "files_refused": len(refused), "reasons": sorted(set(refused.values()))[:5]}


def main(arguments: list[str]) -> int:
    if not 3 <= len(arguments) <= 5 or arguments[0] not in SYSTEMS:
        print(__doc__, file=sys.stderr)
        return 2
    name, folder, output, *numbers = arguments
    rounds, per_kind = (*map(int, numbers), *(1, None)[len(numbers):])
    module, system = SYSTEMS[name]
    system = getattr(importlib.import_module(f".systems.{module}", __package__), system)
    print(json.dumps(measure(system(), Path(folder), Path(output), rounds, per_kind,
                             os.environ.get("STAGES") == "yes")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
