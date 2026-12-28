"""LightRAG by its REST API, in its default mode (`mix`)."""

import time
from pathlib import Path

from .base import Refused, Reply, call

PORTS = {"en": 9621, "pt": 9622, "es": 9623}
NO_KEY = "none"


class LightRag:
    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        url, refused, waiting = f"http://127.0.0.1:{PORTS[group]}", {}, {}
        for file in files:
            try:
                waiting[file.name] = call("POST", f"{url}/documents/upload", NO_KEY, file=file)["track_id"]
            except Refused as reason:
                refused[file.name] = str(reason)
        deadline = time.monotonic() + 2700
        for name, track in waiting.items():
            while True:
                documents = call("GET", f"{url}/documents/track_status/{track}", NO_KEY).get("documents") or []
                states = {document["status"].lower() for document in documents}
                if "failed" in states:
                    refused[name] = str(documents[0].get("error_msg"))[:300]
                if states and states <= {"processed", "failed"}:
                    break
                if time.monotonic() > deadline:
                    raise TimeoutError(f"{name} is still not indexed")
                time.sleep(2)
        return refused

    def ask(self, question: str, group: str) -> Reply:
        body = {"query": question, "stream": False, "include_references": True, "include_chunk_content": True}
        answer = call("POST", f"http://127.0.0.1:{PORTS[group]}/query", NO_KEY, body)
        passages = [{"document": Path(reference["file_path"]).name, "text": text}
                    for reference in answer.get("references") or [] for text in reference.get("content") or []]
        return Reply(answer["response"], passages)
