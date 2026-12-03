"""V-031 tests: statistics extraction — inferential (via statcheck_python's
own regexes) and descriptive (table-column inference, built here since
statcheck doesn't cover tables at all)."""

from app.checks.forensics.extract import (
    ReportedStat,
    extract_all_stats,
    extract_descriptive_stats,
    extract_inferential_stats,
    normalize_for_statcheck,
)
from app.checks.forensics.keywords import load_keywords
from app.ingest.schemas import ExtractionResult, SectionTree, TableBlock, TextBlock


def _block(
    text: str, *, page: int | None = 1, paragraph: int | None = None, furniture=False
) -> TextBlock:
    return TextBlock(
        text=text,
        page=page,
        paragraph=paragraph,
        max_font_size=11.0,
        bold_ratio=0.0,
        is_furniture=furniture,
    )


def test_t_test_extracted_with_anchor():
    blocks = [_block("Results showed a significant effect, t(28) = 2.45, p = .021.", page=12)]
    stats = extract_inferential_stats(blocks)
    assert len(stats) == 1
    s = stats[0]
    assert s.kind == "inferential"
    assert s.test_type == "t"
    assert s.df2 == 28.0
    assert s.test_value == 2.45
    assert s.p_value == 0.021
    assert s.p_comparison == "="
    assert s.anchor == "p. 12"
    assert s.source == "text"


def test_f_test_and_chi_square_and_r_all_extracted():
    text = (
        "A second test found F(2, 45) = 3.10, p < .05. No effect was found, r(50) = .12, p = .398."
    )
    stats = extract_inferential_stats([_block(text)])
    types = {s.test_type for s in stats}
    assert types == {"F", "r"}
    f_stat = next(s for s in stats if s.test_type == "F")
    assert f_stat.df1 == 2.0
    assert f_stat.df2 == 45.0
    assert f_stat.p_comparison == "<"


def test_unicode_chi_square_normalized_and_extracted():
    """Real gap found live: statcheck's regex expects a literal 'X' for
    chi-square (same convention its own file_to_txt.py uses for HTML chi
    entities) — the raw Unicode χ/² PyMuPDF actually extracts needs its
    own normalization first."""
    stats = extract_inferential_stats([_block("χ²(2, N = 100) = 5.67, p = .059.")])
    assert len(stats) == 1
    assert stats[0].test_type == "Chi2"
    assert stats[0].df1 == 2.0
    assert stats[0].test_value == 5.67


def test_thousands_separator_comma_normalized():
    """Real gap found live: 'N = 1,000' breaks statcheck's df parsing
    unless the thousands comma is stripped first — narrowly, so the
    ordinary APA comma between clauses is never touched."""
    stats = extract_inferential_stats([_block("χ²(2, N = 1,000) = 5.67, p = .059.")])
    assert len(stats) == 1
    assert stats[0].df1 == 2.0


def test_ordinary_apa_comma_between_clauses_survives_normalization():
    normalized = normalize_for_statcheck("t(28) = 2.45, p = .021")
    assert normalized == "t(28) = 2.45, p = .021"


def test_no_stats_in_plain_prose():
    stats = extract_inferential_stats([_block("This chapter discusses the findings in detail.")])
    assert stats == []


def test_furniture_blocks_excluded():
    stats = extract_inferential_stats([_block("t(28) = 2.45, p = .021.", furniture=True)])
    assert stats == []


def test_paragraph_anchor_used_when_no_page():
    stats = extract_inferential_stats([_block("t(28) = 2.45, p = .021.", page=None, paragraph=7)])
    assert stats[0].anchor == "¶7"


def test_extractor_never_crashes_on_arbitrary_text():
    garbage = [
        "",
        "   ",
        "(((((((((",
        "​​​",
        "a" * 5000,
        "p < .05 with no test statistic at all",
        "\x00\x01 binary-ish garbage",
        "t(",
        "= = = = =",
    ]
    for text in garbage:
        stats = extract_inferential_stats([_block(text)])
        assert isinstance(stats, list)  # never raises, whatever happens


def test_descriptive_stats_matched_by_column_header():
    table = TableBlock(
        page=20,
        rows=[
            ["Group", "n", "M", "SD"],
            ["Control", "30", "3.45", "0.62"],
            ["Treatment", "32", "4.01", "0.58"],
        ],
        source="native",
    )
    stats = extract_descriptive_stats([table])
    by_group = {(s.group_label, s.stat_name): s.value for s in stats}
    assert by_group[("Control", "n")] == 30.0
    assert by_group[("Control", "mean")] == 3.45
    assert by_group[("Control", "sd")] == 0.62
    assert by_group[("Treatment", "mean")] == 4.01
    assert all(s.source == "table" and s.anchor == "p. 20" for s in stats)


