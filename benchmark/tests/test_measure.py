import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from looprag_benchmark.measure import measure
from looprag_benchmark.systems.base import Reply, call


class Fragile:
    """Takes no PDF, and fails on one question."""

    def prepare(self, files, group):
        return {file.name: "no text" for file in files if file.suffix == ".pdf"}

    def ask(self, question, group):
        if question == "bad":
            raise TimeoutError("too slow")
        return Reply("74", [{"document": "en-a.md", "text": "74"}])


def test_a_refused_file_and_a_failed_question_are_counted_and_do_not_stop_the_run(tmp_path):
    (tmp_path / "files").mkdir()
    for name in ("en-a.md", "en-b.pdf"):
        (tmp_path / "files" / name).write_text("x")
    questions = [{"id": text, "language": "en", "kind": "fact", "text": text} for text in ("good", "bad")]
    (tmp_path / "questions.json").write_text(json.dumps(questions))
    result = measure(Fragile(), tmp_path, tmp_path / "answers.jsonl", rounds=2, per_kind=None)
    assert (result["files_refused"], result["reasons"], result["failures"]) == (1, ["no text"], 2)
    records = [json.loads(line) for line in (tmp_path / "answers.jsonl").read_text().splitlines()]
    assert [(r["id"], r["round"], r["answer"]) for r in records] == [
        ("good", 1, "74"), ("bad", 1, ""), ("good", 2, "74"), ("bad", 2, "")]


def test_a_busy_system_is_asked_again():
    answers = [429, 429, 200]

    class Busy(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(answers.pop(0))
            self.send_header("retry-after", "0")
            self.end_headers()
            self.wfile.write(b'{"ok": true}')

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Busy)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        assert call("GET", f"http://127.0.0.1:{server.server_address[1]}", "key") == {"ok": True}
    finally:
        server.shutdown()
        server.server_close()
    assert answers == []


def test_what_each_search_finds_is_kept_beside_the_answers(tmp_path):
    class Searching(Fragile):
        def ranks(self, question, group):
            return {"vector": [f"{group}-{question}"]}

    (tmp_path / "files").mkdir()
    (tmp_path / "questions.json").write_text(
        json.dumps([{"id": "a", "language": "en", "group": "tax", "kind": "law", "text": "good"}]))
    measure(Searching(), tmp_path, tmp_path / "answers.jsonl", rounds=1, per_kind=None, with_ranks=True)
    assert json.loads((tmp_path / "ranks.jsonl").read_text()) == {"id": "a", "vector": ["tax-good"]}
    assert len((tmp_path / "answers.jsonl").read_text().splitlines()) == 1

    measure(Searching(), tmp_path, tmp_path / "answers.jsonl", rounds=0, per_kind=None, with_ranks=True)
    assert (tmp_path / "answers.jsonl").read_text() == ""
