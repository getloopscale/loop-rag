import json

import pytest

from looprag_benchmark.verdict import claim, compare, interval, main

QUESTIONS = {f"q{n}": {"id": f"q{n}", "language": "en", "kind": "expert", "cluster": f"c{n // 10}"} for n in range(200)}


def scores(right):
    return {key: float(n < right) for n, key in enumerate(QUESTIONS)}


@pytest.mark.parametrize(("low", "said"), [(0.01, "better"), (0.0, "among the best"), (-0.049, "among the best"),
                                           (-0.05, "not shown")])
def test_the_claim_follows_the_limits_of_the_rule(low, said):
    assert claim(low) == said


def test_questions_of_one_source_do_not_count_as_independent():
    differences = {key: float(int(key[1:]) // 10 % 2) for key in QUESTIONS}
    together = interval(differences, {key: question["cluster"] for key, question in QUESTIONS.items()})
    apart = interval(differences, {key: key for key in QUESTIONS})
    assert together[1] - together[0] > 2 * (apart[1] - apart[0])


def test_the_result_is_against_the_best_competitor_and_never_against_a_control():
    result = compare(QUESTIONS, {"looprag": scores(150), "weak": scores(20), "strong": scores(190),
                                 "bm25": scores(200)})
    assert (result["best_competitor"], result["result"]) == ("strong", "not shown")


def test_an_answer_without_a_verdict_never_helps_looprag(tmp_path):
    folders = [tmp_path / name for name in ("looprag", "onyx")]
    asked = [QUESTIONS["q0"], QUESTIONS["q10"]]
    for folder in folders:
        folder.mkdir()
        (folder / "questions.json").write_text(json.dumps(asked))
        lines = [json.dumps({"id": question["id"], "error": "402"}) + "\n" for question in asked]
        (folder / "verdicts.jsonl").write_text("".join(lines))
    assert main([str(tmp_path / "result.json"), *map(str, folders)]) == 0
    assert json.loads((tmp_path / "result.json").read_text())["right"] == {"looprag": 0.0, "onyx": 1.0}
