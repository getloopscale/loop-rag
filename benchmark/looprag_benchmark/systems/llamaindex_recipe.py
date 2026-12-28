"""LlamaIndex 0.14.26, as in its starter example.

Recipe: https://developers.llamaindex.ai/python/framework/getting_started/starter_example and
https://developers.llamaindex.ai/python/framework/understanding/rag/querying (source: the folder
docs/src/content/docs/framework of the tag v0.14.26). It is `SimpleDirectoryReader`, then
`VectorStoreIndex.from_documents`, then `as_query_engine()`, with every default: passages of 1024 tokens
with an overlap of 20, the 2 nearest ones, and the prompts of the library.

Differences from the recipe:
- The models are the ones of the comparison, through its proxy. The starter example itself recommends
  `text-embedding-3-small`.
- The starter example puts the query engine behind an agent that can also multiply. Here the query engine
  answers, as in the second page.
- The files are read one by one with `raise_on_error`, to know which ones fail and why. By default the
  reader prints the failure and goes on. A page without text is left out of the index.

The reader has no entry for HTML, so it takes the file as plain text, with its tags. That is what the
recipe does. Two packages are installed by hand. The installation page says that `llama-index` brings
`llama-index-readers-file`, but 0.14.26 does not, and without it a PDF or a DOCX is indexed as raw bytes,
with only a warning. The reader for DOCX then asks for `docx2txt`.
"""

import os
from pathlib import Path

import llama_index.readers.file  # noqa: F401  Fails here, and not with an index full of bytes.
from llama_index.core import SimpleDirectoryReader, VectorStoreIndex
from llama_index.core.schema import MetadataMode
from llama_index.embeddings.openai import OpenAIEmbedding
from llama_index.llms.openai import OpenAI

from .base import Reply

URL = os.environ.get("PROXY_URL", "http://127.0.0.1:8090") + "/llamaindex/v1"
NO_KEY = "none"


class LlamaIndex:
    def __init__(self) -> None:
        self.embeddings = OpenAIEmbedding(model="text-embedding-3-small", api_base=URL, api_key=NO_KEY)
        self.model = OpenAI(model="gpt-6-luna", api_base=URL, api_key=NO_KEY)
        self.engines = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        documents, refused = [], {}
        for file in files:
            try:
                pages = SimpleDirectoryReader(input_files=[file], raise_on_error=True).load_data()
            except Exception as error:
                refused[file.name] = f"{type(error).__name__}: {error.__cause__ or error}"[:300]
                continue
            pages = [page for page in pages if page.text.strip()]
            if not pages:
                refused[file.name] = "the reader found no text"
            documents += pages
        index = VectorStoreIndex.from_documents(documents, embed_model=self.embeddings)
        self.engines[group] = index.as_query_engine(llm=self.model)
        return refused

    def ask(self, question: str, group: str) -> Reply:
        response = self.engines[group].query(question)
        # The model also reads the path of the file and the page, so they are part of the passage.
        passages = [{"document": found.node.metadata["file_name"],
                     "text": found.node.get_content(metadata_mode=MetadataMode.LLM)}
                    for found in response.source_nodes]
        return Reply(str(response), passages)
