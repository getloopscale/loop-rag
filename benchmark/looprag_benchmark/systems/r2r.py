"""R2R by its REST API, with its default search and ingestion."""

import json
import time
from pathlib import Path

from .base import Refused, Reply, call

URL = "http://127.0.0.1:7272/v3"
NO_KEY = "none"


class R2R:
    def __init__(self) -> None:
        self.collections: dict[str, str] = {}
        self.names: dict[str, str] = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        collection = call("POST", f"{URL}/collections", NO_KEY, {"name": group})["results"]["id"]
        self.collections[group] = collection
        refused, waiting = {}, {}
        for file in files:
            fields = {"collection_ids": json.dumps([collection]), "metadata": json.dumps({"title": file.name})}
            try:
                stored = call("POST", f"{URL}/documents", NO_KEY, file=file, fields=fields)["results"]
            except Refused as reason:
                refused[file.name] = str(reason)
            else:
                waiting[stored["document_id"]] = file.name
        self.names |= waiting
        deadline = time.monotonic() + 900
        for identifier, name in waiting.items():
            while (status := self.status(identifier)) != "success":
                if status == "failed":
                    refused[name] = "the ingestion failed"
                    break
                if time.monotonic() > deadline:
                    raise TimeoutError(f"{name} is still {status}")
                time.sleep(1)
        return refused

    def status(self, identifier: str) -> str:
        return call("GET", f"{URL}/documents/{identifier}", NO_KEY)["results"]["ingestion_status"]

    def ask(self, question: str, group: str) -> Reply:
        body = {"query": question, "rag_generation_config": {"stream": False},
                "search_settings": {"filters": {"collection_ids": {"$overlap": [self.collections[group]]}}}}
        results = call("POST", f"{URL}/retrieval/rag", NO_KEY, body)["results"]
        passages = [{"document": self.names[chunk["document_id"]], "text": chunk["text"]}
                    for chunk in results["search_results"].get("chunk_search_results") or []]
        return Reply(results["generated_answer"], passages)
