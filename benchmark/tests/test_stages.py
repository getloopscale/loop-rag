import json

import pytest

from looprag_benchmark.stages import CHOOSER, choice_in, difference, questions_in, report, stages_of

PROMPT = ("Passages:\n[abc1234] (news-0001.md > One > Part)\nfirst text\n\n[abc1235] (finance-V-2008-page_17 > Visa)\n"
          "see [zzz9999] (not a passage)\n\nSEARCH already made: more\nQuestion: which one?")


def messages(system=CHOOSER, user=PROMPT):
    return [{"role": "system", "content": f"{system} And more."}, {"role": "user", "content": user}]


def test_the_choice_tells_what_the_model_saw_and_what_it_chose():
    found = choice_in(messages(), "USE: [abc1235], ffff000\nSEARCH: visa 2008")
    assert found == {"question": "which one?", "first": False, "seen": ["news-0001", "finance-V-2008-page_17"],
                     "chosen": ["finance-V-2008-page_17"], "searches": 1}


def test_a_call_that_writes_the_answer_is_not_a_choice():
    assert choice_in(messages(system="You answer."), "text") is None


def write(path, rows):
    path.write_text("".join(json.dumps(row) + "\n" for row in rows))


def test_the_report_says_at_which_stage_the_documents_were_lost(tmp_path):
    asked = [{"id": f"q{n}", "group": "news", "text": f"t{n}", "documents": ["news-1", "news-2"]} for n in range(2)]
    (tmp_path / "questions.json").write_text(json.dumps(asked))
    both = ["news-1", "news-9", "news-2"]
    write(tmp_path / "ranks.jsonl", [{"id": "q0", "vector": both, "keyword": ["news-1"], "hybrid": both},
                                     {"id": "q1", "vector": ["news-1"], "keyword": both,
                                      "hybrid": ["news-9"] * 5 + both}])
    write(tmp_path / "choices.jsonl", [
        {"question": "t0", "first": True, "seen": both, "chosen": ["news-1"], "searches": 1},
        {"question": "t0", "first": False, "seen": ["news-1"], "chosen": ["news-1"], "searches": 0},
        {"question": "t1", "first": True, "seen": ["news-1"], "chosen": ["news-1"], "searches": 0}])
    write(tmp_path / "answers.jsonl", [
        {"id": "q0", "round": 1, "seconds": 2, "passages": [{"document": "news-1.md"}, {"document": "news-2.md"}]},
        {"id": "q1", "round": 1, "seconds": 4, "passages": [{"document": "news-1.md"}]}])
    write(tmp_path / "verdicts.jsonl", [{"id": "q0", "round": 1, "outcome": "correct"},
                                        {"id": "q1", "round": 1, "outcome": "wrong"}])
    rows = {line.split(" | ")[0].strip("| "): [cell.strip(" |") for cell in line.split(" | ")[1:]]
            for line in report(tmp_path, tmp_path).splitlines() if line.startswith("| ")}
    assert rows["Every expected document"] == ["all", "news"]
    assert rows["vector, first 5"][0] == "50.0%"
    assert rows["keyword, first 50"][0] == "50.0%"
    assert (rows["hybrid, first 5"][0], rows["hybrid, first 20"][0]) == ("50.0%", "100.0%")
    assert rows["seen by the model"][0] == "50.0%"
    assert rows["chosen by the model"][0] == "0.0%"
    assert rows["given to the answer"][0] == "50.0%"
    assert rows["right answers"][0] == "50.0%"


def test_two_rounds_of_the_same_question_are_two_answers(tmp_path):
    asked = [{"id": "q0", "group": "tax", "text": "t0", "documents": ["tax-1"]}]
    (tmp_path / "questions.json").write_text(json.dumps(asked))
    write(tmp_path / "ranks.jsonl", [{"id": "q0", "vector": ["tax-1"], "keyword": [], "hybrid": ["tax-1"]}])
    write(tmp_path / "choices.jsonl", [
        {"question": "t0", "first": True, "seen": ["tax-1"], "chosen": ["tax-1"], "searches": 0},
        {"question": "t0", "first": True, "seen": ["tax-1"], "chosen": [], "searches": 0}])
    write(tmp_path / "answers.jsonl", [{"id": "q0", "round": n, "seconds": 1, "passages": []} for n in (1, 2)])
    assert "| chosen by the model | 50.0% | 50.0% |" in report(tmp_path, tmp_path)


