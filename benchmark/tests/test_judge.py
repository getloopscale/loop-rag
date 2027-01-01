import asyncio

import pytest

pytest.importorskip("ragas", reason="the judge group is not installed")

from looprag_benchmark import judge  # noqa: E402

QUESTION = {"id": "q", "text": "How many?", "answer": "74 euros", "kind": "fact", "documents": ["en-a", "en-b"]}
PASSAGES = [{"document": "en-a.md", "text": "It is 74 euros."}, {"document": "en-a.md", "text": "More."},
            {"document": "en-c.pdf", "text": "Other."}]


class Model:
    """Answers with what the test says, by the type that is asked for."""

    def __init__(self, outcome, given="74 euros"):
        self.outcome, self.given, self.asked = outcome, given, []

    async def agenerate(self, prompt, kind):
        self.asked.append(kind.__name__)
        return judge.Outcome(given=self.given, reason="r", outcome=self.outcome)


def judged(model, question, answer, passages=PASSAGES):
    record = {"id": "q", "round": 1, "answer": answer, "passages": passages}
    return asyncio.run(judge.judge_one(model, question, record, with_noise=False))


def test_documents_are_counted_once_however_many_passages_they_give():
    verdict = judged(Model("refused"), QUESTION, "I do not know.")
    assert (verdict["context_recall"], verdict["context_precision"]) == (0.5, 0.5)


def test_a_refusal_has_no_claims_to_support():
    model = Model("refused")
    assert "faithfulness" not in judged(model, QUESTION, "I do not know.")
    assert model.asked == ["Outcome"]


def test_a_right_refusal_is_a_refusal():
    unanswerable = {**QUESTION, "kind": "none", "answer": "", "documents": []}
    assert judged(Model("correct"), unanswerable, "I do not know.")["outcome"] == "refused"


def test_an_answer_that_gives_no_value_is_a_refusal_when_the_documents_have_one():
    # The judge saw the reference and called these wrong, though its own reason said that they refuse.
    model = Model("wrong", given=" ")
    assert judged(model, QUESTION, "The guide does not say how many.")["outcome"] == "refused"
    assert model.asked == ["Outcome"]


def test_an_answer_that_gives_another_value_stays_wrong():
    assert judged(Model("wrong", given="12 euros"), QUESTION, "12 euros", passages=[])["outcome"] == "wrong"


def test_an_empty_answer_is_wrong_and_costs_nothing():
    model = Model("correct")
    assert judged(model, QUESTION, "  ")["outcome"] == "wrong"
    assert model.asked == []


def test_an_answer_without_passages_is_not_supported():
    assert judged(Model("correct"), QUESTION, "74 euros", passages=[])["faithfulness"] == 0.0


def test_a_question_without_an_answer_has_no_context_scores():
    verdict = judged(Model("refused"), {**QUESTION, "kind": "none", "answer": "", "documents": []}, "I do not know.")
    assert "context_recall" not in verdict


@pytest.mark.parametrize(("written", "judged"), [
    ("It is 74 euros. [abc1234]", "It is 74 euros."),
    ("It is 74 euros [1][2], or more 【3】.", "It is 74 euros, or more."),
    ("It is 74 euros (Source: d6268dcd_AcxdB_1_0; d6268dcd_Bcx_1_0).", "It is 74 euros."),
    ("São 74 euros. (Fonte da ocorrência: xn0I30_1_0)", "São 74 euros."),
    ("Son 74 euros. (Fuente: a_1_0)", "Son 74 euros."),
    ("It is 74 euros. (incident 1: Source: a_1_0; incident 2: Source: b_1_0)", "It is 74 euros."),
    ("It is 74 euros. [[1]](http://a/b)\n\n### References\n\n- [1] guide.html", "It is 74 euros."),
    ("It is 74 euros (with a receipt).", "It is 74 euros (with a receipt)."),
])
def test_the_marks_of_the_sources_are_not_claims(written, judged):
    assert judge.without_sources(written) == judged


def test_a_claim_is_checked_next_to_the_question_it_answers():
    from ragas.metrics.collections.faithfulness.util import (
        NLIStatementOutput,
        StatementFaithfulnessAnswer,
        StatementGeneratorOutput,
    )

    prompts = []

    class Reader:
        async def agenerate(self, prompt, kind):
            prompts.append(prompt)
            if kind is StatementGeneratorOutput:
                return StatementGeneratorOutput(statements=["It is 74 euros."])
            claim = StatementFaithfulnessAnswer(statement="It is 74 euros.", reason="not for grade C", verdict=0)
            return NLIStatementOutput(statements=[claim])

    # RAGAS takes only its own kind of model when the metric is made, and any other one after that.
    support = judge.Support(llm=judge.llm_factory("none", client=judge.AsyncOpenAI(api_key="none")))
    support.llm = Reader()
    score = asyncio.run(support.ascore("How much for grade A?", "74 euros", ["Grade A: 74 euros.", "Other."]))

    assert score.value == 0
    assert "How much for grade A?" in prompts[-1]
    assert "Grade A: 74 euros." in prompts[-1]
    assert support.refused == [{"claim": "It is 74 euros.", "reason": "not for grade C"}]


