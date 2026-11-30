"""V-106 live-DB tests: the originality and reuse overview aggregates what
the originality check already stored, for the signed-in instructor only,
through each manuscript's newest completed check.
"""

import os
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError
from sqlalchemy import event, select, text

from app.config import Settings, get_settings
from app.dashboard.originality import get_originality_overview
from app.dashboard.schemas import OriginalityBand, OriginalitySort
from app.groups.service import UNSET_PROGRAM_FILTER
from app.models.enums import (
    CheckKind,
    CheckRunStatus,
    FlagSeverity,
    LibraryEntrySource,
    LibraryEntryStatus,
    ManuscriptOrigin,
    ResultOutcome,
)
from app.models.group import Group, Program
from app.models.instructor import Instructor
from app.models.library import LibraryEntry
from app.models.manuscript import Manuscript
from app.models.rubric import Rubric
from app.models.run import CheckResult, CheckRun, Flag

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = "veridical_originalityoverviewtest"

COMPARED = {
    "comparison_ran": True,
    "coverage_reason": None,
    "archive_size_n": 4,
    "corpus": "library",
}
EMPTY_LIBRARY = {
    "comparison_ran": True,
    "coverage_reason": "no_comparison_archive",
    "archive_size_n": 0,
    "corpus": "library",
    "n_flags": 0,
}


@pytest.fixture(scope="module")
def scratch_url():
    import asyncio

    from alembic import command
    from tests.test_schema import _admin_execute, _alembic_config, _swap_db

    base = os.environ["DATABASE_URL"]
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{SCRATCH_DB}"'))
    url = _swap_db(base, SCRATCH_DB)
    command.upgrade(_alembic_config(url), "head")
    yield url
    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))


@pytest.fixture()
async def engine(scratch_url):
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.db import sqlalchemy_url

    engine = create_async_engine(sqlalchemy_url(scratch_url))
    yield engine
    await engine.dispose()


@pytest.fixture()
def session_factory(engine):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    return async_sessionmaker(engine, expire_on_commit=False)


