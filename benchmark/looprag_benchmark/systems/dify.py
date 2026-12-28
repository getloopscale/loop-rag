"""Dify by its API: a chat app with a knowledge base for each language, and the defaults of its pages."""

import base64
import json
import time
from pathlib import Path

from .base import Refused, Reply, call, log_in

URL = "http://127.0.0.1"
EMAIL, PASSWORD = "benchmark@example.com", "Benchmark1234"
OPENAI = "langgenius/openai/openai"
#: marketplace.dify.ai/api/v1/plugins/langgenius/openai, 2026-12-28.
PLUGIN = "langgenius/openai:1.3.0@0104077dc29a3f6547dd53763c7817da71fcafda6f8ae2b5b404fbf21f7a2792"
#: The settings of a new chat app. JSON is YAML too.
APP = {
    "app": {"mode": "chat", "name": "benchmark", "icon": "x", "icon_background": "#FFFFFF", "description": ""},
    "kind": "app", "version": "0.7.0",
    "model_config": {
        "model": {"provider": OPENAI, "name": "gpt-6-luna", "mode": "chat", "completion_params": {}},
        "pre_prompt": "", "prompt_type": "simple", "user_input_form": [], "retriever_resource": {"enabled": True},
        "agent_mode": {"enabled": False, "tools": []},
        "dataset_configs": {"retrieval_model": "multiple", "top_k": 4, "score_threshold_enabled": False,
                            "reranking_enabled": False}}}


class Dify:
    def __init__(self) -> None:
        self.apps: dict[str, str] = {}
        self.headers: dict[str, str] = {}
        while self.console("GET", "/setup")["step"] != "finished":
            self.console("POST", "/setup", {"email": EMAIL, "name": "benchmark", "password": PASSWORD})
        password = base64.b64encode(PASSWORD.encode()).decode()
        cookies = log_in(f"{URL}/console/api/login", {"email": EMAIL, "password": password, "remember_me": True})
        token = next(value for name, value in cookies.items() if name.endswith("csrf_token"))
        self.headers = {"cookie": "; ".join(f"{name}={value}" for name, value in cookies.items()),
                        "x-csrf-token": token}
        self.install_plugin()
        self.console("POST", f"/workspaces/current/model-providers/{OPENAI}/credentials", {
            "name": "proxy", "credentials": {
                "openai_api_key": "the-proxy-has-the-key", "openai_api_base": "http://host.docker.internal:8090/dify/v1",
                "validate_model": "gpt-6-luna", "api_protocol": "responses"}})
        self.console("POST", "/workspaces/current/default-model", {"model_settings": [
            {"model_type": "llm", "provider": OPENAI, "model": "gpt-6-luna"},
            {"model_type": "text-embedding", "provider": OPENAI, "model": "text-embedding-3-small"}]})
        self.key = self.console("POST", "/datasets/api-keys", {})["token"]

    def console(self, method: str, path: str, body: dict | None = None) -> dict:
        return call(method, f"{URL}/console/api{path}", "none", body, headers=self.headers)

    def install_plugin(self) -> None:
        plugin = "/workspaces/current/plugin"
        task = self.console("POST", f"{plugin}/install/marketplace", {"plugin_unique_identifiers": [PLUGIN]})["task_id"]
        deadline = time.monotonic() + 900
        while (state := self.console("GET", f"{plugin}/tasks/{task}")["task"])["status"] != "success":
            if state["status"] == "failed" or time.monotonic() > deadline:
                raise RuntimeError(f"the OpenAI plugin was not installed: {state}")
            time.sleep(3)

    def prepare(self, files: list[Path], group: str) -> dict[str, str]:
        base = f"{URL}/v1/datasets"
        dataset = call("POST", base, self.key, {
            "name": group, "indexing_technique": "high_quality", "permission": "all_team_members",
            "embedding_model": "text-embedding-3-small", "embedding_model_provider": OPENAI})["id"]
        refused, waiting = {}, {}
        settings = json.dumps({"indexing_technique": "high_quality", "process_rule": {"mode": "automatic"}})
        for file in files:
            try:
                waiting[file.name] = call("POST", f"{base}/{dataset}/document/create-by-file", self.key, file=file,
                                          fields={"data": settings})["batch"]
            except Refused as reason:
                refused[file.name] = str(reason)
        deadline = time.monotonic() + 1800
        for name, batch in waiting.items():
            while True:
                state = call("GET", f"{base}/{dataset}/documents/{batch}/indexing-status", self.key)["data"][0]
                if state["indexing_status"] == "error":
                    refused[name] = str(state.get("error"))[:300]
                if state["indexing_status"] in ("completed", "error"):
                    break
                if time.monotonic() > deadline:
                    raise TimeoutError(f"{name} is still {state['indexing_status']}")
                time.sleep(1)
            if state["indexing_status"] == "completed" and not state.get("total_segments"):
                refused[name] = "stored without any text"
        self.apps[group] = self.create_app(dataset)
        return refused

    def create_app(self, dataset: str) -> str:
        app = json.loads(json.dumps(APP))
        app["model_config"]["dataset_configs"]["datasets"] = {
            "strategy": "router", "datasets": [{"dataset": {"enabled": True, "id": dataset}}]}
        made = self.console("POST", "/apps/imports", {"mode": "yaml-content", "yaml_content": json.dumps(app)})
        if made["status"] == "pending":
            made = self.console("POST", f"/apps/imports/{made['id']}/confirm", {})
        if not made.get("app_id"):
            raise RuntimeError(f"the app was not created: {made}")
        return self.console("POST", f"/apps/{made['app_id']}/api-keys", {})["token"]

    def ask(self, question: str, group: str) -> Reply:
        body = {"inputs": {}, "query": question, "response_mode": "blocking", "user": "benchmark"}
        answer = call("POST", f"{URL}/v1/chat-messages", self.apps[group], body)
        found = (answer.get("metadata") or {}).get("retriever_resources") or []
        return Reply(answer["answer"], [{"document": one["document_name"], "text": one["content"]} for one in found])
