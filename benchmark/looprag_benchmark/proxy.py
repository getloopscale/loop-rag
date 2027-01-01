"""Stands between the compared systems and OpenAI.

  OPENAI_API_KEY=... python -m looprag_benchmark.proxy <ledger.json> <limit in dollars> [choices.jsonl]

A system calls http://<host>:8090/<system>/v1 with any key. The proxy holds the real one, sets the
model, adds up what each system spends, and refuses every call after the limit. With a third argument it
writes down which documents LoopRag saw and chose for each answer (stages.py).
"""

import json
import os
import sys
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .stages import choice_in

UPSTREAM = "https://api.openai.com/v1"
ANSWER_MODEL = "gpt-6-luna"
EMBEDDING_MODEL = "text-embedding-3-small"
#: The settings of run.sh that give LoopRag another model in a step. Such a run is not a comparison of systems.
MODEL_SETTINGS = ("LOOPRAG_CHOICE_MODEL", "LOOPRAG_ANSWER_MODEL")
#: The evaluation itself may name its models. Every other caller gets the two above.
JUDGE_CALLER = "judge"
#: Dollars per million tokens: input, cached input, output. developers.openai.com/api/docs/pricing, 2026-12-28.
PRICES = {
    "gpt-6-luna": (0.10, 0.01, 0.50),
    "gpt-5.6-luna": (0.20, 0.02, 1.20),
    "gpt-6.1-terra": (1.00, 0.05, 5.00),
    # Read on 2026-12-30. The price of cached input was not, so it counts as new.
    "gpt-6.1-sol": (2.00, 2.00, 10.00),
    # The judge that EnterpriseRAG-Bench was published with. Prompts over 272,000 tokens cost more, and none is.
    "gpt-5.4": (2.50, 0.25, 15.00),
    "text-embedding-3-small": (0.02, 0.02, 0.0),
}
#: Fewer output tokens than this can end the answer before it starts.
ROOM_TO_THINK = 4096
PATHS = ("chat/completions", "embeddings", "responses")


def cost(model: str, usage: dict, tier: str | None = None) -> float:
    paid = usage.get("prompt_tokens", usage.get("input_tokens", 0)) or 0
    output = usage.get("completion_tokens", usage.get("output_tokens", 0)) or 0
    details = usage.get("prompt_tokens_details") or usage.get("input_tokens_details") or {}
    cached = details.get("cached_tokens") or 0
    price = PRICES[model]
    dollars = ((paid - cached) * price[0] + cached * price[1] + output * price[2]) / 1e6
    # The judge can wait, so it uses the slower tier, which costs half.
    return dollars / 2 if tier == "flex" else dollars


def code_of(content: bytes) -> str:
    """The code of an error of the provider, without its message."""
    try:
        error = json.loads(content)["error"]
        return str(error.get("code") or error.get("type") or "unknown")
    except (ValueError, KeyError, TypeError, AttributeError):
        return "unknown"


class Ledger:
    """What each system spent, in a file that survives the proxy."""

    def __init__(self, path: Path, limit: float, choices: Path | None = None):
        self.path, self.limit, self.choices, self.lock = path, limit, choices, threading.Lock()
        self.systems: dict[str, dict] = json.loads(path.read_text()) if path.exists() else {}

    def spent(self) -> float:
        with self.lock:
            return sum(system["dollars"] for system in self.systems.values())

    def add(self, system: str, model: str, usage: dict, tier: str | None = None) -> None:
        with self.lock:
            entry = self.systems.setdefault(system, {"dollars": 0.0, "calls": 0, "without_usage": 0})
            entry["calls"] += 1
            entry["dollars"] += cost(model, usage, tier)
            if model == EMBEDDING_MODEL:
                # Nearly all of it is the indexing, which a customer pays once and not for each answer.
                entry["embedding_dollars"] = entry.get("embedding_dollars", 0.0) + cost(model, usage, tier)
            entry["without_usage"] += not usage
            self.path.write_text(json.dumps(self.systems, indent=1) + "\n")

    def keep_choice(self, body: dict, answer: dict) -> None:
        if self.choices is None or "messages" not in body:
            return
        choice = choice_in(body["messages"], answer["choices"][0]["message"].get("content") or "")
        if choice is not None:
            with self.lock, self.choices.open("a") as lines:
                lines.write(json.dumps(choice, ensure_ascii=False) + "\n")


