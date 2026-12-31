import pytest

from looprag_benchmark.ocr_pages import beside, half_of, reference_of, rows_of
from looprag_benchmark.ocr_score import by_page, compare, report

LEFT = "O contrato de 1.250,40 reais começa em março e termina quando João assina"
RIGHT = "Nenhuma cláusula posterior altera as condições já combinadas entre elas ontem"
PAGE = [LEFT, RIGHT]


def read(text, blocks=PAGE):
    return compare({"id": "p", "blocks": blocks, "aside": ""}, text)


def test_a_perfect_reading_has_every_share_at_one_and_more_spaces_change_nothing():
    perfect = read("\n".join(PAGE))
    assert perfect == {"words": 1.0, "order": 1.0, "accents": 1.0, "invented": 0}
    assert read("  \n\n ".join(PAGE).replace(" ", "   ")) == perfect


def test_one_changed_digit_or_a_missing_line_loses_words():
    assert read("\n".join(PAGE).replace("1.250,40", "1.250,48"))["words"] < 1
    assert read(LEFT)["words"] < 0.6
    assert read("") == {"words": 0.0, "order": 0.0, "accents": 0.0, "invented": 0}


def test_two_swapped_columns_and_two_joined_columns_lose_order_and_no_word():
    halves = [(" ".join(side.split()[:6]), " ".join(side.split()[6:])) for side in PAGE]
    joined = "\n".join(f"{left} {right}" for left, right in zip(*halves, strict=True))
    for text in (f"{RIGHT}\n{LEFT}", joined):
        assert read(text)["words"] == 1
        assert read(text)["order"] < 0.9


def test_a_word_without_its_accent_is_found_for_the_accents_only_when_the_accent_is_there():
    reading = read("\n".join(PAGE).replace("ç", "c"))
    assert reading["accents"] < 1
    assert reading["words"] < 1


def test_text_that_the_reference_leaves_out_is_not_invented_and_other_text_is():
    page = {"id": "p", "blocks": [LEFT], "aside": "Página 7"}
    assert compare(page, f"{LEFT} Página 7")["invented"] == 0
    assert compare(page, f"{LEFT} xq zz")["invented"] == 2


def test_a_page_with_no_words_counts_what_the_engine_invents():
    assert compare({"id": "p", "blocks": [], "aside": ""}, "~ ee Wy") == {"invented": 2}


def test_every_picture_of_a_document_is_in_the_same_half():
    assert half_of("mdp-pt_report_7") == half_of("mdp-pt_report_7")
    assert {half_of(f"d{n}") for n in range(20)} == {"development", "reserved"}


def test_the_reference_follows_the_order_of_the_page_and_reads_the_cells_of_a_table():
    blocks = [
        {"category_type": "text_block", "order": 3, "text": "last"},
        {"category_type": "title", "order": 1, "text": "First"},
        {"category_type": "table", "order": 2, "html": "<table><tr><td>Rent</td><td>70&amp;5</td></tr></table>"},
        {"category_type": "page_number", "text": "9"},
        {"category_type": "text_block", "order": 4, "text": "cut", "ignore": True},
        {"category_type": "equation_isolated", "order": 5, "latex": "x^2"},
        {"category_type": "figure", "order": 6},
    ]
    assert reference_of(blocks) == (["First", "Rent 70&5", "last"], "9 cut x^2")


def test_the_report_has_the_worst_tenth_and_no_text_of_a_page():
    pages = [{"id": f"p{n}", "language": "pt", "kind": "photo", "blocks": PAGE, "aside": ""} for n in range(10)]
    pages.append({"id": "cat", "language": "none", "kind": "no words", "blocks": [], "aside": ""})
    texts = ["\n".join(PAGE)] * 9 + [""] + ["abc"]
    readings = {"engine": [{"id": page["id"], "text": text, "seconds": 2.0, "megabytes": 300}
                           for page, text in zip(pages, texts, strict=True)]}
    text = report(pages, readings)
    assert "| engine | pt | photo | 10 | 100.0 | 0.0 | 10.0 |" in text
    assert "| engine | 1 | 1 | 1 |" in text
    assert "contrato" not in text and "abc" not in text


def test_a_page_that_an_engine_did_not_read_counts_as_a_page_without_text():
    pages = [{"id": "p", "language": "pt", "kind": "photo", "blocks": PAGE, "aside": ""}]
    assert "| engine | pt | photo | 1 | 0.0 | 0.0 | 100.0 |" in report(pages, {"engine": []})


def test_the_numbers_of_a_page_have_no_text_of_it():
    page = {"id": "p", "language": "pt", "kind": "scan", "blocks": [LEFT], "aside": ""}
    [row] = by_page([page], {"product": [{"id": "p", "text": LEFT, "confidence": 0.9, "seconds": 2, "megabytes": 3}]})
    assert (row["words"], row["read"], row["confidence"]) == (1.0, len(LEFT.split()), 0.9)
    assert "contrato" not in str(row)


def box(left: int, right: int, top: int, bottom: int, text: str, order: int) -> dict:
    return {"poly": [left, top, right, top, right, bottom, left, bottom], "text": text, "order": order}


def test_two_columns_are_told_from_two_paragraphs_and_a_line_with_both_is_counted():
    left = "the harbour opened early in spring and seven boats left before noon with their crews aboard."
    right = "a new library has fifty desks where students read until late every evening except on sundays."
    pair = [(left, right)]
    assert beside([box(0, 90, 0, 100, left, 1), box(100, 190, 0, 100, right, 2)]) == pair
    assert beside([box(0, 90, 0, 100, left, 1), box(0, 90, 110, 200, right, 2)]) == []
    page = {"blocks": [left, right], "aside": "", "beside": pair}
    good = compare(page, f"{left}\n{right}")
    assert (good["sentences"], good["joined"]) == (1.0, 0)
    assert compare(page, f"{right}\n{left}")["sentences"] == 0.0
    assert compare(page, "the harbour opened early a new library has\nfifty desks")["joined"] == 1


def test_a_row_of_a_table_is_kept_when_its_cells_are_on_one_line():
    page = {"blocks": ["Rent 1200 Water 80"], "aside": "", "rows": ["Rent 1200", "Water 80"]}
    assert compare(page, "Rent   1200\nWater   80")["rows"] == 1
    assert compare(page, "Rent\nWater\n1200\n80")["rows"] == pytest.approx(2 / 3)
    assert compare(page, "Rent   1200   Water   80")["rows"] == pytest.approx(2 / 3)


def test_a_row_with_one_cell_is_not_a_row_of_the_table():
    table = "<table><tr><td colspan='2'>Costs</td></tr><tr><td>Rent</td><td><b>1200</b></td></tr></table>"
    assert rows_of([{"html": table}, {"text": "after"}]) == ["Rent 1200"]


def test_a_line_of_a_third_column_with_common_words_of_the_other_two_is_not_joined():
    first, second = "one two three alpha beta", "four five six gamma delta"
    third = "one two three four five six"
    page = {"blocks": [first, second, third], "aside": "", "beside": [(first, second), (second, third), (first, third)]}
    assert compare(page, third)["joined"] == 0
    assert compare(page, f"{first} {second}")["joined"] == 1
