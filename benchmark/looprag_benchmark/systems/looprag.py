"""LoopRag as docker-compose.yaml starts it, with the defaults of `POST /v1/answers`."""

import os
import time
from pathlib import Path

from .base import Reply, call


class LoopRag:
    def __init__(self) -> None:
        self.url = os.environ.get("LOOPRAG_URL", "http://127.0.0.1:8787")
        bootstrap = os.environ["LOOPRAG_ADMIN_BOOTSTRAP_TOKEN"]
        self.key = call("POST", f"{self.url}/v1/admin/keys", bootstrap, {
            "name": "benchmark", "workspace_id": "benchmark", "scopes": ["rag:read", "rag:write"]})["raw_key"]
        self.collections: dict[str, str] = {}
        self.names: dict[str, str] = {}

    def prepare(self, files: list[Path], group: str) -> None:
        collection = call("POST", f"{self.url}/v1/collections", self.key, {"name": group})["id"]
        self.collections[group] = collection
        waiting = {}
        for file in files:
            stored = call("POST", f"{self.url}/v1/documents", self.key, file=file, fields={"collection_id": collection})
            waiting[stored["id"]] = file.name
        self.names |= waiting
        deadline = time.monotonic() + 900
        while waiting:
            for identifier in list(waiting):
                status = call("GET", f"{self.url}/v1/documents/{identifier}", self.key)["status"]
                if status == "failed":
                    raise RuntimeError(f"{waiting[identifier]} was not indexed")
                if status == "ready":
                    del waiting[identifier]
            if time.monotonic() > deadline:
                raise TimeoutError(f"{len(waiting)} documents are still not indexed")
            time.sleep(1)

    def ask(self, question: str, group: str) -> Reply:
        body = {"question": question, "collection_id": self.collections[group]}
        answer = call("POST", f"{self.url}/v1/answers", self.key, body)
        passages = [{"document": self.names[chunk["document_id"]], "text": chunk["text"]}
                    for chunk in answer.get("retrieved_chunks") or []]
        return Reply(answer["answer"], passages)
