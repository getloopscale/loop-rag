"""LangChain 1.7.1, as in the retrieve-then-generate app of its documentation.

Recipe: https://docs.langchain.com/langsmith/evaluate-rag-tutorial (section "Build the application"),
which https://docs.langchain.com/oss/python/langchain/retrieval gives for 2-step RAG. It splits by 250
tokens without overlap, searches an in-memory store, and asks with the system prompt below. The page
called "RAG" is not used: it now builds an agent with subagents on another package, `deepagents`.

Differences from the recipe:
- The models are the ones of the comparison, through its proxy.
- The recipe writes `as_retriever(k=6)`. LangChain ignores that argument and returns 4 passages, so the
  6 that the recipe asks for go in `search_kwargs`.
- The recipe reads web pages, and here there are files. HTML goes through the same BeautifulSoup call,
  without the filter for the classes of one blog. PDF goes through the pypdf helper of
  https://docs.langchain.com/oss/python/langchain/knowledge-base, one document per page. Markdown is read
  as it is, as the "RAG" page does. DOCX goes through `UnstructuredLoader`, the first entry for common
  file types in https://docs.langchain.com/oss/python/integrations/document_loaders. That loader gives one
  document per paragraph, and they are joined, because the other readers give whole pages or files.
- Nothing is traced with LangSmith.
"""

import os
from pathlib import Path

import bs4
import pypdf
from langchain_core.documents import Document
from langchain_core.vectorstores import InMemoryVectorStore
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter
from langchain_unstructured import UnstructuredLoader

from .base import Reply

URL = os.environ.get("PROXY_URL", "http://127.0.0.1:8090") + "/langchain/v1"
NO_KEY = "none"
PASSAGES = 6
INSTRUCTIONS = """You are a helpful assistant who is good at analyzing source information and answering questions.
       Use the following source documents to answer the user's questions.
       If you don't know the answer, just say that you don't know.
       Use three sentences maximum and keep the answer concise.
<context>
{documents}
</context>"""


def read(file: Path) -> list[Document]:
    if file.suffix == ".pdf":
        texts = [page.extract_text() or "" for page in pypdf.PdfReader(file).pages]
    elif file.suffix == ".html":
        texts = [bs4.BeautifulSoup(file.read_text(), "html.parser").get_text()]
    elif file.suffix == ".docx":
        texts = ["\n\n".join(element.page_content for element in UnstructuredLoader(file).load())]
    else:
        texts = [file.read_text()]
    return [Document(page_content=text, metadata={"source": file.name}) for text in texts if text.strip()]


class LangChain:
    def __init__(self) -> None:
        self.embeddings = OpenAIEmbeddings(model="text-embedding-3-small", base_url=URL, api_key=NO_KEY)
        self.model = ChatOpenAI(model="gpt-6-luna", temperature=1, base_url=URL, api_key=NO_KEY)
        self.splitter = RecursiveCharacterTextSplitter.from_tiktoken_encoder(chunk_size=250, chunk_overlap=0)
        self.retrievers = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        documents, refused = [], {}
        for file in files:
            try:
                pages = read(file)
            except Exception as error:
                refused[file.name] = f"{type(error).__name__}: {error}"[:300]
                continue
            if not pages:
                refused[file.name] = "the reader found no text"
            documents += pages
        store = InMemoryVectorStore.from_documents(self.splitter.split_documents(documents), self.embeddings)
        self.retrievers[group] = store.as_retriever(search_kwargs={"k": PASSAGES})
        return refused

    def ask(self, question: str, group: str) -> Reply:
        documents = self.retrievers[group].invoke(question)
        instructions = INSTRUCTIONS.format(documents="".join(document.page_content for document in documents))
        answer = self.model.invoke([{"role": "system", "content": instructions},
                                    {"role": "user", "content": question}])
        passages = [{"document": document.metadata["source"], "text": document.page_content}
                    for document in documents]
        return Reply(answer.text, passages)
