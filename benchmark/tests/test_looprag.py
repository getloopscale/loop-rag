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


def test_the_judge_reads_where_a_passage_comes_from_as_the_model_did():
    chunk = {"text": "Corvane has 40 parking spaces.", "metadata": {"headingPath": ["Sites", "Corvane"]},
             "document_metadata": {"source_path": "Sites", "source_author": "Ana Hollis",
                                   "source_created_at": "2024-01-02T09:00:00Z",
                                   "source_modified_at": "2024-12-18T09:00:00Z"}}
    assert looprag.as_the_model_read(chunk) == (
        "From Sites; by Ana Hollis; last changed on 2024-12-18\n\nSites > Corvane\n\nCorvane has 40 parking spaces.")
    del chunk["document_metadata"]["source_modified_at"]
    assert looprag.as_the_model_read(chunk).startswith("From Sites; by Ana Hollis; written on 2024-01-02\n\n")
    assert looprag.as_the_model_read({"text": "x", "metadata": {}, "document_metadata": {}}) == "x"
