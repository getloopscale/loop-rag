"""Haystack 3.6.0, as in its tutorial for files of several types.

Recipe: https://haystack.deepset.ai/tutorials/30_file_type_preprocessing_index_pipeline, both pipelines:
a converter per file type, `DocumentCleaner`, passages of 150 words with an overlap of 50, an in-memory
store, the 10 nearest passages (the default of the retriever), and the prompt below.

Differences from the recipe:
- The models are the ones of the comparison, through its proxy, so the two embedders and the generator are
  the OpenAI ones of the library. The limit of 1024 output tokens stays.
- The tutorial has converters for text, Markdown and PDF. HTML and DOCX get theirs from
  https://docs.haystack.deepset.ai/docs/converters: `HTMLToDocument` and `DOCXToDocument`. There are no
  text files here, so that converter is out.
- The embedder stops at an error of the provider. By default it writes a line in the log and leaves the
  passages out of the search.
- The telemetry is off.
"""

import os
from pathlib import Path

os.environ["HAYSTACK_TELEMETRY_ENABLED"] = "False"  # The library reads it when it is imported.

from haystack import Pipeline  # noqa: E402
from haystack.components.builders import ChatPromptBuilder  # noqa: E402
from haystack.components.converters import (  # noqa: E402
    DOCXToDocument,
    HTMLToDocument,
    MarkdownToDocument,
    PyPDFToDocument,
)
from haystack.components.embedders import OpenAIDocumentEmbedder, OpenAITextEmbedder  # noqa: E402
from haystack.components.generators.chat import OpenAIChatGenerator  # noqa: E402
from haystack.components.preprocessors import DocumentCleaner, DocumentSplitter  # noqa: E402
from haystack.components.retrievers.in_memory import InMemoryEmbeddingRetriever  # noqa: E402
from haystack.components.routers import FileTypeRouter  # noqa: E402
from haystack.components.writers import DocumentWriter  # noqa: E402
from haystack.dataclasses import ChatMessage  # noqa: E402
from haystack.document_stores.in_memory import InMemoryDocumentStore  # noqa: E402
from haystack.utils import Secret  # noqa: E402

from .base import TYPES, Reply  # noqa: E402

PROVIDER = {"api_key": Secret.from_token("none"),
            "api_base_url": os.environ.get("PROXY_URL", "http://127.0.0.1:8090") + "/haystack/v1"}
EMBEDDINGS = PROVIDER | {"model": "text-embedding-3-small"}
CONVERTERS = {".md": MarkdownToDocument, ".pdf": PyPDFToDocument, ".html": HTMLToDocument, ".docx": DOCXToDocument}
TEMPLATE = """
Answer the questions based on the given context.

Context:
{% for document in documents %}
    {{ document.content }}
{% endfor %}

Question: {{ question }}
Answer:
"""


def indexing(store: InMemoryDocumentStore) -> Pipeline:
    pipeline = Pipeline()
    # Python does not know the type of a DOCX on every machine.
    pipeline.add_component("router", FileTypeRouter(mime_types=[TYPES[suffix] for suffix in CONVERTERS],
                                                    additional_mimetypes={TYPES[".docx"]: ".docx"}))
    pipeline.add_component("cleaner", DocumentCleaner())
    pipeline.add_component("splitter", DocumentSplitter(split_by="word", split_length=150, split_overlap=50))
    pipeline.add_component("embedder", OpenAIDocumentEmbedder(**EMBEDDINGS, progress_bar=False,
                                                              raise_on_failure=True))
    pipeline.add_component("writer", DocumentWriter(store))
    for suffix, converter in CONVERTERS.items():
        name = f"converter_{suffix[1:]}"
        pipeline.add_component(name, converter())
        pipeline.connect(f"router.{TYPES[suffix]}", f"{name}.sources")
        pipeline.connect(name, "cleaner")
    pipeline.connect("cleaner", "splitter")
    pipeline.connect("splitter", "embedder")
    pipeline.connect("embedder", "writer")
    return pipeline


def answering(store: InMemoryDocumentStore) -> Pipeline:
    pipeline = Pipeline()
    pipeline.add_component("embedder", OpenAITextEmbedder(**EMBEDDINGS))
    pipeline.add_component("retriever", InMemoryEmbeddingRetriever(store))
    pipeline.add_component("prompt", ChatPromptBuilder(template=[ChatMessage.from_user(TEMPLATE)],
                                                       required_variables="*"))
    pipeline.add_component("llm", OpenAIChatGenerator(**PROVIDER, model="gpt-6-luna",
                                                      generation_kwargs={"max_tokens": 1024}))
    pipeline.connect("embedder.embedding", "retriever.query_embedding")
    pipeline.connect("retriever", "prompt.documents")
    pipeline.connect("prompt.prompt", "llm.messages")
    return pipeline


class Haystack:
    def __init__(self) -> None:
        self.pipelines = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        store = InMemoryDocumentStore()
        indexing(store).run({"router": {"sources": files}})
        self.pipelines[group] = answering(store)
        # A converter that fails, or finds no text, only writes a line in the log.
        found = {document.meta["file_path"] for document in store.filter_documents()}
        return {file.name: "the converter gave no text" for file in files if file.name not in found}

    def ask(self, question: str, group: str) -> Reply:
        result = self.pipelines[group].run({"embedder": {"text": question}, "prompt": {"question": question}},
                                           include_outputs_from={"retriever"})
        passages = [{"document": document.meta["file_path"], "text": document.content}
                    for document in result["retriever"]["documents"]]
        return Reply(result["llm"]["replies"][0].text, passages)
