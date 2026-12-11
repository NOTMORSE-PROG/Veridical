"""Which programs fit: the rules every program comparison shares."""

import pytest

from app.program_links import (
    clean_program_ids,
    fits_program,
    mirror_program_id,
    programs_overlap,
)


@pytest.mark.parametrize(
    ("item", "group", "fits"),
    [
        ([], 1, True),  # offered for every program
        ([], None, True),
        ([1], 1, True),
        ([1], 2, False),
        ([1, 2], 2, True),
        ([1, 2], 3, False),
        ([1], None, True),  # a group with no program fits every item
        ([1, 2], None, True),
    ],
)
def test_an_item_fits_a_group_by_program(item, group, fits):
    assert fits_program(item, group) is fits


@pytest.mark.parametrize(
    ("first", "second", "overlap"),
    [
        ([], [], True),
        ([], [1], True),
        ([1], [], True),
        ([1], [1], True),
        ([1], [2], False),
        ([1, 2], [2, 3], True),
        ([1, 2], [3], False),
    ],
)
def test_two_program_lists_clash_only_when_both_are_set_and_share_nothing(first, second, overlap):
    assert programs_overlap(first, second) is overlap


def test_program_lists_are_sorted_without_repeats_and_mirror_the_lowest():
    assert clean_program_ids([3, 1, 3, 2]) == [1, 2, 3]
    assert clean_program_ids(None) == []
    assert mirror_program_id([2, 5]) == 2
    assert mirror_program_id([]) is None
