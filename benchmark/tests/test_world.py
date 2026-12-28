import io
from collections import Counter

import docx
import pytest

from looprag_benchmark.render import render
from looprag_benchmark.world import HALVES, KINDS, LANGUAGES, build_world

WORLDS = {(language, half): build_world(language, half) for language in LANGUAGES for half in HALVES}
EACH = pytest.mark.parametrize("world", WORLDS.values(), ids=lambda world: f"{world.language}-{world.half}")


def text_of(document) -> str:
    parts = [block if isinstance(block, str) else "\n".join(" | ".join(row) for row in block)
             for block in document.blocks]
    return "\n".join(parts)


def test_there_are_more_than_500_questions_and_half_of_them_are_held_out():
    size = {half: sum(len(WORLDS[language, half].questions) for language in LANGUAGES) for half in HALVES}
    assert size["tuning"] == size["held_out"]
    assert sum(size.values()) >= 500


@EACH
def test_every_kind_has_its_questions_and_none_is_repeated(world):
    assert Counter(question.kind for question in world.questions) == KINDS
    assert len({question.text for question in world.questions}) == len(world.questions)


@EACH
def test_the_documents_of_a_question_say_its_answer(world):
    texts = {document.id: text_of(document) for document in world.documents}
    for question in world.questions:
        if question.kind == "none":
            assert (question.answer, question.must_say, question.documents) == ("", [], [])
            continue
        assert question.must_say and question.documents
        if question.kind != "several":
            assert all(any(spelling in texts[question.documents[0]] for spelling in group)
                       for group in question.must_say), question.text
        else:
            assert len(set(question.documents)) == 2


@EACH
def test_an_answer_from_several_documents_is_not_whole_in_one(world):
    texts = {document.id: text_of(document) for document in world.documents}
    for question in (q for q in world.questions if q.kind == "several"):
        # The names and numbers of the question do not say it either.
        for document in question.documents:
            whole = all(any(spelling in texts[document].split() for spelling in group) for group in question.must_say)
            both = all(word in texts[document] for word in question.text.split() if word.strip(",?").isdigit())
            assert not (whole and both), question.text


def test_the_halves_share_no_question_and_no_document():
    for language in LANGUAGES:
        tuning, held_out = (WORLDS[language, half] for half in HALVES)
        assert not {q.text for q in tuning.questions} & {q.text for q in held_out.questions}
        assert not {text_of(d) for d in tuning.documents} & {text_of(d) for d in held_out.documents}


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
