import json
import zipfile

import pytest

from looprag_benchmark import enterprise

IDS = [f"dsid_{n:032x}" for n in range(12)]
QUESTIONS = [
    {"question_id": "qst_1", "question_type": "basic", "question": "Which limit?", "expected_doc_ids": [IDS[3]],
     "gold_answer": "10 MiB", "answer_facts": ["It is 10 MiB."]},
    {"question_id": "qst_2", "question_type": "info_not_found", "question": "Who?", "expected_doc_ids": [],
     "gold_answer": "It is not there.", "answer_facts": []},
]


@pytest.fixture
def built(tmp_path):
    archive = tmp_path / "all.zip"
    with zipfile.ZipFile(archive, "w") as documents:
        documents.writestr("slack/", "")
        for n, identifier in enumerate(IDS):
            documents.writestr(f"slack/{identifier}__note-{n}.txt", f"Note {n}\n\nThe limit is {n} MiB.\n")

    def build(size):
        folder = tmp_path / f"set-{size}"
        enterprise.write_set(archive, QUESTIONS, folder, size)
        return folder

    return build


def test_a_sample_has_the_documents_of_the_questions_and_is_the_same_every_time(built):
    names = [path.name for path in sorted((built(5) / "files").iterdir())]
    assert len(names) == 5
    assert f"en-slack-{IDS[3]}__note-3.txt" in names
    assert enterprise.chosen(IDS, {IDS[3]}, 5) == enterprise.chosen(IDS[::-1], {IDS[3]}, 5)


def test_zero_is_every_document_and_fewer_than_needed_keeps_the_needed_ones(built):
    assert len(list((built(0) / "files").iterdir())) == len(IDS)
    assert enterprise.chosen(IDS, {IDS[3]}, 1) == [IDS[3]]


def test_a_question_whose_document_is_missing_stops_the_run():
    with pytest.raises(SystemExit):
        enterprise.chosen(IDS[:2], {IDS[3]}, 0)


def test_the_script_that_scores_gets_the_documents_in_its_own_form(built):
    document = json.loads((built(5) / "sources" / "slack" / f"{IDS[3]}.json").read_text())
    assert document == {"dataset_doc_uuid": IDS[3], "title": "Note 3", "content": "The limit is 3 MiB."}


def name(n):
    return f"en-slack-{IDS[n]}__note-{n}.txt"


@pytest.mark.parametrize(("cited", "documents", "says"), [
    # Three documents were given to the model, and the answer cites one of them, twice.
    ({"cited": [name(4), name(4)]}, [IDS[4]], "Cited: 0.0%. Given to the model: 100.0%."),
    ({"cited": []}, [], "Cited: 0.0%. Given to the model: 100.0%."),
    # A run saved before the citations were, or a system that does not say what it cites.
    ({}, [IDS[3], IDS[4], IDS[5]], "Given to the model: 100.0%. The answers do not say what they cite"),
])
def test_an_answer_has_the_documents_that_it_cites(built, tmp_path, cited, documents, says):
    passages = [{"document": name(n), "text": "x"} for n in (3, 4, 3, 5)]
    records = [{"id": "qst_1", "round": 1, "answer": "10", "passages": passages, **cited},
               {"id": "qst_1", "round": 2, "answer": "11", "passages": []}]
    folder = built(5)
    enterprise.write_answers(folder, records, tmp_path)
    lines = [json.loads(line) for line in (tmp_path / "enterprise-answers.jsonl").read_text().splitlines()]
    assert lines == [{"question_id": "qst_1", "answer": "10", "document_ids": documents}]
    assert len((folder / "asked.jsonl").read_text().splitlines()) == 1
    assert says in enterprise.shares_of_documents(folder, tmp_path)


@pytest.mark.parametrize(("spent", "completed", "whole"), [(0.1, 1, True), (0.5, 1, False), (0.1, 0, False)])
def test_a_run_that_ended_early_has_no_valid_scores(tmp_path, spent, completed, whole):
    row = {"average_correctness_pct": 100.0, "average_completeness_pct": 50.0, "average_recall_pct": 100.0,
           "combined_correctness_completeness_score": 50.0, "average_invalid_extra_docs": 0.0}
    (tmp_path / "size.json").write_text('{"documents": 5, "documents_in_all": 12, "questions": 2}')
    (tmp_path / "enterprise-answers.jsonl").write_text('{"question_id": "qst_1", "document_ids": []}\n')
    (tmp_path / "enterprise-given.json").write_text('{"cites": true, "documents": {"qst_1": []}}')
    (tmp_path / "asked.jsonl").write_text(json.dumps(QUESTIONS[0]) + "\n")
    (tmp_path / "spent.json").write_text(json.dumps({"judge": {"dollars": spent}}))
    (tmp_path / "enterprise-results.json").write_text(json.dumps({
        "aggregate_stats": {**row, "completed_questions": completed},
        "question_type_stats": {"basic": {**row, "count": 1}}}))
    text, valid = enterprise.report(tmp_path, tmp_path, "gpt-5.6-luna", False, 0.5)
    assert valid is whole
    assert "Not comparable with the leaderboard: 5 of 12 documents" in text


def test_only_the_whole_set_with_the_judge_of_its_authors_is_comparable():
    size = {"documents": 12, "documents_in_all": 12, "questions": 2}
    assert enterprise.differences(size, 2, "gpt-5.4", True) == []
    assert len(enterprise.differences({**size, "documents": 5}, 1, "gpt-5.6-luna", False)) == 4
