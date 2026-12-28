import pytest

pytest.importorskip("ragas", reason="the judge group is not installed")

from looprag_benchmark import agreement  # noqa: E402
from looprag_benchmark.world import build_world  # noqa: E402


def test_kappa_of_a_known_table():
    # 20 both yes, 5 and 10 apart, 15 both no: the example of the textbook gives 0.4.
    first = ["yes"] * 25 + ["no"] * 25
    second = ["yes"] * 20 + ["no"] * 5 + ["yes"] * 10 + ["no"] * 15
    assert agreement.kappa(first, second) == pytest.approx(0.4)


def test_a_judge_that_always_says_the_same_does_not_agree():
    assert agreement.kappa(["correct"] * 10, ["correct"] * 7 + ["wrong"] * 3) == 0


def test_the_sample_of_a_language_has_more_than_100_answers_and_errors_made_on_purpose():
    world = build_world("pt", "tuning")
    questions = {q["id"]: q for q in world.as_dict()["questions"]}
    records = [{"id": q["id"], "round": 1, "answer": q["answer"] or "Não sei.",
                "passages": [{"document": "d.md", "text": q["id"]}]} for q in questions.values()]
    chosen = agreement.sample(questions, records, "pt")
    assert len(chosen) == agreement.AS_ANSWERED + agreement.OTHER_VALUE + agreement.OTHER_PASSAGES > 100
    for record in chosen:
        question = questions[record["id"]]
        if record["sample"] == "other value":
            assert not any(agreement.says(record["answer"], spelling) for spelling in question["must_say"][-1])
        if record["sample"] == "other passages":
            assert record["passages"][0]["text"] != record["id"]


def test_one_language_below_the_limit_refuses_the_judge():
    same = {"outcome": "correct", "supported": True}
    other = {"outcome": "wrong", "supported": False}
    rows = [{"language": language, "judge": side, "label": side}
            for language in ("en", "pt", "es") for side in (same, other)]
    assert agreement.report(rows)[1]
    rows[-1] = {"language": "es", "judge": same, "label": other}
    assert not agreement.report(rows)[1]
