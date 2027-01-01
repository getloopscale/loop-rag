import json
import threading
import urllib.error
import urllib.request
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from looprag_benchmark.proxy import ANSWER_MODEL, Ledger, code_of, prepare, serve

USAGE = {"prompt_tokens": 1_000_000, "completion_tokens": 1_000_000}


class Provider(BaseHTTPRequestHandler):
    received: list = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        self.received.append((self.path, self.headers["authorization"], body))
        self.send_response(200)
        self.end_headers()
        if body.get("stream"):
            for event in ({"choices": []}, {"choices": [], "usage": USAGE}):
                self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")
        else:
            self.wfile.write(json.dumps({"usage": USAGE, "service_tier": body.get("service_tier")}).encode())

    def log_message(self, *_):
        pass


@contextmanager
def running(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture
def proxy(tmp_path):
    Provider.received = []
    ledger = Ledger(tmp_path / "ledger.json", 1.0)
    with running(ThreadingHTTPServer(("127.0.0.1", 0), Provider)) as upstream, \
            running(serve(ledger, "real-key", 0, upstream)) as url:
        yield url, ledger


def post(url, body):
    request = urllib.request.Request(url, json.dumps(body).encode(), {"authorization": "Bearer theirs"})
    with urllib.request.urlopen(request) as response:
        return response.read()


def test_every_system_gets_the_same_model_and_never_the_key(proxy):
    url, ledger = proxy
    post(f"{url}/dify/v1/chat/completions", {"model": "gpt-4o", "max_tokens": 5, "temperature": 0.1, "messages": []})
    path, authorization, body = Provider.received[0]
    assert (path, authorization) == ("/chat/completions", "Bearer real-key")
    assert body == {"model": "gpt-6-luna", "max_completion_tokens": 4096, "messages": []}
    assert ledger.systems["dify"]["dollars"] == pytest.approx(0.60)


def test_only_looprag_gets_a_model_that_the_run_names(monkeypatch):
    chat = "chat/completions"
    monkeypatch.setenv("LOOPRAG_ANSWER_MODEL", "gpt-6.1-sol")
    assert prepare("looprag", chat, {"model": "gpt-6.1-sol"})["model"] == "gpt-6.1-sol"
    assert prepare("looprag", chat, {"model": "gpt-5.4"})["model"] == ANSWER_MODEL
    assert prepare("onyx", chat, {"model": "gpt-6.1-sol"})["model"] == ANSWER_MODEL
    monkeypatch.setenv("LOOPRAG_CHOICE_MODEL", "a-model-without-a-price")
    with pytest.raises(ValueError, match="no price"):
        prepare("looprag", chat, {"model": "a-model-without-a-price"})


def test_a_stream_is_counted_too(proxy):
    url, ledger = proxy
    assert b"[DONE]" in post(f"{url}/onyx/v1/chat/completions", {"stream": True, "messages": []})
    assert Provider.received[0][2]["stream_options"] == {"include_usage": True}
    assert ledger.systems["onyx"] == {"dollars": pytest.approx(0.60), "calls": 1, "without_usage": 0}


def test_nothing_reaches_the_provider_after_the_limit(proxy):
    url, ledger = proxy
    for _ in range(2):
        post(f"{url}/r2r/v1/chat/completions", {"messages": []})
    with pytest.raises(urllib.error.HTTPError) as refused:
        post(f"{url}/other/v1/embeddings", {"input": "x"})
    assert refused.value.code == 402
    assert len(Provider.received) == 2


def test_a_model_without_a_price_is_refused(proxy):
    url, _ = proxy
    with pytest.raises(urllib.error.HTTPError) as refused:
        post(f"{url}/judge/v1/chat/completions", {"model": "unknown", "messages": []})
    assert refused.value.code == 400
    assert Provider.received == []


def test_what_was_spent_survives_a_restart(proxy):
    url, ledger = proxy
    post(f"{url}/r2r/v1/chat/completions", {"messages": []})
    assert Ledger(ledger.path, 1.0).spent() == pytest.approx(0.60)


def test_the_slower_tier_costs_half(proxy):
    url, ledger = proxy
    body = {"model": "gpt-5.6-luna", "service_tier": "flex", "messages": []}
    post(f"{url}/judge/v1/chat/completions", body)
    assert ledger.systems["judge"]["dollars"] == pytest.approx(0.70)


def test_the_log_has_the_code_of_an_error_and_not_its_message():
    message = b'{"error": {"message": "The key key_123 of org-456 is over its limit.", "code": "insufficient_quota"}}'
    assert code_of(message) == "insufficient_quota"
    assert code_of(b"<html>org-456</html>") == "unknown"


def test_the_choice_of_passages_is_kept_and_the_text_of_the_documents_is_not(tmp_path):
    ledger = Ledger(tmp_path / "ledger.json", 1.0, tmp_path / "choices.jsonl")
    user = "Passages:\n[abc1234] (news-1.md > One)\nprivate text\n\nQuestion: which?"
    choosing = [{"role": "system", "content": "You choose the evidence for a question."},
                {"role": "user", "content": user}]
    answering = [{"role": "system", "content": "You answer."}, choosing[1]]
    for messages in (choosing, answering):
        ledger.keep_choice({"messages": messages}, {"choices": [{"message": {"content": "USE: [abc1234]"}}]})
    kept = (tmp_path / "choices.jsonl").read_text()
    assert [json.loads(line)["chosen"] for line in kept.splitlines()] == [["news-1"]]
    assert "private text" not in kept


def test_the_price_of_the_embeddings_is_told_apart(tmp_path):
    ledger = Ledger(tmp_path / "spent.json", 1.0)
    ledger.add("looprag", "text-embedding-3-small", {"prompt_tokens": 1_000_000})
    ledger.add("looprag", "gpt-6-luna", {"prompt_tokens": 1_000_000, "completion_tokens": 0})
    assert ledger.systems["looprag"]["embedding_dollars"] == pytest.approx(0.02)
    assert ledger.systems["looprag"]["dollars"] == pytest.approx(0.12)