def test_low_confidence_vision_table_excluded():
    """V-007 contract: a vision read the model wasn't sure about must
    never feed a forensics check (ticket AC)."""
    table = TableBlock(
        page=21,
        rows=[["Group", "n"], ["A", "10"]],
        source="vision",
        low_confidence=True,
    )
    assert extract_descriptive_stats([table]) == []


def test_confident_vision_table_marked_as_image_table_source():
    table = TableBlock(
        page=22,
        rows=[["Group", "%"], ["A", "45.2"]],
        source="vision",
        low_confidence=False,
    )
    stats = extract_descriptive_stats([table])
    assert len(stats) == 1
    assert stats[0].source == "image_table"
    assert stats[0].stat_name == "percentage"
    assert stats[0].value == 45.2


def test_table_with_no_matching_columns_yields_nothing():
    table = TableBlock(page=1, rows=[["Foo", "Bar"], ["x", "y"]], source="native")
    assert extract_descriptive_stats([table]) == []


def test_non_numeric_cell_under_matched_column_skipped_not_crashed():
    table = TableBlock(
        page=1, rows=[["Group", "n"], ["A", "not a number"], ["B", "12"]], source="native"
    )
    stats = extract_descriptive_stats([table])
    assert len(stats) == 1
    assert stats[0].value == 12.0


def test_extraction_never_prints_to_stdout(capsys):
    """statcheck's own extract_stats() prints a snippet of the matched
    text on certain internal parse failures (confirmed by reading its
    source) — manuscript content must never reach real logs this way."""
    texts = [
        "t(28) = 2.45, p = .021.",
        "χ²(2, N = 1,000) = 5.67, p = .059.",
        "garbage that partially matches t( = , p",
        "F(,) = xx, p = ...",
    ]
    extract_inferential_stats([_block(t) for t in texts])
    captured = capsys.readouterr()
    assert captured.out == ""


def test_forensics_keywords_load_from_default_file():
    keywords = load_keywords()
    assert "n" in keywords.n_headers
    assert "sd" in keywords.sd_headers
    assert "%" in keywords.percentage_headers


def test_extract_all_stats_combines_text_and_tables():
    extraction = ExtractionResult(
        page_count=2,
        anchor_kind="page",
        image_only=False,
        text_chars=100,
        section_tree=SectionTree(source="none", nodes=[]),
        blocks=[_block("t(28) = 2.45, p = .021.", page=1)],
        images=[],
        tables=[TableBlock(page=2, rows=[["Group", "n"], ["A", "10"]], source="native")],
    )
    stats = extract_all_stats(extraction)
    kinds = {s.kind for s in stats}
    assert kinds == {"inferential", "descriptive"}
    assert all(isinstance(s, ReportedStat) for s in stats)


# A group-statistics block with a one-sample t-test printed under it in the
# same grid, as statistics packages lay them out. The values are invented;
# only the layout follows a real thesis page.
_STACKED_GROUP_AND_T_TEST = [
    ["", "N", "", "Mean", "", "Std. Deviation", "", "Std. Error Mean", "", "", ""],
    ["", "", "", "", "", "", "", "", "", "", ""],
    ["Q1", "41", "", "3.34", "", "1.811", "", ".283", "", "", ""],
    ["Q2", "41", "", "4.05", "", ".835", "", ".130", "", "", ""],
    ["Q3", "40", "", "3.70", "", ".873", "", ".138", "", "", ""],
    ["", "", "", "", "", "", "", "", "", "", ""],
    ["", "Test Value = 4", "", "", "", "", "", "", "", "", ""],
    ["", "t", "df", "", "Sig. (2-", "", "Mean", "", "95% Confidence Interval", "", ""],
    ["", "", "", "", "tailed)", "", "Difference", "", "Lower", "", "Upper"],
    ["Q1", "-2.328", "40", "", ".025", "", "-.659", "", "-1.23", "", "-.09"],
    ["Q2", ".374", "40", "", ".710", "", ".049", "", "-.21", "", ".31"],
    ["Q3", "-2.165", "39", "", ".037", "", "-.300", "", "-.58", "", "-.02"],
]


def test_stacked_t_test_block_does_not_overwrite_group_n():
    table = TableBlock(page=299, rows=_STACKED_GROUP_AND_T_TEST, source="native")
    stats = extract_descriptive_stats([table])
    by_row = {}
    for stat in stats:
        by_row.setdefault(stat.group_label, {}).setdefault(stat.stat_name, []).append(stat.raw_text)
    # Each label is read once, from the group-statistics block only.
    assert by_row == {
        "Q1": {"n": ["41"], "mean": ["3.34"]},
        "Q2": {"n": ["41"], "mean": ["4.05"]},
        "Q3": {"n": ["40"], "mean": ["3.70"]},
    }


