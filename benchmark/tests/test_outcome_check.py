import json

import pytest

pytest.importorskip("ragas", reason="the judge group is not installed")

from looprag_benchmark import outcome_check  # noqa: E402
from looprag_benchmark.judge import Outcome  # noqa: E402

ROWS = [{"question": "How many?", "reference": "74", "answer": answer, "label": label}
        for answer, label in (("74", "correct"), ("12", "wrong"), ("It does not say.", "refused"))]


@pytest.mark.parametrize(("refusal_is", "given", "code"), [("refused", "", 0), ("correct", "74", 1)])
def test_it_fails_when_the_judge_does_not_agree(tmp_path, monkeypatch, refusal_is, given, code):
    class Model:
        async def agenerate(self, prompt, kind):
            answer = prompt.split("\nAnswer: ")[1].split("\n")[0]
            says = {"74": ("74", "correct"), "12": ("12", "wrong")}.get(answer, (given, refusal_is))
            return Outcome(given=says[0], reason="r", outcome=says[1])

    monkeypatch.setattr(outcome_check, "the_judge", Model)
    labelled, output = tmp_path / "labelled.json", tmp_path / "out.jsonl"
    labelled.write_text(json.dumps(ROWS))
    assert outcome_check.main([str(labelled), str(output)]) == code
    assert [json.loads(line)["judge"] for line in output.read_text().splitlines()] == ["correct", "wrong", refusal_is]
