"""txtai 9.15.0, as in its RAG quick start.

Recipe: https://github.com/neuml/txtai/blob/v9.15.0/examples/rag_quickstart.py. `Textractor` with the
Docling backend reads every file and splits it by sections, an `Embeddings` database keeps them, and `RAG`
puts the 3 nearest ones (its default) in the prompt below. There is no overlap and no fixed size: a
section is as long as it is in the document.

The version is 9.15.0 because 9.16.0 came out on 2026-12-22, after the date limit of the packages of this
benchmark. The quick start and `Textractor` are the same in both.

Differences from the recipe:
- The models are the ones of the comparison, through its proxy, with the LiteLLM support of the library.
  The recipe runs two small local ones.
- The passages are kept to report them, and one search runs at a time: the database of the library has a
  single SQLite cursor, and its documentation leaves the locking to the caller.

Docling reads PDF with its own local models for layout and OCR, on by default, so in this recipe a scanned
PDF is read. The layout model comes from the internet the first time. `onnxruntime`, which is in the
`pipeline` extra of the library, is installed for the OCR: without it Docling picks weights in an old
format that torch 2.16 refuses to load, and every scanned PDF fails.
"""

import os
import threading
from pathlib import Path

from txtai import LLM, RAG, Embeddings
from txtai.pipeline import Textractor

from .base import Reply

PROVIDER = {"api_base": os.environ.get("PROXY_URL", "http://127.0.0.1:8090") + "/txtai/v1", "api_key": "none"}
TEMPLATE = """
  Answer the following question using the provided context.

  Question:
  {question}

  Context:
  {context}
"""


class RecordingRAG(RAG):
    """Keeps the passages of its only question."""

    def __init__(self, embeddings: Embeddings, model: LLM, lock: threading.Lock) -> None:
        super().__init__(embeddings, model, system="You are a friendly assistant", template=TEMPLATE,
                         output="flatten")
        self.lock, self.found = lock, []

    def query(self, queries: list[str], texts: list[str] | None) -> list:
        with self.lock:
            results = super().query(queries, texts)
        self.found = results[0]
        return results


class Txtai:
    def __init__(self) -> None:
        self.textractor = Textractor(backend="docling", sections=True)
        self.model = LLM("openai/gpt-6-luna", method="litellm", **PROVIDER)
        self.databases: dict[str, Embeddings] = {}
        self.lock = threading.Lock()

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        chunks, refused = [], {}
        for file in files:
            try:
                sections = [section for section in self.textractor(str(file)) if section.strip()]
            except Exception as error:
                refused[file.name] = f"{type(error).__name__}: {error}"[:300]
                continue
            if not sections:
                refused[file.name] = "the reader found no text"
            chunks += [(file.name, section) for section in sections]
        embeddings = Embeddings(content=True, path="openai/text-embedding-3-small", method="litellm",
                                maxlength=2048, vectors=PROVIDER)
        embeddings.index(chunks)
        self.databases[group] = embeddings
        return refused

    def ask(self, question: str, group: str) -> Reply:
        rag = RecordingRAG(self.databases[group], self.model, self.lock)
        answer = rag(question, maxlength=2048, stripthink=True)
        return Reply(answer, [{"document": name, "text": text} for name, text, _ in rag.found])
