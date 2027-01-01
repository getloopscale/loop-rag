"""Documents that do not say when they were written, by whom, or that they replace another one (#544).

  python -m looprag_benchmark.history <folder> [draw]

A source such as Slack or Drive knows the author and the date of a document, and the text often has neither.
metadata.json has them, and a system that takes metadata gets them with the file. The facts come from a seed.
Another draw has other facts and dates, to check a change that was made after reading the answers to the first one.
Two kinds are traps for a rule that always takes the newest text: `before` asks for the old value, and in
`elsewhere` the newer document is about another site.
"""

import json
import random
import sys
from datetime import date, timedelta
from pathlib import Path

from .history_texts import TEXTS
from .world import LANGUAGES, spellings

#: Questions of each kind in each language.
PER_KIND = 15
KINDS = ("changed", "before", "elsewhere", "author", "copied")
SITES = ("Ambrel", "Corvane", "Dunmere", "Estrel", "Falwick", "Garonde", "Hestor", "Ivorne", "Jurell", "Kelmar")
FIRST = ("Ana", "Bruno", "Clara", "Daniel", "Elena", "Felix", "Irene", "Jonas", "Laura", "Marcos", "Nadia", "Oscar")
LAST = ("Alvern", "Brandt", "Corvo", "Duarte", "Engel", "Fontes", "Greco", "Hollis", "Ibarra", "Kessler")
#: The lowest value, the highest and the step of each subject, in the order of TEXTS.
VALUES = ((20, 90, 5), (15, 60, 5), (200, 900, 50), (6, 30, 2), (10, 45, 5), (40, 160, 10),
          (3, 21, 1), (50, 400, 25), (2, 14, 1), (30, 120, 10), (8, 40, 2), (100, 600, 20))


def build(language: str, draw: str = "history") -> tuple[dict[str, str], dict[str, dict], list[dict]]:
    """The text and the metadata of each file, and the questions."""
    chance, texts = random.Random(f"{draw}/{language}"), TEXTS[language]
    pairs = [(subject, site) for subject in range(len(VALUES)) for site in SITES]
    chance.shuffle(pairs)
    # A name that follows the order of writing would tell the age of a document.
    numbers = chance.sample(range(1000, 10000), 3 * PER_KIND * len(KINDS))
    files, metadata, questions = {}, {}, []

    def two_values(subject: int) -> list[int]:
        low, high, step = VALUES[subject]
        return chance.sample(range(low, high + 1, step), 2)

    def two_days() -> list[date]:
        first = date(2024, 1, 8) + timedelta(days=chance.randrange(600))
        return [first, first + timedelta(days=chance.randrange(30, 400))]

    def write(body: str, day: date) -> str:
        name = f"{language}-{numbers.pop()}"
        files[f"{name}.md"] = body
        moment = f"{day}T09:00:00Z"
        metadata[f"{name}.md"] = {"source_path": texts["path"], "source_created_at": moment,
                                  "source_modified_at": moment,
                                  "source_author": f"{chance.choice(FIRST)} {chance.choice(LAST)}"}
        return name

    def body_of(subject: int, site: str, form: str, value: int) -> str:
        title = texts["subjects"][subject][0]
        return f"# {title}, {site}\n\n{form.format(site=site, v=value)} {chance.choice(texts['more'])}\n"

    def ask(kind: str, text: str, answer: str, must_say: list[list[str]], documents: list[str]) -> None:
        questions.append({"id": f"{language}-{kind}-{len(questions):03}", "language": language, "kind": kind,
                          "text": text, "answer": answer, "must_say": must_say, "documents": documents,
                          "group": language, "row": kind})

    for kind in KINDS:
        for _ in range(PER_KIND):
            subject, site = pairs.pop()
            title, now, past, *forms = texts["subjects"][subject]
            (old, new), (early, late) = two_values(subject), two_days()
            first, second = chance.sample(forms, 2)
            if kind in ("changed", "before"):
                names = [write(body_of(subject, site, first, old), early),
                         write(body_of(subject, site, second, new), late)]
                form, value = (second, new) if kind == "changed" else (first, old)
                ask(kind, (now if kind == "changed" else past).format(site=site), form.format(site=site, v=value),
                    [spellings(value)], names)
            elif kind == "elsewhere":
                # A site that no question of this subject is about.
                other = next((name for about, name in pairs if about == subject), "Lorvane")
                if (subject, other) in pairs:
                    pairs.remove((subject, other))
                name = write(body_of(subject, site, first, old), early)
                write(body_of(subject, other, first, new), late)
                ask(kind, now.format(site=site), first.format(site=site, v=old), [spellings(old)], [name])
            elif kind == "author":
                name = write(body_of(subject, site, first, old), early)
                author = metadata[f"{name}.md"]["source_author"]
                ask(kind, texts["author"].format(title=f"{title}, {site}"), author, [[author]], [name])
            else:
                body = body_of(subject, site, first, old)
                # LoopRag returns the same text once, with the first file that it got.
                names = sorted([write(body, early), write(body, late)])
                ask(kind, now.format(site=site), first.format(site=site, v=old), [spellings(old)], names[:1])
    return files, metadata, questions


def main(arguments: list[str]) -> int:
    if len(arguments) not in (1, 2):
        print(__doc__, file=sys.stderr)
        return 2
    folder = Path(arguments[0])
    (folder / "files").mkdir(parents=True, exist_ok=True)
    every_metadata, every_question = {}, []
    for language in LANGUAGES:
        files, metadata, questions = build(language, *arguments[1:])
        for name, body in files.items():
            (folder / "files" / name).write_text(body)
        every_metadata |= metadata
        every_question += questions
    (folder / "metadata.json").write_text(json.dumps(every_metadata, ensure_ascii=False, indent=1) + "\n")
    (folder / "questions.json").write_text(json.dumps(every_question, ensure_ascii=False, indent=1) + "\n")
    print(json.dumps({"documents": len(every_metadata), "questions": len(every_question)}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
