"""Two controls that are no product: a word search with one model call, and the model without documents.

A system that does not beat them adds nothing on that set.
"""

import os
import re
from pathlib import Path

from .base import Reply, call

URL = os.environ.get("PROXY_URL", "http://127.0.0.1:8090")
MODEL = "gpt-6-luna"
WORDS, PASSAGES = 250, 10
FROM_PASSAGES = """Answer the question from the passages, in the language of the question. If they do not have the \
answer, say that you do not know.

{passages}"""
FROM_NOTHING = "Answer the question, in its language. If you do not know the answer, say that you do not know."


def answer(system: str, instructions: str, question: str) -> str:
    reply = call("POST", f"{URL}/{system}/v1/chat/completions", "none", {"model": MODEL, "messages": [
        {"role": "system", "content": instructions}, {"role": "user", "content": question}]})
    return reply["choices"][0]["message"]["content"] or ""


def words(text: str) -> list[str]:
    return re.findall(r"\w+", text.lower())


def read(file: Path) -> str:
    if file.suffix == ".pdf":
        import pypdf

        return "\n".join(page.extract_text() or "" for page in pypdf.PdfReader(file).pages)
    return file.read_text()


def pieces(text: str) -> list[str]:
    split = text.split()
    return [" ".join(split[start:start + WORDS]) for start in range(0, len(split), WORDS)]


class Bm25:
    def __init__(self) -> None:
        self.passages: dict[str, list[dict]] = {}
        self.index = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        from rank_bm25 import BM25Okapi

        found = {file.name: pieces(read(file)) for file in files}
        self.passages[group] = [{"document": name, "text": text} for name, texts in found.items() for text in texts]
        self.index[group] = BM25Okapi([words(passage["text"]) for passage in self.passages[group]])
        return {name: "the reader found no text" for name, texts in found.items() if not texts}

    def ask(self, question: str, group: str) -> Reply:
        passages = self.index[group].get_top_n(words(question), self.passages[group], n=PASSAGES)
        text = "\n\n".join(f"<passage>\n{passage['text']}\n</passage>" for passage in passages)
        return Reply(answer("bm25", FROM_PASSAGES.format(passages=text), question), passages)


class NoDocuments:
    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        return {}

    def ask(self, question: str, group: str) -> Reply:
        return Reply(answer("no-documents", FROM_NOTHING, question))
