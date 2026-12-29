import json

from looprag_benchmark.external import IN_EACH, PILOT, report, vidore_questions, wixqa_questions

PAIRS = 2 * IN_EACH + PILOT + 20


def queries():
    """The same questions in three languages: the number of the question is the page that it needs."""
    return [{"query_id": 1000 * place + number, "language": language, "query": f"{language} {number}", "answer": "a",
             "source_type": "summary", "query_format": "question", "query_types": ["numerical"],
             "query_generator": "human" if number % 2 else "sdg"}
            for place, language in enumerate(("english", "portuguese", "spanish")) for number in range(PAIRS)]


def drawn(pilot, asked=None, page=lambda query: query["query_id"] % 1000):
    asked = asked or queries()
    pages = {query["query_id"]: frozenset([page(query)]) for query in asked}
    relevant = {query["query_id"]: ["en-main", "en-other"] for query in asked}
    return vidore_questions(asked, relevant, pages, pilot)


def number(question):
    return int(question["text"].split()[1])


def test_no_question_is_asked_in_two_languages_or_in_the_pilot_and_the_final_set():
    final, pilot = drawn(pilot=False), drawn(pilot=True)
    assert [sum(q["language"] == code for q in final) for code in ("pt", "es")] == [IN_EACH, IN_EACH]
    assert [sum(q["language"] == code for q in pilot) for code in ("pt", "es")] == [PILOT // 2, PILOT // 2]
    assert len({number(q) for q in final + pilot}) == 2 * IN_EACH + PILOT


def test_two_questions_that_cannot_be_told_apart_are_not_used():
    asked = [query for query in queries() if query["query_id"] % 1000 < 2 * IN_EACH + PILOT + 2]
    # The questions 0 and 1 share their page, so exactly the others are left to draw from.
    page = {0: -1, 1: -1}
    found = [drawn(pilot, asked, lambda query: page.get(query["query_id"] % 1000, query["query_id"] % 1000))
             for pilot in (False, True)]
    assert {number(q) for q in found[0] + found[1]} == set(range(2, 2 * IN_EACH + PILOT + 2))


def test_the_documents_are_searched_in_their_own_language_and_the_main_source_groups_the_questions():
    question = drawn(pilot=True)[0]
    assert (question["group"], question["cluster"]) == ("en", "en-main")


def test_every_expert_question_is_in_the_final_set_and_the_pilot_uses_others():
    rows = [{"question": f"q{number}", "answer": "a", "article_ids": [f"{number}"]} for number in range(200)]
    final, pilot = wixqa_questions(rows, "expert", False), wixqa_questions(rows, "simulated", True)
    assert (len(final), len(pilot)) == (200, PILOT)
    assert not {q["id"] for q in final} & {q["id"] for q in pilot}


def test_the_report_counts_each_kind_and_what_was_not_judged(tmp_path):
    asked = [{"id": "a", "language": "pt", "kind": "human"}, {"id": "b", "language": "es", "kind": "synthetic"}]
    (tmp_path / "questions.json").write_text(json.dumps(asked))
    verdicts = [{"id": "a", "round": 1, "outcome": "correct"}, {"id": "b", "round": 1, "error": "402"}]
    answers = [{"id": "a", "answer": "four", "seconds": 1}, {"id": "b", "answer": "", "seconds": 3, "error": "x"}]
    for name, rows in (("verdicts", verdicts), ("answers", answers)):
        (tmp_path / f"{name}.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
    text = report(tmp_path, tmp_path)
    assert "| all | 2 | 1 | 0 | 0 | 1 |" in text and "| es, synthetic | 1 | 0 | 0 | 0 | 1 |" in text
    assert "Failed: 1. Median seconds: 2.00." in text
