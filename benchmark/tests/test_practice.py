import json

from looprag_benchmark.practice import DRAWN, SPARE, drawn, help_center, news, reviewed, tables, tax


def test_the_pilot_asks_other_questions_than_the_measurement():
    every = [{"id": f"q{number}", "text": f"text {number}"} for number in range(DRAWN + SPARE + 30)]
    measured, pilot = drawn(every, "practice"), drawn(every, "practice-pilot")
    assert (len(measured), len(pilot)) == (DRAWN, SPARE)
    assert not {one["id"] for one in measured} & {one["id"] for one in pilot}
    assert measured == drawn(every, "practice")


def test_the_check_asks_nothing_that_was_asked_before_also_when_a_set_repeats_a_question():
    every = [{"id": f"q{number}", "text": f"text {number % 150}"} for number in range(300)]
    before = {one["text"] for part in ("practice", "practice-pilot") for one in drawn(every, part)}
    check = drawn(every, "practice-check")
    assert 0 < len(check) <= DRAWN
    assert not {one["text"] for one in check} & before


def test_the_new_and_the_sealed_questions_were_asked_in_no_other_part():
    every = [{"id": f"q{number}", "text": f"text {number % 600}"} for number in range(900)]
    parts = [{one["text"] for one in drawn(every, part)}
             for part in ("practice", "practice-pilot", "practice-check", "practice-new", "practice-sealed")]
    new, sealed = parts[3:]
    assert (len(new), len(sealed)) == (DRAWN, DRAWN)
    assert not new & sealed
    assert not (new | sealed) & set().union(*parts[:3])


def test_a_review_changes_an_answer_or_takes_the_question_out():
    questions = [{"id": name, "answer": "old"} for name in ("a", "b", "c")]
    review = {"a": {"answer": "new", "reason": "sum"}, "b": {"removed": True, "reason": "two readings"}}
    assert reviewed(questions, review) == [{"id": "a", "answer": "new"}, {"id": "c", "answer": "old"}]


def test_a_question_of_the_news_names_each_article_once_and_one_without_an_answer_stays_out():
    corpus = [{"url": "u1", "title": "One", "source": "S", "published_at": "2023", "body": "a"},
              {"url": "u2", "title": "Two", "source": "S", "published_at": "2023", "body": "b"}]
    rows = [{"query": "both?", "answer": "yes", "question_type": "comparison_query",
             "evidence_list": [{"url": "u2"}, {"url": "u1"}, {"url": "u2"}]},
            {"query": "none?", "answer": "Not enough.", "question_type": "null_query", "evidence_list": []}]
    files, questions = news(corpus, rows)
    assert files["news-0000.md"].startswith("# One\n")
    assert [(q["text"], q["documents"]) for q in questions] == [("both?", ["news-0001", "news-0000"])]
    assert questions[0]["group"] == "news"


def test_a_tax_question_stays_out_when_a_text_that_it_cites_is_missing_or_empty():
    law = "x" * 1000
    laws = [{"filename": "Lei 1.txt", "filedata": law}, {"filename": "Lei 2.txt", "filedata": "gone"}]
    def asked(*names):
        return {"question_text": " ".join(names) or "none", "answer": ["Sim,", "pode."],
                "formatted_references": [{"file": name} for name in names] or None}
    nowhere = asked("Lei 1.txt") | {"formatted_references": [{"file": "Lei 1.txt"}, {"título": "Lei 4"}]}
    rows = [asked("Lei 1.txt"), asked("Lei 1.txt", "Lei 2.txt"), asked("Lei 3.txt"), asked(), nowhere]
    files, questions = tax(laws, rows)
    assert files["tax-0000.md"] == f"# Lei 1\n\n{law}\n"
    assert [(q["documents"], q["answer"], q["language"]) for q in questions] == [(["tax-0000"], "Sim, pode.", "pt")]


def test_a_table_question_names_its_page():
    row = {"id": "f1", "question": "how much?", "original_answer": "4", "split": "dev",
           "file_name": "pdf/V/2008/page_17.pdf"}
    files, questions = tables([row, row | {"id": "f2"}])
    assert files == {"finance-V-2008-page_17.pdf": "data/FinQA/dev/pdf/V/2008/page_17.pdf"}
    assert [q["documents"] for q in questions] == [["finance-V-2008-page_17"]] * 2


def test_the_questions_of_the_earlier_pilot_are_not_asked_again():
    from looprag_benchmark.external import wixqa_questions

    rows = [{"question": f"q{number}", "answer": "a", "article_ids": [f"{number}"]} for number in range(200)]
    seen = {q["text"] for q in wixqa_questions(rows, "simulated", True)}
    questions = help_center(rows)
    assert len(questions) == 200 - len(seen)
    assert not seen & {q["text"] for q in questions}
    assert json.dumps(questions[0]["documents"][0]).startswith('"help-')