def run(tmp_path, name, given):
    folder = tmp_path / name
    folder.mkdir()
    write(folder / "answers.jsonl", [
        {"id": f"q{n}", "round": 1, "seconds": 1, "passages": [{"document": f"{one}.md"} for one in found]}
        for n, found in enumerate(given)])
    write(folder / "verdicts.jsonl", [{"id": f"q{n}", "round": 1, "outcome": "correct"} for n in range(len(given))])
    (folder / "spent.json").write_text(json.dumps({"looprag": {"dollars": 0.004}}))
    return folder


def test_a_change_is_compared_on_the_same_questions_with_an_interval(tmp_path):
    asked = [{"id": f"q{n}", "group": "tax" if n < 20 else "news", "text": f"t{n}", "documents": ["a", "b"]}
             for n in range(40)]
    (tmp_path / "questions.json").write_text(json.dumps(asked))
    before = run(tmp_path, "before", [["a"]] * 40)
    after = run(tmp_path, "after", [["a", "b"]] * 20 + [["a"]] * 20)
    rows = {(cells[0], cells[1]): cells[2:] for line in difference(tmp_path, before, after).splitlines()
            if len(cells := [cell.strip() for cell in line.strip("|").split("|")]) == 6}
    given = rows["given to the answer", "all"]
    assert given[:3] == ["0.0%", "50.0%", "+50.0"]
    low, high = map(float, given[3].split(" to "))
    assert 30 < low < 50 < high < 70
    assert rows["given to the answer", "news"][2:] == ["+0.0", "+0.0 to +0.0"]
    assert rows["right answers", "tax"][2] == "+0.0"


def test_two_runs_of_different_questions_are_not_compared(tmp_path):
    (tmp_path / "questions.json").write_text(json.dumps(
        [{"id": f"q{n}", "group": "tax", "text": f"t{n}", "documents": ["a"]} for n in range(2)]))
    with pytest.raises(SystemExit):
        difference(tmp_path, run(tmp_path, "before", [["a"]] * 2), run(tmp_path, "after", [["a"]]))


def test_a_run_that_only_searched_is_reported_and_compared_by_its_searches(tmp_path):
    (tmp_path / "questions.json").write_text(
        json.dumps([{"id": "a", "group": "tax", "text": "one?", "documents": ["law"]}]))
    whole, searches = tmp_path / "whole", tmp_path / "searches"
    for output, found in ((whole, "other"), (searches, "law")):
        output.mkdir()
        (output / "ranks.jsonl").write_text(
            json.dumps({"id": "a", "vector": ["law"], "keyword": [found], "hybrid": ["law"]}) + "\n")
    (whole / "answers.jsonl").write_text(
        json.dumps({"id": "a", "passages": [{"document": "law.md"}], "seconds": 1.0}) + "\n")
    (searches / "answers.jsonl").write_text("")
    assert "| keyword, first 50 | 100.0% | 100.0% |" in report(tmp_path, searches)
    compared = difference(tmp_path, whole, searches)
    assert "| keyword, first 50 | all | 0.0% | 100.0% | +100.0 |" in compared
    assert "given to the answer" not in compared


def test_an_answer_to_a_question_that_a_review_took_out_does_not_count(tmp_path):
    folder, output = tmp_path / "set", tmp_path / "output"
    folder.mkdir()
    output.mkdir()
    (folder / "questions.json").write_text(json.dumps([{"id": "q0", "group": "tax", "text": "t0", "documents": ["a"]}]))
    write(output / "answers.jsonl", [{"id": name, "seconds": 1, "passages": [{"document": "a.md"}]}
                                     for name in ("q0", "q1")])
    write(output / "verdicts.jsonl", [{"id": "q0", "outcome": "wrong"}, {"id": "q1", "outcome": "correct"}])
    kept = stages_of(questions_in(folder), output)
    assert kept["given to the answer"] == [("q0", True)]
    assert kept["right answers"] == [("q0", False)]