@pytest.fixture(autouse=True)
async def _clean_tables(session_factory):
    async with session_factory() as session:
        await session.execute(
            text(
                "TRUNCATE flag, readiness_report, check_result, check_run, criterion, rubric, "
                "library_entry, manuscript_group, manuscript, instructor RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
    yield


def _bands(medium: int = 2, high: int = 4) -> Settings:
    """Small cut-offs so a test needs a handful of findings, not dozens."""
    return get_settings().model_copy(
        update={
            "originality_overview_medium_min_passages": medium,
            "originality_overview_high_min_passages": high,
        }
    )


async def _instructor(session, name: str) -> Instructor:
    instructor = Instructor(email=f"{name}@demo.local", display_name=name)
    session.add(instructor)
    await session.commit()
    return instructor


async def _program(session, name: str) -> Program:
    program = await session.scalar(select(Program).where(Program.name == name))
    if program is None:
        program = Program(name=name)
        session.add(program)
        await session.commit()
    return program


async def _manuscript(session, instructor, label: str, *, program: str | None = None, **fields):
    group = Group(
        instructor_id=instructor.id,
        name=label,
        name_normalized=label.lower(),
        title=f"{label} capstone",
        program_id=(await _program(session, program)).id if program else None,
    )
    session.add(group)
    await session.flush()
    manuscript = Manuscript(
        instructor_id=instructor.id,
        group_label=label,
        group_id=group.id,
        file_ref=f"{label}.pdf",
        original_filename=f"{label}.pdf",
        **fields,
    )
    session.add(manuscript)
    await session.commit()
    return manuscript


async def _run(session, manuscript, *, status=CheckRunStatus.done) -> CheckRun:
    rubric = Rubric(instructor_id=manuscript.instructor_id, title="Format", source_file="r.pdf")
    session.add(rubric)
    await session.flush()
    run = CheckRun(manuscript_id=manuscript.id, rubric_id=rubric.id, status=status)
    session.add(run)
    await session.commit()
    return run


def _flag(kind: str, matched: int | None = None, *, state: str = "open") -> dict:
    return {"kind": kind, "matched": matched, "state": state}


async def _originality(session, run, flags=(), *, detail=COMPARED) -> CheckResult:
    result = CheckResult(
        check_run_id=run.id,
        criterion_id=None,
        kind=CheckKind.originality_reuse,
        outcome=ResultOutcome.passed,
        detail=detail,
    )
    session.add(result)
    await session.flush()
    for spec in flags:
        flag_detail = {"kind": spec["kind"]}
        if spec["matched"] is not None:
            flag_detail["matched_manuscript_id"] = spec["matched"]
        session.add(
            Flag(
                check_result_id=result.id,
                severity=FlagSeverity.med,
                evidence_excerpt="shared wording",
                page_anchor="p. 1",
                detail=flag_detail,
                overridden=spec["state"] == "set_aside",
                override_reason="Common template text" if spec["state"] == "set_aside" else None,
                finding_confirmed=spec["state"] == "confirmed",
            )
        )
    await session.commit()
    return result


async def _checked(
    session, instructor, label, flags=(), *, detail=COMPARED, program=None, **fields
):
    manuscript = await _manuscript(session, instructor, label, program=program, **fields)
    run = await _run(session, manuscript)
    await _originality(session, run, flags, detail=detail)
    return manuscript, run


async def _library_record(
    session, instructor, title: str, *, status=LibraryEntryStatus.active
) -> Manuscript:
    manuscript = Manuscript(
        instructor_id=instructor.id,
        group_label="Library",
        file_ref=f"{title}.pdf",
        original_filename=f"{title}.pdf",
        origin=ManuscriptOrigin.library_submission,
    )
    session.add(manuscript)
    await session.flush()
    session.add(
        LibraryEntry(
            manuscript_id=manuscript.id,
            source=LibraryEntrySource.library_submission,
            status=status,
            title=title,
        )
    )
    await session.commit()
    return manuscript


def _passages(n: int, matched: int, *, kind="reuse_high_similarity_passage", state="open"):
    return [_flag(kind, matched, state=state) for _ in range(n)]


def _reasons(counts) -> dict[str, int]:
    return {item.reason: item.count for item in counts.reasons}


def _band_counts(overview) -> dict[str, int]:
    return {item.band.value: item.manuscripts for item in overview.distribution}


async def test_empty_account_returns_zeros_not_an_error(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "empty")
        overview = await get_originality_overview(session, owner.id)

    summary = overview.summary
    assert summary.manuscripts_checked == summary.compared == 0
    assert summary.nothing_to_compare.total == summary.partly_compared.total == 0
    assert summary.manuscripts_with_open_findings == 0
    assert summary.findings.model_dump() == {"total": 0, "open": 0, "confirmed": 0, "set_aside": 0}
    assert all(level.total == 0 for level in summary.findings_by_level)
    assert summary.library.model_dump() == {
        "records_now": 0,
        "compared_against_min": None,
        "compared_against_max": None,
    }
    assert overview.not_included.total == 0
    assert _band_counts(overview) == {
        "none": 0,
        "low": 0,
        "medium": 0,
        "high": 0,
        "not_compared": 0,
    }
    assert overview.by_program == [] and overview.top_matched_records == []
    assert overview.manuscripts.items == [] and overview.manuscripts.total == 0


async def test_no_library_puts_every_manuscript_in_nothing_to_compare(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "nolibrary")
        await _checked(session, owner, "A", detail=EMPTY_LIBRARY)
        await _checked(session, owner, "B", detail=EMPTY_LIBRARY)
        # Saved before the check recorded a coverage reason.
        await _checked(session, owner, "C", detail={"archive_size_n": 0, "n_flags": 0})
        overview = await get_originality_overview(session, owner.id)

    summary = overview.summary
    assert summary.manuscripts_checked == 3
    assert summary.compared == 0
    assert summary.nothing_to_compare.total == 3
    assert _reasons(summary.nothing_to_compare) == {"no_comparison_archive": 3}
    assert summary.nothing_to_compare.reasons[0].label.startswith("No Library records")
    # No comparison ran, so there is no "compared against N" to report.
    assert summary.library.compared_against_min is None
    assert summary.library.records_now == 0
    assert _band_counts(overview)["not_compared"] == 3
    assert _band_counts(overview)["none"] == 0


async def test_scope_reasons_follow_what_the_check_recorded(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "scope")
        await _checked(session, owner, "Compared")
        await _checked(
            session,
            owner,
            "Partly",
            detail={**COMPARED, "coverage_reason": "reference_end_unclear", "archive_size_n": 9},
        )
        await _checked(
            session, owner, "NoText", detail={"comparison_ran": False, "archive_size_n": 0}
        )
        await _checked(
            session,
            owner,
            "Unreadable",
            detail={"comparison_ran": False, "coverage_reason": "source_reading_order_unresolved"},
        )
        await _checked(
            session,
            owner,
            "Refused",
            detail={
                "comparison_ran": False,
                "not_compared_reason": "reference_boundary_unclear",
                "archive_size_n": 0,
            },
        )
        await _checked(session, owner, "Blank", detail=None)
        overview = await get_originality_overview(session, owner.id)

    summary = overview.summary
    assert summary.manuscripts_checked == 6
    assert _reasons(summary.nothing_to_compare) == {
        "no_text": 1,
        "source_reading_order_unresolved": 1,
        "reference_boundary_unclear": 1,
        "not_recorded": 1,
    }
    assert summary.compared == 2
    assert _reasons(summary.partly_compared) == {"reference_end_unclear": 1}
    assert (summary.library.compared_against_min, summary.library.compared_against_max) == (4, 9)


async def test_mixed_levels_and_states_are_counted_once_each(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "mixed")
        source = await _library_record(session, owner, "Earlier capstone")
        heavy, heavy_run = await _checked(
            session,
            owner,
            "Heavy",
            [
                _flag("reuse_exact_duplicate", source.id),
                _flag("reuse_exact_duplicate_passage", source.id),
                _flag("reuse_exact_duplicate_passage", source.id, state="confirmed"),
                _flag("reuse_literal_overlap_passage", source.id),
                _flag("reuse_high_similarity_passage", source.id),
                _flag("reuse_high_similarity_chapter", source.id, state="set_aside"),
            ],
        )
        light, _ = await _checked(
            session, owner, "Light", [_flag("reuse_high_similarity_passage", source.id)]
        )
        resubmitted, _ = await _checked(
            session, owner, "Again", [_flag("reuse_same_instructor_resubmission", source.id)]
        )
        clean, _ = await _checked(session, owner, "Clean")
        overview = await get_originality_overview(session, owner.id, settings=_bands(2, 4))

    summary = overview.summary
    assert summary.manuscripts_checked == 4
    assert summary.manuscripts_with_open_findings == 3
    assert summary.findings.model_dump() == {"total": 8, "open": 6, "confirmed": 1, "set_aside": 1}
    by_level = {level.level: level for level in summary.findings_by_level}
    assert list(by_level) == ["exact_duplicate", "literal_overlap", "high_similarity", "same_work"]
    assert by_level["exact_duplicate"].model_dump(exclude={"level", "label"}) == {
        "total": 3,
        "open": 2,
        "confirmed": 1,
        "set_aside": 0,
    }
    assert by_level["high_similarity"].model_dump(exclude={"level", "label"}) == {
        "total": 3,
        "open": 2,
        "confirmed": 0,
        "set_aside": 1,
    }
    assert by_level["literal_overlap"].total == by_level["same_work"].total == 1

    # The lead about the same work lifts "Again" to High with no passages.
    assert _band_counts(overview) == {
        "none": 1,
        "low": 1,
        "medium": 0,
        "high": 2,
        "not_compared": 0,
    }
    assert [(b.band.value, b.min_passages, b.max_passages) for b in overview.distribution] == [
        ("none", 0, 0),
        ("low", 1, 1),
        ("medium", 2, 3),
        ("high", 4, None),
        ("not_compared", None, None),
    ]

    rows = {row.manuscript_id: row for row in overview.manuscripts.items}
    assert [row.manuscript_id for row in overview.manuscripts.items][0] == heavy.id
    assert rows[heavy.id].check_run_id == heavy_run.id
    assert rows[heavy.id].group_label == "Heavy"
    assert rows[heavy.id].title == "Heavy capstone"
    assert rows[heavy.id].matched_passage_count == 4
    assert rows[heavy.id].band == OriginalityBand.high
    assert rows[heavy.id].open_reuse_findings == 4
    assert rows[heavy.id].confirmed_reuse_findings == 1
    assert rows[heavy.id].set_aside_reuse_findings == 1
    assert rows[heavy.id].highest_level.level == "exact_duplicate"
    assert rows[light.id].highest_level.level == "high_similarity"
    assert rows[light.id].band == OriginalityBand.low
    assert rows[clean.id].highest_level is None
    assert rows[clean.id].band == OriginalityBand.none
    # A lead about the instructor's own earlier upload is counted as a
    # finding but its record is not listed as a matched source.
    assert rows[resubmitted.id].highest_level.level == "same_work"
    assert rows[resubmitted.id].open_reuse_findings == 1
    assert rows[resubmitted.id].top_matched_records == []
    assert [(r.record.manuscript_id, r.manuscripts) for r in overview.top_matched_records] == [
        (source.id, 2)
    ]


async def test_a_whole_document_or_section_finding_lifts_the_band(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "floors")
        source = await _library_record(session, owner, "Source")
        cases = {
            "WholeDocument": [_flag("reuse_exact_duplicate", source.id)],
            "Confirmed": [_flag("reuse_exact_duplicate_chapter", source.id, state="confirmed")],
            "Section": [_flag("reuse_high_similarity_chapter", source.id)],
            "SameWork": [_flag("reuse_same_instructor_resubmission", source.id)],
            "OnePassage": [_flag("reuse_literal_overlap_passage", source.id)],
            # A set-aside finding never lifts the band.
            "SetAside": [_flag("reuse_exact_duplicate", source.id, state="set_aside")],
            # The higher of the passage count and the finding's floor wins.
            "ManyPassages": [
                _flag("reuse_high_similarity", source.id),
                *_passages(4, source.id),
            ],
        }
        for label, flags in cases.items():
            await _checked(session, owner, label, flags)
        overview = await get_originality_overview(session, owner.id, settings=_bands(2, 4))

    rows = {row.group_label: row for row in overview.manuscripts.items}
    assert {label: row.band.value for label, row in rows.items()} == {
        "WholeDocument": "high",
        "Confirmed": "high",
        "Section": "medium",
        "SameWork": "high",
        "OnePassage": "low",
        "SetAside": "none",
        "ManyPassages": "high",
    }
    assert rows["WholeDocument"].matched_passage_count == 0
    assert rows["WholeDocument"].highest_level.level == "exact_duplicate"
    assert rows["WholeDocument"].band_label == "High"
    assert _band_counts(overview) == {
        "none": 1,
        "low": 1,
        "medium": 1,
        "high": 4,
        "not_compared": 0,
    }


async def test_nothing_to_compare_is_not_compared_never_band_none(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "notcompared")
        source = await _library_record(session, owner, "Source")
        await _checked(session, owner, "EmptyLibrary", detail=EMPTY_LIBRARY)
        await _checked(session, owner, "NoText", detail={"comparison_ran": False})
        await _checked(session, owner, "Clean")
        await _checked(session, owner, "OnePassage", _passages(1, source.id))
        await _checked(session, owner, "Several", _passages(2, source.id))
        await _checked(session, owner, "Whole", [_flag("reuse_exact_duplicate", source.id)])
        # No text was compared, but the same file was found in the
        # instructor's own Library: the lead still places the manuscript.
        await _checked(
            session,
            owner,
            "SameFile",
            [_flag("reuse_same_instructor_resubmission", source.id)],
            detail={"comparison_ran": False, "archive_size_n": 1},
        )
        settings = _bands(2, 4)
        overview = await get_originality_overview(session, owner.id, settings=settings)
        by_filter = {}
        for band in OriginalityBand:
            filtered = await get_originality_overview(
                session, owner.id, settings=settings, band=band, sort=OriginalitySort.group_asc
            )
            by_filter[band.value] = [row.group_label for row in filtered.manuscripts.items]
            assert filtered.manuscripts.total == len(by_filter[band.value])
            assert all(row.band == band for row in filtered.manuscripts.items)

    assert by_filter == {
        "none": ["Clean"],
        "low": ["OnePassage"],
        "medium": ["Several"],
        "high": ["SameFile", "Whole"],
        "not_compared": ["EmptyLibrary", "NoText"],
    }
    assert _band_counts(overview) == {
        "none": 1,
        "low": 1,
        "medium": 1,
        "high": 2,
        "not_compared": 2,
    }
    last = overview.distribution[-1]
    assert (last.band.value, last.label) == ("not_compared", "Not compared")
    assert (last.min_passages, last.max_passages) == (None, None)
    rows = {row.group_label: row for row in overview.manuscripts.items}
    assert rows["EmptyLibrary"].band_label == "Not compared"
    assert overview.summary.nothing_to_compare.total == 3


async def test_a_legacy_result_with_findings_counts_as_compared(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "legacy")
        source = await _library_record(session, owner, "Source")
        await _checked(session, owner, "WithFindings", _passages(1, source.id), detail={})
        await _checked(
            session, owner, "AllSetAside", _passages(1, source.id, state="set_aside"), detail={}
        )
        await _checked(session, owner, "Bare", detail={})
        overview = await get_originality_overview(session, owner.id, settings=_bands(2, 4))

    summary = overview.summary
    assert summary.manuscripts_checked == 3
    # Only the result with no finding at all is filed as not recorded.
    assert _reasons(summary.nothing_to_compare) == {"not_recorded": 1}
    assert summary.compared == 2
    rows = {row.group_label: row.band.value for row in overview.manuscripts.items}
    assert rows == {"WithFindings": "low", "AllSetAside": "none", "Bare": "not_compared"}


async def test_dismissed_findings_are_set_aside_never_open(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "dismissed")
        source = await _library_record(session, owner, "Source")
        manuscript, _ = await _checked(
            session, owner, "Reviewed", _passages(5, source.id, state="set_aside")
        )
        overview = await get_originality_overview(session, owner.id, settings=_bands(2, 4))

    summary = overview.summary
    assert summary.manuscripts_checked == 1
    assert summary.manuscripts_with_open_findings == 0
    assert summary.findings.model_dump() == {"total": 5, "open": 0, "confirmed": 0, "set_aside": 5}
    row = overview.manuscripts.items[0]
    assert row.manuscript_id == manuscript.id
    assert (row.open_reuse_findings, row.set_aside_reuse_findings) == (0, 5)
    # Passages the instructor set aside no longer hold the manuscript in a band.
    assert row.matched_passage_count == 0
    assert row.band == OriginalityBand.none
    assert row.highest_level is None
    assert row.top_matched_records == [] and overview.top_matched_records == []


async def test_only_the_latest_completed_run_counts(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "latest")
        source = await _library_record(session, owner, "Source")
        rechecked = await _manuscript(session, owner, "Rechecked")
        await _originality(session, await _run(session, rechecked), _passages(6, source.id))
        newest_done = await _run(session, rechecked)
        await _originality(session, newest_done, _passages(1, source.id))

        # A newer run that has not finished does not hide the completed one.
        rerunning = await _manuscript(session, owner, "Rerunning")
        completed = await _run(session, rerunning)
        await _originality(session, completed, _passages(2, source.id))
        await _run(session, rerunning, status=CheckRunStatus.semantic)
        overview = await get_originality_overview(session, owner.id, settings=_bands(2, 4))

    assert overview.summary.manuscripts_checked == 2
    assert overview.summary.findings.total == 3
    rows = {row.manuscript_id: row for row in overview.manuscripts.items}
    assert rows[rechecked.id].check_run_id == newest_done.id
    assert rows[rechecked.id].matched_passage_count == 1
    assert rows[rerunning.id].check_run_id == completed.id
    assert rows[rerunning.id].matched_passage_count == 2
    assert overview.top_matched_records[0].findings == 3


async def test_another_instructors_manuscripts_and_records_stay_private(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "owner")
        other = await _instructor(session, "other")
        own_record = await _library_record(session, owner, "My earlier capstone")
        foreign_record = await _library_record(session, other, "Their secret title")
        removed_record = await _library_record(
            session, owner, "Removed title", status=LibraryEntryStatus.removed
        )
        mine, _ = await _checked(
            session,
            owner,
            "Mine",
            [
                *_passages(2, foreign_record.id),
                *_passages(1, own_record.id),
                *_passages(1, removed_record.id),
            ],
            program="BSIT",
        )
        await _checked(session, other, "Theirs", _passages(7, own_record.id), program="BSCS")
        overview = await get_originality_overview(session, owner.id)
        theirs = await get_originality_overview(session, other.id)

    assert overview.summary.manuscripts_checked == 1
    assert overview.summary.findings.total == 4
    assert [row.manuscript_id for row in overview.manuscripts.items] == [mine.id]
    assert [p.program for p in overview.by_program] == ["BSIT"]

    records = {r.record.manuscript_id: r for r in overview.top_matched_records}
    assert records[foreign_record.id].record.model_dump() == {
        "manuscript_id": foreign_record.id,
        "label": f"Library record #{foreign_record.id}",
        "is_own": False,
        "in_library": True,
    }
    assert records[own_record.id].record.label == "My earlier capstone"
    assert records[own_record.id].record.is_own is True
    # A record that left the Library keeps only its number, and is still
    # marked as the instructor's own.
    assert records[removed_record.id].record.model_dump() == {
        "manuscript_id": removed_record.id,
        "label": f"Library record #{removed_record.id}",
        "is_own": True,
        "in_library": False,
    }
    # The other account's seven findings never raise this account's counts.
    assert records[own_record.id].manuscripts == 1
    assert records[own_record.id].findings == 1
    dumped = overview.model_dump_json()
    assert "Their secret title" not in dumped and "Theirs" not in dumped
    assert "Removed title" not in dumped

    # And the same record, seen from the other account, is opaque there.
    assert theirs.summary.findings.total == 7
    assert theirs.top_matched_records[0].record.label == f"Library record #{own_record.id}"
    assert "My earlier capstone" not in theirs.model_dump_json()


async def test_excluded_manuscripts_are_counted_with_their_reason(session_factory):
    now = datetime.now(UTC)
    async with session_factory() as session:
        owner = await _instructor(session, "excluded")
        source = await _library_record(session, owner, "Source")
        await _checked(session, owner, "Counted", _passages(1, source.id))
        await _checked(session, owner, "Purged", _passages(3, source.id), purged_at=now)
        await _checked(session, owner, "Dismissed", _passages(3, source.id), dismissed_at=now)
        no_result = await _manuscript(session, owner, "NoResult")
        await _run(session, no_result)
        await _manuscript(session, owner, "NeverChecked")
        # Both dismissed and purged: counted once, as dismissed from the desk.
        await _checked(
            session, owner, "Both", _passages(3, source.id), dismissed_at=now, purged_at=now
        )
        failed = await _manuscript(session, owner, "FailedRun")
        await _run(session, failed, status=CheckRunStatus.failed)
        overview = await get_originality_overview(session, owner.id)

    assert overview.summary.manuscripts_checked == 1
    assert overview.summary.findings.total == 1
    assert overview.manuscripts.total == 1
    assert overview.top_matched_records[0].findings == 1
    assert overview.not_included.total == 6
    assert _reasons(overview.not_included) == {
        "purged": 1,
        "dismissed_from_desk": 2,
        "no_originality_result": 1,
        "no_completed_check": 2,
    }
    assert all(reason.label != "Reason not recorded" for reason in overview.not_included.reasons)
    # Library submissions are not check uploads, so they appear nowhere here.
    assert overview.summary.manuscripts_checked + overview.not_included.total == 7


async def test_list_is_paginated_sorted_and_filtered(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "paging")
        source = await _library_record(session, owner, "Source")
        ids = {}
        for label, n, state, program in [
            ("Delta", 5, "open", "BSIT"),
            ("Alpha", 3, "open", "BSCS"),
            ("Charlie", 3, "confirmed", "BSIT"),
            ("Bravo", 1, "open", None),
            ("Echo", 0, "open", "BSIT"),
        ]:
            manuscript, _ = await _checked(
                session, owner, label, _passages(n, source.id, state=state), program=program
            )
            ids[label] = manuscript.id
        settings = _bands(2, 4)

        async def labels(**kwargs) -> list[str]:
            overview = await get_originality_overview(
                session, owner.id, settings=settings, **kwargs
            )
            return [row.group_label for row in overview.manuscripts.items]

        default = await get_originality_overview(session, owner.id, settings=settings)
        # Most matched first; equal counts fall back to open findings.
        assert [row.group_label for row in default.manuscripts.items] == [
            "Delta",
            "Alpha",
            "Charlie",
            "Bravo",
            "Echo",
        ]
        assert default.manuscripts.total == 5
        assert default.manuscripts.page_size == settings.originality_overview_default_page_size

        first = await get_originality_overview(
            session, owner.id, settings=settings, page=1, page_size=2
        )
        second = await get_originality_overview(
            session, owner.id, settings=settings, page=2, page_size=2
        )
        past_end = await get_originality_overview(
            session, owner.id, settings=settings, page=9, page_size=2
        )
        assert [row.group_label for row in first.manuscripts.items] == ["Delta", "Alpha"]
        assert [row.group_label for row in second.manuscripts.items] == ["Charlie", "Bravo"]
        assert (second.manuscripts.total, second.manuscripts.page) == (5, 2)
        assert past_end.manuscripts.items == [] and past_end.manuscripts.total == 5

        assert await labels(sort=OriginalitySort.fewest_matched) == [
            "Echo",
            "Bravo",
            "Charlie",
            "Alpha",
            "Delta",
        ]
        assert await labels(sort=OriginalitySort.most_open) == [
            "Delta",
            "Alpha",
            "Bravo",
            "Charlie",
            "Echo",
        ]
        assert await labels(sort=OriginalitySort.group_asc) == [
            "Alpha",
            "Bravo",
            "Charlie",
            "Delta",
            "Echo",
        ]
        assert await labels(sort=OriginalitySort.newest) == [
            "Echo",
            "Bravo",
            "Charlie",
            "Alpha",
            "Delta",
        ]

        assert await labels(program="BSIT") == ["Delta", "Charlie", "Echo"]
        assert await labels(program=UNSET_PROGRAM_FILTER) == ["Bravo"]
        assert await labels(program="No such program") == []
        assert await labels(band=OriginalityBand.medium) == ["Alpha", "Charlie"]
        assert await labels(band=OriginalityBand.none) == ["Echo"]
        assert await labels(band=OriginalityBand.medium, program="BSIT") == ["Charlie"]

        filtered = await get_originality_overview(
            session, owner.id, settings=settings, band=OriginalityBand.high
        )
        # A filter narrows the list only; the charts keep describing the account.
        assert filtered.manuscripts.total == 1
        assert filtered.summary.manuscripts_checked == 5
        assert _band_counts(filtered) == {
            "none": 1,
            "low": 1,
            "medium": 2,
            "high": 1,
            "not_compared": 0,
        }
        assert [
            (p.program, p.manuscripts_checked, p.manuscripts_with_open_findings)
            for p in filtered.by_program
        ] == [("BSCS", 1, 1), ("BSIT", 3, 1), (None, 1, 1)]


async def test_named_records_are_bounded_per_manuscript_and_overall(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session, "bounded")
        records = [await _library_record(session, owner, f"Source {i}") for i in range(4)]
        flags = [flag for i, record in enumerate(records) for flag in _passages(i + 1, record.id)]
        await _checked(session, owner, "Many", flags)
        settings = get_settings().model_copy(
            update={
                "originality_overview_top_records_limit": 3,
                "originality_overview_row_records_limit": 2,
            }
        )
        overview = await get_originality_overview(session, owner.id, settings=settings)

    assert [r.record.manuscript_id for r in overview.top_matched_records] == [
        records[3].id,
        records[2].id,
        records[1].id,
    ]
    row = overview.manuscripts.items[0]
    assert [(r.record.manuscript_id, r.findings) for r in row.top_matched_records] == [
        (records[3].id, 4),
        (records[2].id, 3),
    ]


async def test_statement_count_does_not_grow_with_manuscripts(session_factory, engine):
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    async def count_for(instructor_id: int) -> int:
        statements.clear()
        async with session_factory() as session:
            event.listen(engine.sync_engine, "before_cursor_execute", record)
            try:
                overview = await get_originality_overview(session, instructor_id)
            finally:
                event.remove(engine.sync_engine, "before_cursor_execute", record)
        assert overview.manuscripts.total == overview.summary.manuscripts_checked
        return len(statements)

    async with session_factory() as session:
        small = await _instructor(session, "small")
        large = await _instructor(session, "large")
        sources = [await _library_record(session, small, f"Source {i}") for i in range(3)]
        await _checked(session, small, "Only", _passages(2, sources[0].id))
        for i in range(12):
            await _checked(
                session,
                large,
                f"Group {i}",
                [flag for source in sources for flag in _passages(1 + i % 3, source.id)],
                program="BSIT" if i % 2 else None,
            )

    small_count = await count_for(small.id)
    large_count = await count_for(large.id)
    assert large_count == small_count
    assert small_count <= 6


def test_band_floors_must_be_in_order():
    with pytest.raises(ValidationError, match="originality_overview_medium_min_passages"):
        Settings(
            originality_overview_medium_min_passages=10,
            originality_overview_high_min_passages=10,
        )
    with pytest.raises(ValidationError, match="originality_overview_default_page_size"):
        Settings(
            originality_overview_default_page_size=50,
            originality_overview_max_page_size=20,
        )


async def test_scope_program_narrows_the_counts_as_well_as_the_list(session_factory):
    """The Overview's page-level filter: every figure describes one program's
    manuscripts, unlike `program`, which narrows only the list."""
    async with session_factory() as session:
        owner = await _instructor(session, "scoped")
        source = await _library_record(session, owner, "Source")
        await _checked(session, owner, "Delta", _passages(5, source.id), program="BSIT")
        await _checked(session, owner, "Alpha", _passages(1, source.id), program="BSCS")
        await _checked(session, owner, "Bravo", (), program=None)
        settings = _bands(2, 4)

        whole = await get_originality_overview(session, owner.id, settings=settings)
        assert whole.summary.manuscripts_checked == 3

        it = await get_originality_overview(
            session, owner.id, settings=settings, scope_program="BSIT"
        )
        assert it.summary.manuscripts_checked == 1
        assert _band_counts(it)["high"] == 1 and _band_counts(it)["low"] == 0
        assert [row.program for row in it.by_program] == ["BSIT"]
        assert [m.group_label for m in it.manuscripts.items] == ["Delta"]
        assert [r.manuscripts for r in it.top_matched_records] == [1]

        unset = await get_originality_overview(
            session, owner.id, settings=settings, scope_program=UNSET_PROGRAM_FILTER
        )
        assert unset.summary.manuscripts_checked == 1
        assert unset.top_matched_records == []
