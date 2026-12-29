"""RAGFlow by its REST API, with a dataset and a chat assistant that keep their defaults."""

import json
import re
import time
import urllib.request
from pathlib import Path

from .base import Refused, Reply, call

URL = "http://127.0.0.1:9380/api/v1"
ACCOUNT = {"email": "benchmark@example.com", "password": "benchmark-1!"}
LANGUAGES = {"en": "English", "pt": "Portuguese", "es": "Spanish"}
MODELS = {"chat": "gpt-6-luna", "embedding": "text-embedding-3-small"}


class RagFlow:
    def __init__(self) -> None:
        self.chats: dict[str, str] = {}
        self.token: str | None = None
        self.request("POST", "/users", {**ACCOUNT, "nickname": "benchmark"})
        login = urllib.request.Request(f"{URL}/auth/login", json.dumps(ACCOUNT).encode(),
                                       {"content-type": "application/json"})
        with urllib.request.urlopen(login, timeout=60) as response:
            self.token = response.headers["Authorization"].removeprefix("Bearer ")
        self.request("PUT", "/providers", {"provider_name": "OpenAI"})
        self.request("POST", "/providers/OpenAI/instances", {
            "instance_name": "benchmark", "api_key": "the-proxy-has-the-key",
            "base_url": "http://host.docker.internal:8090/ragflow/v1",
            "model_info": [{"model_name": MODELS["chat"], "model_type": ["chat"], "max_tokens": 1050000},
                           {"model_name": MODELS["embedding"], "model_type": ["embedding"], "max_tokens": 8191}]})
        for kind, model in MODELS.items():
            self.request("PATCH", "/models/default", {"model_provider": "OpenAI", "model_instance": "benchmark",
                                                      "model_name": model, "model_type": kind})

    def request(self, method: str, path: str, body: dict | None = None, file: Path | None = None):
        """RAGFlow answers 200 to an error, and says it in `code`."""
        answer = call(method, URL + path, self.token, body, file)
        if answer.get("code") != 0:
            raise Refused(f"{path}: {answer.get('message')}")
        return answer.get("data")

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        dataset = self.request("POST", "/datasets", {
            "name": group, "language": LANGUAGES[group], "parse_type": 1, "parser_id": "general",
            "embedding_model": f"{MODELS['embedding']}@benchmark@OpenAI"})["id"]
        refused, stored = {}, []
        for file in files:
            try:
                stored.append(self.request("POST", f"/datasets/{dataset}/documents", file=file)[0]["id"])
            except Refused as reason:
                refused[file.name] = str(reason)
        self.request("POST", f"/datasets/{dataset}/chunks", {"document_ids": stored})
        deadline = time.monotonic() + 2700 + 2 * len(stored)
        while True:
            documents = self.documents(dataset)
            working = [d for d in documents if d["ingestion_status"] not in ("COMPLETED", "FAILED", "STOPPED")]
            if not working:
                break
            if time.monotonic() > deadline:
                raise TimeoutError(f"{len(working)} documents are still not indexed")
            time.sleep(5)
        refused |= {document["name"]: str(document.get("progress_msg"))[-300:]
                    for document in documents if document["ingestion_status"] != "COMPLETED"}
        self.chats[group] = self.request("POST", "/chats", {"name": group, "dataset_ids": [dataset]})["id"]
        return refused

    def documents(self, dataset: str) -> list[dict]:
        """Every document. With only the first page, the questions would start before the others are indexed."""
        found, page = [], 1
        while rows := self.request("GET", f"/datasets/{dataset}/documents?page={page}&page_size=100")["docs"]:
            found += rows
            page += 1
        return found

    def ask(self, question: str, group: str) -> Reply:
        body = {"chat_id": self.chats[group], "question": question, "stream": False}
        answer = self.request("POST", "/chat/completions", body)
        # The marks of the citations and the reasoning are for its own screen.
        text = re.sub(r"\s*\[ID:\d+\]", "", answer["answer"].split("</think>")[-1]).strip()
        passages = [{"document": chunk["document_name"], "text": chunk["content"]}
                    for chunk in (answer.get("reference") or {}).get("chunks") or []]
        return Reply(text, passages)
