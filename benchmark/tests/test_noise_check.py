import pytest

pytest.importorskip("ragas", reason="the judge group is not installed")

from looprag_benchmark.noise_check import known_answers  # noqa: E402


def test_each_known_answer_is_in_the_passage_and_only_the_right_one_is_the_reference():
    known = known_answers("tuning")
    assert {row["right_score"] for row in known} == {0, 1}
    for row in known:
        assert (row["answer"] == row["question"]["answer"]) == (row["right_score"] == 0)
        if row["right_score"] == 1:
            assert row["answer"] in row["passage"]
