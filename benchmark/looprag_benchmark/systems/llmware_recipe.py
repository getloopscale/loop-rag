"""LLMWare 0.4.7, as in the "Library" and "Prompt with Sources" recipes of its README.

Recipe: https://github.com/llmware-ai/llmware/blob/v0.4.7/README.md. `add_files` with its defaults (passages
of about 400 characters, at most 600, no overlap), `install_new_embedding`, `add_source_new_query` with a
semantic query for 15 passages, and `prompt_with_source`. SQLite and FAISS, stores that need no server,
come from https://github.com/llmware-ai/llmware/blob/v0.4.7/solutions/rag/example-5-rag-semantic-query.py.
That example is not used for the rest: it asks the same question to each document in turn, and there is
one answer per question here.

Differences from the recipe:
- The models are the ones of the comparison, through its proxy. The chat model enters as an "open chat"
  model, which the library has for servers like OpenAI, because its OpenAI class sends the names it does
  not know to an old API. Its context window is the real one, so the 15 passages fit in one prompt.
- The example picks ChromaDB from a list of four stores. In this version ChromaDB fails with every OpenAI
  embedding ("'list' object has no attribute 'reshape'"), so it is FAISS, from the same list.
- `tokenizers` stays below 1.0, which removed a method that the library calls.
- The files are in a temporary home, so a run finds nothing of the one before.
- An answer that is only the error message of the library is an error.

What the library does not read, although its README lists the types:
- HTML. `add_files` takes the file and no parser opens it.
- PDF written by ReportLab, which is every PDF of this benchmark that has text. The parser gives nothing and
  no error. The same page written by cairo is read.
- Scanned PDF, because the recipe has no OCR.

It downloads two tokenizers the first time, to count.
"""

import os
import shutil
import tempfile
from pathlib import Path

from llmware.configs import LLMWareConfig, OpenAIConfig, SQLiteConfig
from llmware.library import Library
from llmware.models import ModelCatalog
from llmware.prompts import Prompt
from llmware.retrieval import Query
from openai import OpenAI

from .base import Reply

URL = os.environ.get("PROXY_URL", "http://127.0.0.1:8090") + "/llmware/v1"
NO_KEY = "none"
#: https://developers.openai.com/api/docs/models/gpt-6-luna
CONTEXT_WINDOW = 1_050_000
PASSAGES = 15


def batch_size(with_text: list[bool]) -> int:
    """The default of the library, or a bit less: it fails when only one passage of a batch has text."""
    return next(size for size in range(500, 1, -1)
                if all(sum(with_text[start:start + size]) != 1 for start in range(0, len(with_text), size)))


class LlmWare:
    def __init__(self) -> None:
        self.home = Path(tempfile.mkdtemp(prefix="llmware-"))
        LLMWareConfig().set_home(str(self.home))
        LLMWareConfig().setup_llmware_workspace()
        # The database took its path from the old home when the library was imported.
        SQLiteConfig().set_config("sqlite_db_folder_path", LLMWareConfig().get_library_path())
        LLMWareConfig().set_active_db("sqlite")
        LLMWareConfig().set_vector_db("faiss")
        # The setting says Azure, but any client of the OpenAI package goes here.
        OpenAIConfig().set_azure_client(OpenAI(base_url=URL, api_key=NO_KEY))
        ModelCatalog().register_open_chat_model("gpt-6-luna", api_base=URL, context_window=CONTEXT_WINDOW)
        self.libraries = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        folder = self.home / group
        folder.mkdir()
        for file in files:
            shutil.copy(file, folder)
        library = Library().create_new_library(f"benchmark_{group}")
        library.add_files(str(folder))
        blocks = Query(library).get_whole_library()
        library.install_new_embedding(embedding_model_name="text-embedding-3-small", vector_db="faiss",
                                      model_api_key=NO_KEY,
                                      batch_size=batch_size([bool(block["text_search"].strip()) for block in blocks]))
        self.libraries[group] = library
        found = {Path(block["file_source"]).name for block in blocks if block["text_search"].strip()}
        return {file.name: "the parser found no text" for file in files if file.name not in found}

    def ask(self, question: str, group: str) -> Reply:
        prompter = Prompt().load_model("gpt-6-luna", api_key=NO_KEY)
        prompter.add_source_new_query(self.libraries[group], query=question, query_type="semantic",
                                      result_count=PASSAGES)
        response = prompter.prompt_with_source(question)[0]
        if not response["usage"].get("total"):
            raise RuntimeError(response["llm_response"])
        context = prompter.source_materials[0]
        passages = [{"document": Path(source["source_name"]).name,
                     "text": context["text"][source["evidence_start_char"]:source["evidence_stop_char"]]}
                    for source in context["metadata"]]
        return Reply(response["llm_response"], passages)
