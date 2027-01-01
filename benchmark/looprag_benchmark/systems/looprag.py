"""LoopRag as docker-compose.yaml starts it, with the defaults of `POST /v1/answers`."""

import json
import os
import sys
import time
from pathlib import Path

from ..stages import DEPTHS, SEARCHES, stem
from .base import Refused, Reply, call

#: How many seconds without one more file ready mean that the indexing stopped.
STALLED = 900


class LoopRag:
    def __init__(self) -> None:
        self.url = os.environ.get("LOOPRAG_URL", "http://127.0.0.1:8787")
        bootstrap = os.environ["LOOPRAG_ADMIN_BOOTSTRAP_TOKEN"]
        self.key = call("POST", f"{self.url}/v1/admin/keys", bootstrap, {
            "name": "benchmark", "workspace_id": "benchmark", "scopes": ["rag:read", "rag:write"]})["raw_key"]
        self.collections: dict[str, str] = {}
        self.names: dict[str, str] = {}

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        collection = call("POST", f"{self.url}/v1/collections", self.key, {"name": group})["id"]
        self.collections[group] = collection
        waiting, refused = {}, {}
        # What a source knows about a file and its text does not say. Only the set of history.py has it.
        known = files[0].parent.with_name("metadata.json") if files else None
        metadata = json.loads(known.read_text()) if known and known.exists() else {}
        for file in files:
            fields = {"collection_id": collection}
            if file.name in metadata:
                fields["metadata"] = json.dumps(metadata[file.name])
            try:
                stored = call("POST", f"{self.url}/v1/documents", self.key, file=file, fields=fields)
            except Refused as reason:
                refused[file.name] = str(reason)
            else:
                waiting[stored["id"]] = file.name
        self.names |= waiting
        for position, (identifier, name) in enumerate(waiting.items()):
            # The files are indexed in this order, so each one is ready soon after the one before it.
            deadline = time.monotonic() + STALLED
            while (status := call("GET", f"{self.url}/v1/documents/{identifier}", self.key)["status"]) != "ready":
                if status == "failed":
                    refused[name] = "the indexing failed"
                    break
                if time.monotonic() > deadline:
                    raise TimeoutError(f"{name} is still {status}, {STALLED} seconds after {position} of "
                                       f"{len(waiting)} files were ready")
                time.sleep(1)
        print(f"{group}: {len(waiting)} files indexed", file=sys.stderr, flush=True)
        return refused

    def ask(self, question: str, group: str) -> Reply:
        body = {"question": question, "collection_id": self.collections[group]}
        answer = call("POST", f"{self.url}/v1/answers", self.key, body)
        passages = [{"document": self.names[chunk["document_id"]], "text": as_the_model_read(chunk)}
                    for chunk in answer.get("retrieved_chunks") or []]
        cited = list(dict.fromkeys(self.names[one["document_id"]] for one in answer["citations"]))
        return Reply(answer["answer"], passages, cited)

    def ranks(self, question: str, group: str) -> dict[str, list[str]]:
        """The document of each passage that a search returns, best first."""
        found = {}
        for search in SEARCHES:
            body = {"query": question, "strategy": search, "top_k": max(DEPTHS),
                    "collection_id": self.collections[group]}
            results = call("POST", f"{self.url}/v1/retrievals", self.key, body)["results"]
            found[search] = [stem(self.names[passage["document_id"]]) for passage in results]
        return found


def as_the_model_read(chunk: dict) -> str:
    """The model gets the headings above a passage and where its document comes from, so the judge gets them as well."""
    known = chunk.get("document_metadata") or {}
    changed, written = known.get("source_modified_at"), known.get("source_created_at")
    origin = [f"from {known['source_path']}" if known.get("source_path") else "",
              f"by {known['source_author']}" if known.get("source_author") else "",
              f"last changed on {changed[:10]}" if changed else f"written on {written[:10]}" if written else ""]
    source = "; ".join(filter(None, origin))
    above = [source[:1].upper() + source[1:], " > ".join(chunk["metadata"].get("headingPath") or [])]
    return "\n\n".join([*filter(None, above), chunk["text"]])