def test_a_run_that_stopped_is_completed_without_judging_again(tmp_path, monkeypatch):
    output = tmp_path / "verdicts.jsonl"
    output.write_text('{"id": "a", "round": 1, "outcome": "correct"}\n{"id": "a", "round": 2, "error": "402"}\n')
    asked = []

    async def judge_one(_, question, record, with_noise):
        asked.append(record["round"])
        return {"id": question["id"], "round": record["round"], "outcome": "wrong"}

    monkeypatch.setattr(judge, "the_judge", lambda: None)
    monkeypatch.setattr(judge, "judge_one", judge_one)
    records = [{"id": "a", "round": number} for number in (1, 2, 3)]
    questions = {"a": {"id": "a", "kind": "fact"}}
    verdicts = asyncio.run(judge.judge_all(questions, records, 0, judge.verdicts_in(output)))
    assert asked == [2, 3]
    assert [verdict["outcome"] for verdict in verdicts] == ["correct", "wrong", "wrong"]


def test_only_the_second_noise_shows_the_question_to_the_judge():
    from ragas.metrics.collections.noise_sensitivity.util import (
        StatementFaithfulnessAnswer,
        StatementFaithfulnessOutput,
        StatementGeneratorOutput,
    )

    prompts = []

    class Reader:
        async def agenerate(self, prompt, kind):
            if kind is StatementGeneratorOutput:
                return StatementGeneratorOutput(statements=["At Aldwick Bay it is 74 euros."])
            prompts.append(prompt)
            claim = StatementFaithfulnessAnswer(statement="At Aldwick Bay it is 74 euros.", reason="r", verdict=1)
            return StatementFaithfulnessOutput(statements=[claim])

    client = judge.llm_factory("none", client=judge.AsyncOpenAI(api_key="none"))
    question = {"text": "How much is it at Aldwick Bay today?", "answer": "74 euros"}
    shown = {}
    for name, metric in judge.NOISE.items():
        measure = metric(llm=client)
        measure.llm = Reader()
        prompts.clear()
        asyncio.run(measure.ascore(question["text"], "74 euros", question["answer"], ["It is 74 euros."]))
        shown[name] = [question["text"] in prompt for prompt in prompts]
    # The reference and the answer against the passage, and the answer against the reference.
    assert shown == {"noise_sensitivity": [False] * 3, "noise_in_question": [True] * 3}


def test_an_earlier_verdict_gets_only_the_noise_that_it_does_not_have(monkeypatch):
    asked = []

    async def noise_of(_, name, *__):
        asked.append(name)
        return 0.25

    monkeypatch.setattr(judge, "the_judge", lambda: None)
    monkeypatch.setattr(judge, "noise_of", noise_of)
    records = [{"id": "q", "round": number, "answer": "74 euros", "passages": PASSAGES} for number in (1, 2)]
    kept = {("q", 1): {"id": "q", "round": 1, "outcome": "correct", "noise_sensitivity": 1.0},
            ("q", 2): {"id": "q", "round": 2, "outcome": "correct"}}
    verdicts = asyncio.run(judge.judge_all({"q": QUESTION}, records, 1, kept))
    assert verdicts == [kept["q", 1] | {"noise_in_question": 0.25}, kept["q", 2]]
    assert asked == ["noise_in_question"]


@pytest.mark.parametrize("failures, outcome, asked", [(1, "correct", 2), (9, None, 3)])
def test_a_verdict_that_did_not_come_is_asked_for_again_and_not_forever(monkeypatch, failures, outcome, asked):
    calls = []

    async def judge_one(_llm, _question, record, _with_noise):
        calls.append(record["id"])
        if len(calls) <= failures:
            raise RuntimeError("the output is incomplete")
        return {"id": record["id"], "round": record["round"], "outcome": "correct"}

    monkeypatch.setattr(judge, "the_judge", lambda: None)
    monkeypatch.setattr(judge, "judge_one", judge_one)
    [verdict] = asyncio.run(judge.judge_all({"q": {"id": "q", "kind": "one"}}, [{"id": "q", "round": 1}], 0, {}))
    assert (verdict.get("outcome"), len(calls)) == (outcome, asked)
    assert ("error" in verdict) == (outcome is None)
