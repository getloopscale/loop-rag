import pytest

from looprag_benchmark.systems.onyx import Onyx


class Server(Onyx):
    def __init__(self):
        pass

    def request(self, method, path, body=None, file=None):
        return [{"id": 3, "in_code_tool_id": "WebSearchTool"}, {"id": 7, "in_code_tool_id": "SearchTool"}]


@pytest.mark.parametrize(("only", "tools"), [("yes", [7]), ("", None)])
def test_the_web_is_left_out_only_when_the_set_asks_for_it(monkeypatch, only, tools):
    monkeypatch.setenv("ONYX_DOCUMENTS_ONLY", only)
    options = Server().tool_options("en")
    assert options["internal_search_filters"] == {"document_set": ["en"]}
    assert ([entry["tool_id"] for entry in options["allowed"]] if "allowed" in options else None) == tools