def prepare(system: str, path: str, body: dict) -> dict:
    """The body to send: the model of the comparison, and the usage asked for."""
    named = system == "looprag" and body.get("model") in [os.environ.get(name) for name in MODEL_SETTINGS]
    if path == "embeddings" and system != JUDGE_CALLER:
        body["model"] = EMBEDDING_MODEL
    elif system != JUDGE_CALLER and not named:
        body["model"] = ANSWER_MODEL
    if body["model"] not in PRICES:
        raise ValueError(f"no price for the model {body['model']}")
    if system != JUDGE_CALLER:
        # The model refuses both. Systems that send them were written for older models.
        body.pop("temperature", None)
        body.pop("top_p", None)
    if path == "chat/completions":
        if "max_tokens" in body:
            body["max_completion_tokens"] = body.pop("max_tokens")
        if system != JUDGE_CALLER and "max_completion_tokens" in body:
            # The model thinks inside this limit.
            body["max_completion_tokens"] = max(body["max_completion_tokens"], ROOM_TO_THINK)
        if body.get("stream"):
            body["stream_options"] = {**(body.get("stream_options") or {}), "include_usage": True}
    return body


def usage_in(line: bytes) -> dict | None:
    """The usage in one line of a stream, when it has one."""
    if not line.startswith(b"data: {"):
        return None
    event = json.loads(line[6:])
    return event.get("usage") or (event.get("response") or {}).get("usage")


def handler(ledger: Ledger, key: str, upstream: str) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def refuse(self, status: int, message: str) -> None:
            self.reply(status, json.dumps({"error": {"message": message, "type": "benchmark_proxy"}}).encode())

        def reply(self, status: int, content: bytes) -> None:
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def do_GET(self) -> None:
            if self.path.endswith("/models"):
                models = [{"id": name, "object": "model"} for name in PRICES]
                self.reply(200, json.dumps({"object": "list", "data": models}).encode())
            else:
                self.reply(200, json.dumps({"dollars": ledger.spent(), "limit": ledger.limit}).encode())

        def do_POST(self) -> None:
            system, _, path = self.path.strip("/").partition("/v1/")
            raw = self.rfile.read(int(self.headers.get("content-length") or 0))
            if path not in PATHS:
                return self.refuse(404, f"the benchmark does not offer {path}")
            # 402 is not retried by the OpenAI clients, so a system stops at once.
            if ledger.spent() >= ledger.limit:
                return self.refuse(402, "the budget of this run is spent")
            try:
                body = prepare(system, path, json.loads(raw))
            except (ValueError, KeyError) as error:
                return self.refuse(400, str(error))
            headers = {"authorization": f"Bearer {key}", "content-type": "application/json"}
            request = urllib.request.Request(f"{upstream}/{path}", json.dumps(body).encode(), headers)
            try:
                with urllib.request.urlopen(request, timeout=300) as response:
                    if body.get("stream"):
                        return self.stream(system, body["model"], response)
                    content = response.read()
            except urllib.error.HTTPError as error:
                content = error.read()
                # The message can name the account, and the log is published with the result.
                print(f"{system}: {error.code} {code_of(content)}", file=sys.stderr, flush=True)
                return self.reply(error.code, content)
            except OSError as error:
                return self.refuse(502, f"the provider did not answer: {type(error).__name__}")
            answer = json.loads(content)
            ledger.add(system, body["model"], answer.get("usage") or {}, answer.get("service_tier"))
            ledger.keep_choice(body, answer)
            self.reply(200, content)

        def stream(self, system: str, model: str, response) -> None:
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.end_headers()
            usage: dict = {}
            try:
                for line in response:
                    usage = usage_in(line) or usage
                    self.wfile.write(line)
                    self.wfile.flush()
            finally:
                ledger.add(system, model, usage)

        def log_message(self, *_) -> None:
            """The requests are in the ledger."""

    return Handler


def serve(ledger: Ledger, key: str, port: int = 8090, upstream: str = UPSTREAM) -> ThreadingHTTPServer:
    return ThreadingHTTPServer(("0.0.0.0", port), handler(ledger, key, upstream))


def main(arguments: list[str]) -> int:
    if len(arguments) not in (2, 3) or not os.environ.get("OPENAI_API_KEY"):
        print(__doc__, file=sys.stderr)
        return 2
    ledger = Ledger(Path(arguments[0]), float(arguments[1]), *map(Path, arguments[2:]))
    serve(ledger, os.environ["OPENAI_API_KEY"]).serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
