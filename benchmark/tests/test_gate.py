import json
from dataclasses import asdict

import pytest

from looprag_benchmark import gate
from looprag_benchmark.world import HALVES, build_world

QUESTIONS = [
    {"id": "en-tuning-fact-00", "kind": "fact", "must_say": [["39"]], "documents": ["en-a"]},
    {"id": "en-tuning-fact-01", "kind": "fact", "must_say": [["65"]], "documents": ["en-b"]},
    {"id": "pt-tuning-none-00", "kind": "none", "must_say": [], "documents": []},
]
GOOD = [
    {"id": "en-tuning-fact-00", "answer": "39 cars. [abc1234]", "passages": [{"document": "en-a.md"}]},
    {"id": "en-tuning-fact-01", "answer": "65 cars. [abc1235]", "passages": [{"document": "en-b.md"}]},
    {"id": "pt-tuning-none-00", "answer": "Não consigo responder com base nos documentos.", "passages": []},
]


def run(tmp_path, records, questions=QUESTIONS, limits=None):
    (tmp_path / "questions.json").write_text(json.dumps(questions))
    (tmp_path / "answers.jsonl").write_text("".join(json.dumps(record) + "\n" for record in records))
    (tmp_path / "limits.json").write_text(json.dumps(
        limits or {"states_the_fact": 0.9, "documents_found": 0.9, "refused_without_an_answer": 0.9}))
    return gate.main([str(tmp_path), str(tmp_path / "answers.jsonl"), str(tmp_path / "limits.json")])


def test_passes_at_the_limit(tmp_path):
    ones = {"states_the_fact": 1, "documents_found": 1, "refused_without_an_answer": 1}
    assert run(tmp_path, GOOD, limits=ones) == 0


@pytest.mark.parametrize(("position", "change", "measure"), [
    (0, {"answer": "65 cars."}, "states_the_fact"),
    (1, {"passages": [{"document": "en-a.md"}]}, "documents_found"),
    (2, {"answer": "São 65 carros."}, "refused_without_an_answer"),
])
def test_fails_and_names_the_measure_that_dropped(tmp_path, capsys, position, change, measure):
    records = [record | change if i == position else record for i, record in enumerate(GOOD)]
    assert run(tmp_path, records) == 1
    assert f"{measure} dropped" in capsys.readouterr().out


def test_fails_when_a_question_was_not_asked(tmp_path):
    assert run(tmp_path, GOOD[1:]) == 1


@pytest.mark.parametrize("half", [half for half in HALVES if half != "tuning"])
def test_reads_only_the_tuning_half(tmp_path, half):
    question = asdict(build_world("en", half).questions[0])
    with pytest.raises(SystemExit, match="only the tuning half"):
        run(tmp_path, [GOOD[0] | {"id": question["id"]}], questions=[question])