def test_stacked_blocks_feed_grim_the_group_n_not_a_t_value():
    from app.checks.forensics.checks import evaluate_grim_grimmer

    table = TableBlock(page=299, rows=_STACKED_GROUP_AND_T_TEST, source="native")
    result = evaluate_grim_grimmer(extract_descriptive_stats([table]))
    # A t value read as N used to make these rows invalid sample sizes.
    assert result.invalid_sample_rows == 0


def test_stacked_table_counts_as_incomplete_and_is_listed_as_such():
    from app.checks.forensics.extract import (
        descriptive_table_coverage,
        table_layout,
        table_statistical_cells_complete,
    )

    table = TableBlock(page=299, rows=_STACKED_GROUP_AND_T_TEST, source="native")
    layout = table_layout(table)
    assert layout.ends_at_new_block and [row[0] for row in layout.data_rows][1:4] == [
        "Q1",
        "Q2",
        "Q3",
    ]
    # Only the first block is read, so the table is not claimed as fully parsed.
    assert not table_statistical_cells_complete(table)
    extraction = ExtractionResult(
        page_count=300,
        anchor_kind="page",
        image_only=False,
        text_chars=100,
        section_tree=SectionTree(source="none", nodes=[]),
        blocks=[],
        images=[],
        tables=[table],
    )
    [record] = descriptive_table_coverage(extraction)
    assert record["state"] == "unassessed"
    assert record["reason"] == "incomplete_statistical_cells"


def test_a_label_wrapped_onto_its_own_line_does_not_end_the_table():
    table = TableBlock(
        page=5,
        rows=[
            ["Group", "n", "%"],
            ["First year", "10", "25%"],
            ["Second year", "", ""],
            ["(irregular)", "30", "75%"],
        ],
        source="native",
    )
    stats = extract_descriptive_stats([table])
    assert [s.raw_text for s in stats if s.stat_name == "percentage"] == ["25%", "75%"]


def _rows_by_label(stats):
    by_row = {}
    for stat in stats:
        by_row.setdefault(stat.group_label, {}).setdefault(stat.stat_name, []).append(stat.raw_text)
    return by_row


def test_a_second_block_header_with_a_figure_in_it_still_ends_the_first_block():
    table = TableBlock(
        page=3,
        rows=[
            ["Group", "N", "Mean", "SD"],
            ["A", "10", "3.40", "0.50"],
            ["B", "12", "3.25", "0.40"],
            ["", "t", "df", "95%"],
            ["A", "2.31", "20", "0.10"],
            ["B", "2.31", "20", "0.10"],
        ],
        source="native",
    )
    assert _rows_by_label(extract_descriptive_stats([table])) == {
        "A": {"n": ["10"], "mean": ["3.40"], "sd": ["0.50"]},
        "B": {"n": ["12"], "mean": ["3.25"], "sd": ["0.40"]},
    }


def test_a_row_label_seen_again_ends_the_first_block_whatever_its_header_says():
    # The second header has no word the reader knows; the repeated labels
    # are what show that a new block has started.
    table = TableBlock(
        page=3,
        rows=[
            ["Group", "N", "Mean", "SD"],
            ["A", "10", "3.40", "0.50"],
            ["B", "12", "3.25", "0.40"],
            ["", "Levene's F", "Equality of Means", ""],
            ["A", "2.31", "20", "0.10"],
        ],
        source="native",
    )
    from app.checks.forensics.extract import table_layout, table_statistical_cells_complete

    assert _rows_by_label(extract_descriptive_stats([table]))["A"]["n"] == ["10"]
    assert table_layout(table).ends_at_new_block
    assert not table_statistical_cells_complete(table)


def test_a_header_printed_again_starts_a_second_block_that_is_still_read():
    from app.checks.forensics.checks import evaluate_grim_grimmer
    from app.checks.forensics.extract import table_statistical_cells_complete

    table = TableBlock(
        page=4,
        rows=[
            ["Group", "N", "Mean", "SD"],
            ["Pre A", "10", "3.45", "0.50"],
            ["Pre B", "11", "3.21", "0.40"],
            ["Group", "N", "Mean", "SD"],
            ["Post A", "12", "3.47", "0.50"],
            ["Post B", "13", "3.11", "0.40"],
        ],
        source="native",
    )
    stats = extract_descriptive_stats([table])
    assert sorted(_rows_by_label(stats)) == ["Post A", "Post B", "Pre A", "Pre B"]
    # Both blocks reach GRIM: a mean of 3.45 cannot come from 10 integer
    # answers, nor 3.11 from 13.
    flagged = [f.evidence_excerpt for f in evaluate_grim_grimmer(stats).flags]
    assert any(e.endswith("(Pre A)") for e in flagged)
    assert any(e.endswith("(Post B)") for e in flagged)
    # Two blocks are not one list of parts.
    assert not table_statistical_cells_complete(table)


