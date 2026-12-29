import io
from collections import Counter
from itertools import combinations

import docx
import pytest

from looprag_benchmark.render import render
from looprag_benchmark.score import states_the_fact
from looprag_benchmark.texts import TEXTS
from looprag_benchmark.world import HALVES, JOINED, KINDS_OF, LANGUAGES, build_world

WORLDS = {(language, half): build_world(language, half) for language in LANGUAGES for half in HALVES}
EACH = pytest.mark.parametrize("world", WORLDS.values(), ids=lambda world: f"{world.language}-{world.half}")


def text_of(document) -> str:
    parts = [block if isinstance(block, str) else "\n".join(" | ".join(row) for row in block)
             for block in document.blocks]
    return "\n".join(parts)


def test_there_are_more_than_500_questions_and_half_of_them_are_held_out():
    size = {half: sum(len(WORLDS[language, half].questions) for language in LANGUAGES) for half in HALVES}
    assert size["tuning"] == size["held_out"]
    assert size["tuning"] + size["held_out"] >= 500


@EACH
def test_every_kind_has_its_questions_and_none_is_repeated(world):
    assert Counter(question.kind for question in world.questions) == KINDS_OF[world.half]
    assert len({question.text for question in world.questions}) == len(world.questions)


@EACH
def test_the_documents_of_a_question_say_its_answer(world):
    texts = {document.id: text_of(document) for document in world.documents}
    for question in world.questions:
        if question.kind == "none":
            assert (question.answer, question.must_say, question.documents) == ("", [], [])
            continue
        assert question.must_say and question.documents
        if question.kind not in JOINED:
            assert all(any(spelling in texts[question.documents[0]] for spelling in group)
                       for group in question.must_say), question.text
        else:
            assert 2 <= len(set(question.documents)) == len(question.documents) <= 6


@EACH
def test_an_answer_from_several_documents_is_not_whole_in_one(world):
    towns = TEXTS[world.language]["towns"][world.half]
    for question in (q for q in world.questions if q.kind in JOINED):
        asked = [word.strip(",.?:") for word in question.text.split() if word.strip(",.?:").isdigit()]
        asked += [town for town in towns if town in question.text]
        for text in map(text_of, world.documents):
            says_it = states_the_fact({"must_say": question.must_say}, text)
            assert not (says_it and all(name in text for name in asked)), question.text


@EACH
def test_the_price_of_an_amended_contract_depends_on_the_date(world):
    texts = {document.id: text_of(document) for document in world.documents}
    amended = [q for q in world.questions if any("amendment" in name for name in q.documents)]
    assert amended
    for question in amended:
        says_it = [name for name in question.documents if states_the_fact({"must_say": question.must_say}, texts[name])]
        assert says_it == question.documents[:1]


@EACH
def test_only_a_question_without_an_answer_names_an_incident_that_does_not_exist(world):
    incidents = {document.id.rsplit("-", 1)[1] for document in world.documents if "-incident-" in document.id}
    assert len(incidents) == 24
    for question in world.questions:
        numbers = {int(word) for word in question.text.replace("?", " ").replace(",", " ").split() if word.isdigit()}
        # The years of the dates are not incidents.
        unknown = {n for n in numbers if n >= 1000 and not 2020 <= n <= 2025 and str(n) not in incidents}
        assert not unknown or question.kind == "none", question.text


def test_the_halves_share_no_question_and_no_document():
    for language in LANGUAGES:
        for one, other in combinations([WORLDS[language, half] for half in HALVES], 2):
            assert not {q.text for q in one.questions} & {q.text for q in other.questions}
            assert not {text_of(d) for d in one.documents} & {text_of(d) for d in other.documents}


@EACH
def test_the_same_facts_give_the_same_files(world):
    again = build_world(world.language, world.half)
    assert again == world
    first = {document.format: document for document in world.documents}
    assert set(first) == {"md", "html", "docx", "pdf", "scan"}
    for document in first.values():
        assert render(document) == render(document)


def test_a_word_file_keeps_its_table():
    document = next(d for d in WORLDS["pt", "tuning"].documents if d.id == "pt-tuning-costs-0")
    name, content = render(document)
    table = docx.Document(io.BytesIO(content)).tables[0]
    assert name == "pt-tuning-costs-0.docx"
    assert [[cell.text for cell in row.cells] for row in table.rows] == document.blocks[-1]


def test_a_scanned_page_has_no_text_to_copy():
    document = next(d for d in WORLDS["es", "tuning"].documents if d.format == "scan")
    _, content = render(document)
    assert content.startswith(b"%PDF")
    assert b"/Subtype /Image" in content
    assert b"/ToUnicode" not in content
