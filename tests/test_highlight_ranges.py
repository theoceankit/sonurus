"""Highlights as runs of words in reading order: adding merges what it touches,
removing cuts, and a change of the words carries them over word by word."""
import json
from pathlib import Path

import pytest

from app.services.highlight_ranges import Span, add, marked_texts, normalize, remap, remove, word_mapping, words


def test_a_word_is_anything_between_white_space():
    assert words("  Hello,  world!\nNew-line ") == [(2, 8), (10, 16), (17, 25)]
    assert words("") == []


def test_adding_to_nothing_makes_a_new_highlight():
    spans, kept = add([], 2, 4)
    assert spans == [Span(None, 2, 4, None)] and kept is None


def test_adding_over_highlights_merges_them_and_their_comments():
    spans, kept = add([Span(1, 0, 1, "First"), Span(2, 5, 6, None), Span(3, 9, 10, "Third")], 1, 9)
    assert spans == [Span(1, 0, 10, "First\n\nThird")] and kept == 1


def test_highlights_with_no_word_between_them_merge():
    spans, kept = add([Span(1, 0, 1, None)], 2, 3)
    assert spans == [Span(1, 0, 3, None)] and kept == 1
    spans, _ = add([Span(1, 0, 1, None)], 3, 4)
    assert spans == [Span(1, 0, 1, None), Span(None, 3, 4, None)]


def test_adding_keeps_highlights_it_does_not_touch():
    spans, kept = add([Span(1, 0, 1, "A"), Span(2, 10, 12, None)], 4, 5)
    assert spans == [Span(1, 0, 1, "A"), Span(None, 4, 5, None), Span(2, 10, 12, None)] and kept is None


def test_adding_inside_a_highlight_changes_nothing():
    spans, kept = add([Span(1, 0, 9, "A")], 3, 4)
    assert spans == [Span(1, 0, 9, "A")] and kept == 1


def test_removing_the_middle_splits_and_the_first_part_keeps_the_comment():
    assert remove([Span(1, 0, 9, "A")], 3, 4) == [Span(1, 0, 2, "A"), Span(None, 5, 9, None)]


def test_removing_the_start_keeps_the_comment_on_what_is_left():
    assert remove([Span(1, 0, 9, "A")], 0, 4) == [Span(1, 5, 9, "A")]


def test_removing_all_of_a_highlight_deletes_it_and_its_comment():
    assert remove([Span(1, 2, 3, "A"), Span(2, 7, 8, None)], 0, 5) == [Span(2, 7, 8, None)]


def test_word_mapping_keeps_only_words_left_as_they_were():
    old = "we meet on monday at ten".split()
    new = "we meet on tuesday at eleven sharp".split()
    assert word_mapping(old, new) == [0, 1, 2, None, 4, None]


def test_remap_moves_highlights_with_their_words():
    # Two words were put in front of everything.
    mapping = [2, 3, 4, 5, 6]
    assert remap([Span(1, 1, 3, "A")], mapping) == [Span(1, 3, 5, "A")]


def test_remap_drops_changed_words_and_splits_a_broken_highlight():
    mapping = [0, 1, None, 3, 4]
    assert remap([Span(1, 0, 4, "A")], mapping) == [Span(1, 0, 1, "A"), Span(None, 3, 4, None)]


def test_remap_deletes_a_highlight_with_no_words_left():
    assert remap([Span(1, 1, 2, "A"), Span(2, 3, 3, None)], [0, None, None, 1]) == [Span(2, 1, 1, None)]


def test_remap_merges_highlights_brought_together():
    # The word between them was deleted.
    assert remap([Span(1, 0, 0, "A"), Span(2, 2, 2, "B")], [0, None, 1]) == [Span(1, 0, 1, "A\n\nB")]


def test_normalize_orders_and_merges_touching_highlights():
    assert normalize([Span(2, 4, 5, None), Span(1, 0, 3, "A")]) == [Span(1, 0, 5, "A")]


def test_an_empty_comment_counts_as_none_when_merging():
    spans, _ = add([Span(1, 0, 0, ""), Span(2, 2, 2, "B")], 0, 2)
    assert spans == [Span(1, 0, 2, "B")]


@pytest.mark.parametrize("first,last", [(-1, 2), (3, 2)])
def test_a_run_must_be_in_order_and_not_negative(first, last):
    with pytest.raises(ValueError):
        add([], first, last)
    with pytest.raises(ValueError):
        remove([], first, last)


def test_marked_texts_put_highlights_between_equal_signs_and_the_comment_after_the_last_piece():
    texts = {0.0: "We meet on Monday.", 2.0: "Bring the budget.", 4.0: "Untouched."}
    highlights = [
        {"id": 1, "comment": "Plan\n\nfor  spring", "pieces": [
            {"segment_start": 0.0, "first_word": 2, "last_word": 3},
            {"segment_start": 2.0, "first_word": 0, "last_word": 0}]},
        {"id": 2, "comment": None, "pieces": [{"segment_start": 2.0, "first_word": 2, "last_word": 2}]},
    ]
    assert marked_texts(texts, highlights) == {
        0.0: "We meet ==on Monday.==",
        2.0: "==Bring== [comment: Plan for spring] the ==budget.==",
        4.0: "Untouched.",
    }


def test_words_split_as_the_fixtures_shared_with_the_editor_say():
    cases = json.loads((Path(__file__).parent / "fixtures" / "highlights" / "words.json").read_text(encoding="utf-8"))
    for case in cases:
        assert [case["text"][a:b] for a, b in words(case["text"])] == case["words"], case["text"]
