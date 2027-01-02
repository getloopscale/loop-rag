import json

import pytest

from looprag_benchmark.many_documents import SIZES, collections, report


def test_the_small_collection_is_a_part_of_the_large_one_and_has_what_the_questions_need():
    ours, others = [f"ours-{n}.md" for n in range(7_000)], [f"other-{n}.md" for n in range(60_000)]
    needed = set(ours[-300:])

    small, large = (set(names) for names in collections(ours, others, needed).values())

    assert (len(small), len(large)) == SIZES
    assert needed <= small < set(ours) < large


def test_the_report_compares_by_question_and_refuses_a_missing_search(tmp_path):
    questions = [{"id": f"q{n}", "language": "pt" if n % 2 else "en", "documents": ["right"]} for n in range(40)]
    (tmp_path / "questions.json").write_text(json.dumps(questions))
    for version, place in (("before", 20), ("after", 5)):
        (tmp_path / version).mkdir()
        found = ["wrong"] * place + ["right"]
        ranks = [{"id": one["id"], "documents": found, "milliseconds": place} for one in questions]
        for size in SIZES:
            (tmp_path / version / f"{size}.jsonl").write_text("\n".join(map(json.dumps, ranks)))

    table = report(tmp_path, tmp_path / "before", tmp_path / "after")

    assert "| 50,000 | 10 | pt, 20 | 0.0% | 100.0% | +100.0 | +100.0 to +100.0 |" in table
    assert "| 50,000 | 200 | all, 40 | 100.0% | 100.0% | +0.0 | +0.0 to +0.0 |" in table
    assert "| 5,000 | before | 20 | 20 |" in table

    (tmp_path / "after/50000.jsonl").write_text(json.dumps(ranks[0]))
    with pytest.raises(SystemExit, match="a search is missing"):
        report(tmp_path, tmp_path / "before", tmp_path / "after")
