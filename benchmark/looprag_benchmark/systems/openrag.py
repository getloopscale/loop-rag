"""OpenRAG by its REST API, with its default agent. It has no collections, so a question names the files."""

import time
from pathlib import Path

from .base import Refused, Reply, call

URL = "http://127.0.0.1:3000/api"
PROXY = "http://host.docker.internal:8090/openrag/v1"


class OpenRag:
    def __init__(self) -> None:
        self.files: dict[str, list[str]] = {}
        self.key: str | None = None
        # Its `openai` provider checks the key at api.openai.com whatever the address is, and this one does not.
        self.request("POST", "/onboarding", {
            "llm_provider": "hosted_vllm", "llm_model": "gpt-6-luna",
            "embedding_provider": "hosted_vllm", "embedding_model": "text-embedding-3-small",
            "provider_credentials": {"hosted_vllm": {"api_key": "the-proxy-has-the-key", "api_base": PROXY}}})
        self.key = self.request("POST", "/keys", {"name": "benchmark"})["api_key"]

    def request(self, method: str, path: str, body: dict | None = None) -> dict:
        return call(method, URL + path, self.key, body)

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        refused, waiting = {}, {}
        # OCR is off by default, and the scans need it.
        self.request("POST", "/settings", {"ocr": True, "ocr_languages": sorted({group, "en"})})
        for file in files:
            try:
                waiting[file.name] = call("POST", f"{URL}/v1/documents/ingest", self.key, file=file,
                                          fields={"replace_duplicates": "true"})["task_id"]
            except Refused as reason:
                refused[file.name] = str(reason)
        deadline = time.monotonic() + 3600
        for name, task in waiting.items():
            while (state := self.request("GET", f"/v1/tasks/{task}/enhanced"))["status"] in ("pending", "running"):
                if time.monotonic() > deadline:
                    raise TimeoutError(f"{name} is still {state['status']}")
                time.sleep(3)
            if not state.get("successful_files"):
                errors = [str(one.get("error")) for one in (state.get("files") or {}).values()]
                refused[name] = (errors or [state["status"]])[0][:300]
        self.files[group] = [file.name for file in files]
        return refused

    def ask(self, question: str, group: str) -> Reply:
        answer = self.request("POST", "/v1/chat", {
            "message": question, "stream": False, "limit": 10, "filters": {"data_sources": self.files[group]}})
        passages = [{"document": one["filename"], "text": one["text"]}
                    for one in answer.get("sources") or [] if one.get("text")]
        return Reply(answer["response"], passages)
