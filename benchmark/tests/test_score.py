import pytest

from looprag_benchmark.score import found, says, states_the_fact


@pytest.mark.parametrize(("answer", "spelling", "expected"), [
    ("It costs 74 euros.", "74", True),
    ("It costs 174 euros.", "74", False),
    ("It costs 74.5 euros.", "74", False),
    ("It costs 1,740 euros.", "740", False),
    ("The limit is 74.", "74", True),
    ("O valor é **1.780** euros.", "1.780", True),
    ("Quem dirige é iracema quintela.", "Iracema Quintela", True),
])
def test_a_fact_is_not_a_part_of_another_number(answer, spelling, expected):
    assert says(answer, spelling) is expected


def test_an_answer_has_to_say_every_part():
    question = {"must_say": [["1,884", "1884"], ["26"]]}
    assert states_the_fact(question, "Incident 1884, by 26 hours.")
    assert not states_the_fact(question, "Incident 1884 took longer.")


def test_half_of_the_documents_is_half_found():
    question = {"documents": ["en-a", "en-b"]}
    assert found(question, [{"document": "en-a.md"}, {"document": "en-c.pdf"}]) == 0.5
