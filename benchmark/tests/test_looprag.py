import pytest

from looprag_benchmark.systems import looprag


def test_an_indexing_that_stops_ends_the_run_and_says_where(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOPRAG_ADMIN_BOOTSTRAP_TOKEN", "x")
    seconds = iter(range(0, 1_000_000, 60))
    monkeypatch.setattr(looprag.time, "monotonic", lambda: next(seconds))
    monkeypatch.setattr(looprag.time, "sleep", lambda _: None)

    def call(method, url, key, body=None, file=None, fields=None):
        if url.endswith("/admin/keys"):
            return {"raw_key": "key"}
        if method == "GET":
            return {"status": "ready" if url.endswith("en-1.md") else "embedding"}
        return {"id": file.name if file else "collection"}

    monkeypatch.setattr(looprag, "call", call)
    files = [tmp_path / "files" / name for name in ("en-1.md", "en-2.md")]
    with pytest.raises(TimeoutError, match="en-2.md is still embedding, 900 seconds after 1 of 2 files were ready"):
        looprag.LoopRag().prepare(files, "en")
