"""Writes the files and the questions of one half.

  python -m looprag_benchmark.build tuning|held_out <folder>
"""

import json
import sys
from dataclasses import asdict
from pathlib import Path

from .render import render
from .world import HALVES, LANGUAGES, build_world

HELD_OUT_WARNING = (
    "warning: this is the held out half. It gives the final result. "
    "Do not change LoopRag, a prompt or the judge because of what it shows."
)


def write_half(half: str, folder: Path) -> dict[str, int]:
    files = folder / "files"
    files.mkdir(parents=True, exist_ok=True)
    questions, count = [], 0
    for language in LANGUAGES:
        world = build_world(language, half)
        for document in world.documents:
            name, content = render(document)
            (files / name).write_bytes(content)
            count += 1
        questions += [asdict(question) for question in world.questions]
    (folder / "questions.json").write_text(json.dumps(questions, ensure_ascii=False, indent=1) + "\n")
    return {"documents": count, "questions": len(questions)}


def main(arguments: list[str]) -> int:
    if len(arguments) != 2 or arguments[0] not in HALVES:
        print(__doc__, file=sys.stderr)
        return 2
    if arguments[0] == "held_out":
        print(HELD_OUT_WARNING, file=sys.stderr)
    print(json.dumps(write_half(arguments[0], Path(arguments[1]))))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
