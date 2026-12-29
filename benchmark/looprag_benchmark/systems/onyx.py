"""Onyx by its REST API, with its default assistant and one document set for each language."""

import json
import os
import time
from pathlib import Path

from .base import Refused, Reply, call, log_in

URL = "http://127.0.0.1:8080"
PROXY = "http://host.docker.internal:8090/onyx/v1"
EMAIL, PASSWORD = "benchmark@example.com", "Benchmark-1234"
FINAL = ("success", "completed_with_errors", "failed", "canceled", "interrupted")


class Onyx:
    def __init__(self) -> None:
        self.cookie = {}
        self.request("POST", "/auth/register", {"email": EMAIL, "username": EMAIL, "password": PASSWORD})
        cookies = log_in(f"{URL}/auth/login", {"username": EMAIL, "password": PASSWORD}, as_form=True)
        self.cookie = {"cookie": "; ".join(f"{name}={value}" for name, value in cookies.items())}
        provider = self.request("PUT", "/admin/llm/provider?is_creation=true", {
            "name": "proxy", "provider": "openai", "api_key": "the-proxy-has-the-key", "api_key_changed": True,
            "api_base": PROXY, "is_public": True, "groups": [], "personas": [],
            "model_configurations": [{"name": "gpt-6-luna", "is_enabled": True, "max_input_tokens": 128000,
                                      "supports_image_input": True, "supports_reasoning": True}]})["id"]
        for kind in ("default", "default-vision"):
            self.request("POST", f"/admin/llm/{kind}", {"provider_id": provider, "model_name": "gpt-6-luna"})
        # With `openai` Onyx sends the texts to api.openai.com whatever the address is.
        self.request("PUT", "/admin/embedding/embedding-provider", {
            "provider_type": "openai_compatible", "api_key": "the-proxy-has-the-key", "api_key_changed": True,
            "api_url": PROXY})
        self.request("POST", "/search-settings/set-new-search-settings", {
            "model_name": "text-embedding-3-small", "model_dim": 1536, "normalize": False, "query_prefix": "",
            "passage_prefix": "", "provider_type": "openai_compatible", "index_name": None, "multipass_indexing": False,
            "enable_contextual_rag": False, "switchover_type": "instant"})
        self.wait(lambda: self.request("GET", "/search-settings/get-current-search-settings")["model_name"]
                  == "text-embedding-3-small", "the embedding model", 600)

    def request(self, method: str, path: str, body: dict | None = None, file: Path | None = None):
        return call(method, URL + path, None, body, file, headers=self.cookie, file_field="files")

    def wait(self, ready, what: str, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while not ready():
            if time.monotonic() > deadline:
                raise TimeoutError(f"{what} is not ready")
            time.sleep(5)

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        refused, paths, names = {}, [], []
        for file in files:
            try:
                stored = self.request("POST", "/manage/admin/connector/file/upload", file=file)
            except Refused as reason:
                refused[file.name] = str(reason)
            else:
                paths += stored["file_paths"]
                names += stored["file_names"]
        pair = self.request("POST", "/manage/admin/connector-with-mock-credential", {
            "name": group, "source": "file", "input_type": "load_state", "refresh_freq": None, "prune_freq": None,
            "indexing_start": None, "access_type": "public", "groups": [], "connector_specific_config": {
                "file_locations": paths, "file_names": names, "zip_metadata_file_id": None}})["data"]
        self.request("POST", "/manage/admin/document-set", {
            "name": group, "description": group, "cc_pair_ids": [pair], "is_public": True, "users": [], "groups": [],
            "federated_connectors": []})
        pair_path = f"/manage/admin/cc-pair/{pair}"
        self.wait(lambda: self.request("GET", pair_path).get("last_index_attempt_status") in FINAL, group,
                  2700 + 2 * len(files))
        self.wait(lambda: all(one["is_up_to_date"] for one in self.request("GET", "/manage/document-set")),
                  "the document set", 600)
        for error in self.request("GET", f"{pair_path}/errors?page_num=0&page_size=100").get("items") or []:
            refused[str(error.get("document_id"))] = str(error.get("failure_message"))[:300]
        return refused

    def tool_options(self, group: str) -> dict:
        """Its assistant chooses its tools. When a question does not say that it is about the documents, it answers
        from memory or from the web, so ONYX_DOCUMENTS_ONLY leaves it the search in the documents, and asks for it."""
        options = {"internal_search_filters": {"document_set": [group]}}
        if os.environ.get("ONYX_DOCUMENTS_ONLY") == "yes":
            tools = {tool["in_code_tool_id"]: tool["id"] for tool in self.request("GET", "/tool")}
            entry = {"type": "capability", "tool_id": tools["SearchTool"]}
            options |= {"allowed": [entry], "preferred": entry}
        return options

    def ask(self, question: str, group: str) -> Reply:
        answer = self.request("POST", "/chat/send-chat-message", {
            "message": question, "stream": False, "chat_session_info": {"persona_id": 0}, "include_citations": False,
            "tool_options": self.tool_options(group)})
        if answer.get("error_msg"):
            raise Refused(answer["error_msg"])
        passages = []
        for used in answer.get("tool_calls") or []:
            found = json.loads(used["tool_result"]) if used.get("tool_result", "").startswith("{") else {}
            passages += [{"document": one["title"], "text": one["content"]} for one in found.get("results") or []]
        return Reply(answer["answer"], passages)
