from collections import Counter
from itertools import combinations

import pytest

from looprag_benchmark.history import KINDS, PER_KIND, build
from looprag_benchmark.score import states_the_fact
from looprag_benchmark.stages import choice_in
from looprag_benchmark.world import LANGUAGES

DRAWS = ("history", "history-check", "history-last")
SETS = {f"{draw}/{language}": build(language, draw) for draw in DRAWS for language in LANGUAGES}
EACH = pytest.mark.parametrize("files, metadata, questions", SETS.values(), ids=SETS)


def test_another_draw_has_other_facts():
    for language in LANGUAGES:
        answers = [{one["text"]: one["answer"] for one in build(language, draw)[2]} for draw in DRAWS]
        for first, second in combinations(answers, 2):
            same = [text for text in first.keys() & second.keys() if first[text] == second[text]]
            assert len(same) < len(first) / 10


@EACH
def test_every_kind_has_its_questions_and_none_is_repeated(files, metadata, questions):
    assert Counter(one["kind"] for one in questions) == dict.fromkeys(KINDS, PER_KIND)
    assert len({one["text"] for one in questions}) == len(questions)
    assert files.keys() == metadata.keys()


@EACH
def test_only_the_metadata_tells_the_date_and_the_author(files, metadata, questions):
    for name, body in files.items():
        assert metadata[name]["source_author"] not in body
        assert metadata[name]["source_modified_at"][:4] not in body


@EACH
def test_the_right_value_is_the_newer_one_only_when_the_question_is_about_now(files, metadata, questions):
    for one in (one for one in questions if one["kind"] in ("changed", "before")):
        by_age = sorted(one["documents"], key=lambda name: metadata[f"{name}.md"]["source_modified_at"])
        says = [states_the_fact(one, files[f"{name}.md"]) for name in by_age]
        assert says == [one["kind"] == "before", one["kind"] == "changed"], one["text"]


@EACH
def test_two_documents_about_one_thing_belong_to_one_question(files, metadata, questions):
    titles = Counter(body.splitlines()[0] for body in files.values())
    pairs = sum(one["kind"] in ("changed", "before", "copied") for one in questions)
    assert sorted(titles.values(), reverse=True)[:pairs + 1] == [2] * pairs + [1]


def test_the_document_of_a_passage_is_read_when_the_prompt_shows_its_origin():
    shown = "[abc1234] (en-1.md > Parking; from Notes; by Ana Brandt; last changed on 2025-01-02)\ntext\n\n" \
            "[def5678] (en-2.md; written on 2024-01-02)\ntext\n\nQuestion: how many?"
    choice = choice_in([{"content": "You choose the evidence for a question."}, {"content": shown}], "USE: [def5678]")
    assert (choice["seen"], choice["chosen"]) == (["en-1", "en-2"], ["en-2"])
