import json

import pytest

from looprag_benchmark import compare

QUESTIONS = [{"id": f"q{i}", "language": "en" if i % 2 else "pt", "kind": "none" if i >= 30 else "fact"}
             for i in range(40)]


def verdicts(correct, rounds=(1,), **more):
    rows = []
    for number in rounds:
        for i, question in enumerate(QUESTIONS):
            if question["kind"] == "none":
                rows.append({"id": question["id"], "round": number, "outcome": "refused"})
            else:
                rows.append({"id": question["id"], "round": number, "outcome": "correct" if i < correct else "wrong",
                             "faithfulness": 1.0, "context_recall": 1.0, "context_precision": 0.5} | more)
    return rows


@pytest.fixture
def written(tmp_path):
    (tmp_path / "questions.json").write_text(json.dumps(QUESTIONS))

    def write(name, rows):
        folder = tmp_path / name
        folder.mkdir()
        (folder / "verdicts.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
        (folder / "answers.jsonl").write_text("".join(json.dumps({"seconds": 2.0}) + "\n" for _ in rows))
        (folder / "spent.json").write_text(json.dumps({name: {"dollars": 0.4}, "judge": {"dollars": 9}}))
        return folder

    return write


def rows_of(written, ours, theirs):
    questions = {q["id"]: q for q in QUESTIONS}
    read = [compare.read(written(name, rows), questions, ours=name == "looprag")
            for name, rows in (("looprag", ours), ("other", theirs))]
    return {row["measure"]: row for row in compare.compare(*read, questions) if row["language"] == "all"}


def test_a_large_difference_is_better_and_its_mirror_is_worse(written):
    row = rows_of(written, verdicts(30), verdicts(10))["correct"]
    assert (row["looprag"], row["questions"]) == ("better", 30)
    assert row["difference"] == pytest.approx(20 / 30)
    assert row["low"] < row["difference"] < row["high"]


def test_a_defeat_is_told(written):
    assert rows_of(written, verdicts(10), verdicts(30))["correct"]["looprag"] == "worse"


def test_one_question_of_difference_is_not_a_victory(written):
    assert rows_of(written, verdicts(30), verdicts(29))["correct"]["looprag"] == "no difference shown"


def test_lower_noise_is_better(written):
    rows = rows_of(written, verdicts(30, noise_sensitivity=0.1), verdicts(30, noise_sensitivity=0.4))
    assert rows["noise sensitivity"]["looprag"] == "better"


def test_a_correct_answer_without_support_does_not_count_as_supported(written):
    rows = rows_of(written, verdicts(30, faithfulness=0.5), verdicts(30))
    assert rows["correct"]["difference"] == 0
    assert rows["correct and supported"]["looprag"] == "worse"


def test_rounds_do_not_count_as_more_questions(written):
    assert rows_of(written, verdicts(30, rounds=(1, 2, 3)), verdicts(29))["correct"]["questions"] == 30


@pytest.mark.parametrize("rows", [verdicts(30)[1:], verdicts(30) + verdicts(30)[:1]])
def test_a_result_with_holes_is_refused(written, rows):
    with pytest.raises(SystemExit):
        rows_of(written, verdicts(30), rows)


@pytest.mark.parametrize("asked", ["q0", "q39"])
def test_an_answer_without_a_verdict_helps_looprag_least(written, tmp_path, asked):
    def without(rows):
        return [{"id": asked, "round": 1, "error": "x"} if row["id"] == asked else row for row in rows]

    questions = {q["id"]: q for q in QUESTIONS}
    measure = "correct and supported" if asked == "q0" else "right refusals"
    ours = compare.read(written("ours", without(verdicts(30))), questions, ours=True)
    theirs = compare.read(written("theirs", without(verdicts(30))), questions, ours=False)
    assert ours["measures"][measure][asked] == 0
    assert theirs["measures"][measure][asked] == 1
    assert "| 0 | 1 |" in compare.report([ours, theirs], []).splitlines()[2]


def test_the_report_has_the_cost_of_the_system_without_the_judge(written, tmp_path, capsys):
    folders = [written("looprag", verdicts(30)), written("other", verdicts(10))]
    assert compare.main([str(tmp_path), str(tmp_path / "results.json"), *map(str, folders)]) == 0
    text = capsys.readouterr().out
    assert "| other | 1 | 33.3% | 33.3% | 100.0% |" in text
    assert "| 2.00 | 0.01000 |" in text


def test_a_cost_that_nobody_measured_is_not_told_as_zero(written, tmp_path, capsys):
    folders = [written("looprag", verdicts(30)), written("other", verdicts(10))]
    (folders[1] / "spent.json").write_text(json.dumps({"judge": {"dollars": 9}}))
    compare.main([str(tmp_path), str(tmp_path / "results.json"), *map(str, folders)])
    assert "| 2.00 | not measured |" in capsys.readouterr().out


def test_a_defeat_in_one_language_is_not_hidden_by_the_others(written):
    questions = {q["id"]: q for q in QUESTIONS}
    english = {q["id"] for q in QUESTIONS if q["language"] == "en"}
    ours = [row | ({"outcome": "wrong"} if row["id"] in english else {}) for row in verdicts(30)]
    read = [compare.read(written(name, rows), questions, ours=name == "looprag")
            for name, rows in (("looprag", ours), ("other", verdicts(30)))]
    told = {row["language"]: row["looprag"] for row in compare.compare(*read, questions)
            if row["measure"] == "correct and supported"}
    assert told == {"all": "worse", "en": "worse", "pt": "no difference shown"}