def test_a_note_with_a_header_word_in_a_remarks_column_does_not_cut_the_table():
    table = TableBlock(
        page=5,
        rows=[
            ["Indicator", "N", "Mean", "SD", "Remarks"],
            ["Item 1", "10", "3.40", "0.50", "Agree"],
            ["Note", "", "", "", "Valid"],
            ["Item 2", "10", "3.50", "0.50", "Agree"],
        ],
        source="native",
    )
    assert _rows_by_label(extract_descriptive_stats([table]))["Item 2"]["n"] == ["10"]


def test_split_label_rows_are_grouped_for_grim_exactly_as_before():
    # Rows are still keyed on the first cell; only Total/Missing detection
    # reads the second label column.
    from app.checks.forensics.checks import evaluate_grim_grimmer

    table = TableBlock(
        page=6,
        rows=[
            ["", "", "N", "Mean", "SD"],
            ["Grade", "11", "10", "3.40", "0.50"],
            ["", "12", "12", "3.25", "0.40"],
            ["", "Total", "22", "3.32", "0.45"],
        ],
        source="native",
    )
    stats = extract_descriptive_stats([table])
    assert [(s.group_label, s.stub_label) for s in stats if s.stat_name == "n"] == [
        ("Grade", "Grade"),
        (None, "12"),
        (None, "Total"),
    ]
    excerpts = [f.evidence_excerpt for f in evaluate_grim_grimmer(stats).flags]
    assert excerpts == ["n=10, M=3.40, SD=0.50 (Grade)", "n=22, M=3.32, SD=0.45"]


_YEAR_LEVELS = [
    ["Group", "N", "Mean", "SD"],
    ["First year", "", "", ""],
    ["Male", "10", "3.45", "0.50"],
    ["Female", "12", "3.25", "0.40"],
    ["Second year", "", "", ""],
    ["Male", "11", "3.21", "0.40"],
    ["Female", "13", "3.11", "0.40"],
]


def test_labels_repeated_under_sub_headings_are_each_checked_in_their_own_block():
    from app.checks.forensics.checks import evaluate_grim_grimmer
    from app.checks.forensics.extract import table_layout

    table = TableBlock(page=8, rows=_YEAR_LEVELS, source="native")
    # The "Second year" sub-heading closes the first block.
    assert table_layout(table).row_blocks == [0, 0, 0, 0, 1, 1]
    stats = extract_descriptive_stats([table])
    pairs = sorted((s.block_index, s.group_label, s.raw_text) for s in stats if s.stat_name == "n")
    assert pairs == [(0, "Female", "12"), (0, "Male", "10"), (1, "Female", "13"), (1, "Male", "11")]
    # 3.45 from 10 answers is impossible (first block) and so is 3.21 from 11
    # (second block): both pairs reach GRIM, and N stays with its own block.
    flagged = [f.evidence_excerpt for f in evaluate_grim_grimmer(stats).flags]
    assert any(e.startswith("n=10, M=3.45") for e in flagged)
    assert any(e.startswith("n=11, M=3.21") for e in flagged)
    assert not any(e.startswith("n=10, M=3.21") or e.startswith("n=11, M=3.45") for e in flagged)


def test_a_repeated_label_block_that_is_not_the_same_list_is_cut_off():
    from app.checks.forensics.extract import table_layout

    # A test printed under the data with only a title in the label column:
    # its first column is a t value, never a whole count, so it is not read.
    rows = [
        ["Group", "N", "Mean", "SD"],
        ["Male", "10", "3.40", "0.50"],
        ["Female", "12", "3.25", "0.40"],
        ["Independent samples test", "", "", ""],
        ["Male", "2.31", "20", ".03"],
        ["Female", "2.29", "19", ".03"],
    ]
    table = TableBlock(page=8, rows=rows, source="native")
    layout = table_layout(table)
    assert layout.ends_at_new_block and len(layout.data_rows) == 3
    ns = [s.raw_text for s in extract_descriptive_stats([table]) if s.stat_name == "n"]
    assert ns == ["10", "12"]
