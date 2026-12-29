import pytest

from looprag_benchmark.systems import controls


def test_a_text_is_split_without_losing_a_word():
    text = " ".join(map(str, range(controls.WORDS + 5)))
    first, second = controls.pieces(text)
    assert f"{first} {second}" == text and len(second.split()) == 5


def test_the_word_search_gives_the_model_the_passage_that_has_the_words(tmp_path, monkeypatch):
    pytest.importorskip("rank_bm25", reason="only the environment of this control has it")
    asked = []
    monkeypatch.setattr(controls, "answer", lambda system, instructions, question: asked.append(instructions) or "7")
    for name, text in (("en-a.md", "the pump has 7 valves"), ("en-b.md", "lunch is at noon"), ("en-c.md", "a door")):
        (tmp_path / name).write_text(text)
    system = controls.Bm25()
    assert system.prepare(sorted(tmp_path.iterdir()), "en") == {}
    reply = system.ask("How many valves has the pump?", "en")
    assert reply.passages[0]["document"] == "en-a.md" and "7 valves" in asked[0]
