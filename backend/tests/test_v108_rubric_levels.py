"""V-108: a performance scale the instructor writes on the criteria screen,
renaming a rubric, and the pass mark wording of the report and PDF.

The schema and wording tests need no database; the live tests use their own
scratch database, like the other rubric service tests."""

import os
import uuid
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from app.config import get_settings
from app.rubric.schemas import (
    CriterionIn,
    CriterionLevel,
    SetRubricFamilyTitleRequest,
    UpdateCriteriaRequest,
)

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)

SCRATCH_DB = "veridical_v9_f2"

TIP = [("Beginner", 1), ("Acceptable", 2), ("Proficient", 3), ("Exemplary", 4)]


def _scale(names=TIP, origin: str | None = "instructor") -> list[dict[str, Any]]:
    levels = []
    for index, (name, points) in enumerate(names, start=1):
        level: dict[str, Any] = {
            "level": index,
            "name": name,
            "descriptor": f"What {name.lower()} work looks like.",
            "points": points,
        }
        if origin:
            level["origin"] = origin
        levels.append(level)
    return levels


def _criterion(levels, **extra) -> CriterionIn:
    return CriterionIn(
        type="semantic", text="Findings are discussed", weight=1, levels=levels, **extra
    )


# --- what a saved scale must be ---------------------------------------------


def test_an_instructor_scale_is_stored_as_theirs_with_no_document_place():
    sent = _scale()
    sent[0]["source"] = {"match": "exact", "table": 1, "row": 2, "col": 2, "cell_text": "x"}
    criterion = _criterion(sent)
    assert [level.origin for level in criterion.levels] == ["instructor"] * 4
    assert all(level.source is None for level in criterion.levels)
    assert [level.points for level in criterion.levels] == [1, 2, 3, 4]


def test_one_level_marked_by_hand_makes_the_whole_scale_the_instructors():
    sent = _scale(origin=None)
    sent[2]["origin"] = "instructor"
    assert {level.origin for level in _criterion(sent).levels} == {"instructor"}


@pytest.mark.parametrize(
    ("levels", "message"),
    [
        (_scale(TIP[:1]), "at least two levels"),
        (_scale([("Low", 0), ("High", 0)]), "more than 0 points"),
        (_scale([("Good", 1), ("good", 2)]), "its own name"),
    ],
)
def test_a_hand_scale_follows_the_parser_rules_and_names_each_level(levels, message):
    with pytest.raises(ValidationError, match=message):
        _criterion(levels)


def test_points_and_level_count_are_bounded_by_configuration(monkeypatch):
    monkeypatch.setenv("RUBRIC_LEVEL_MAX_COUNT", "3")
    monkeypatch.setenv("RUBRIC_LEVEL_MAX_POINTS", "10")
    get_settings.cache_clear()
    try:
        with pytest.raises(ValidationError, match="at most 3 levels"):
            _criterion(_scale())
        with pytest.raises(ValidationError, match="at most 10 for one level"):
            _criterion(_scale([("Low", 1), ("High", 11)]))
        assert len(_criterion(_scale(TIP[:3])).levels) == 3
    finally:
        get_settings.cache_clear()


def test_levels_must_be_numbered_in_order():
    levels = _scale()
    levels[0]["level"], levels[1]["level"] = 2, 1
    with pytest.raises(ValidationError, match="numbered in order"):
        _criterion(levels)


def test_a_parsed_scale_round_trips_unchanged_and_an_empty_list_removes_it():
    parsed = _scale([("Weak", 1), ("Weak", 2)], origin=None)  # the parser allows a repeat
    criterion = _criterion(parsed)
    assert [level.origin for level in criterion.levels] == [None, None]
    assert "origin" not in criterion.levels[0].model_dump()
    assert _criterion([]).levels is None


def test_the_decomposer_answer_cannot_mark_a_level_as_written_by_hand():
    from app.rubric.schemas import ParsedLevel

    level = ParsedLevel.model_validate({**_scale()[0], "origin": "instructor"})
    assert "origin" not in level.model_dump()


def test_a_hand_scale_is_left_out_of_the_document_check():
    from app.rubric.issues import parsed_criterion

    row = SimpleNamespace(
        text="Findings",
        type=SimpleNamespace(value="semantic"),
        evidence=None,
        weight=Decimal("1"),
        levels=_scale(),
    )
    assert parsed_criterion(row).levels is None
    row.levels = _scale(origin=None)
    assert len(parsed_criterion(row).levels) == 4


@pytest.mark.parametrize(
    ("title", "saved"),
    [("  SO   Rubric, Research ", "SO Rubric, Research"), ("Format", "Format")],
)
def test_a_rubric_name_is_tidied(title, saved):
    assert SetRubricFamilyTitleRequest(title=title).title == saved


def test_a_rubric_name_cannot_be_blank_or_too_long(monkeypatch):
    with pytest.raises(ValidationError, match="Enter a name"):
        SetRubricFamilyTitleRequest(title="   ")
    monkeypatch.setenv("RUBRIC_TITLE_MAX_CHARS", "5")
    get_settings.cache_clear()
    try:
        with pytest.raises(ValidationError, match="at most 5 characters"):
            SetRubricFamilyTitleRequest(title="A long name")
    finally:
        get_settings.cache_clear()


# --- pass mark wording -------------------------------------------------------


def test_the_pass_mark_is_printed_out_of_100_with_the_rubrics_own_points():
    from app.report.rubric_sections import section_notes

    section = SimpleNamespace(
        max_points=16.0,
        n_levelled=4,
        n_decided=4,
        pass_mark=75.0,
        rating_basis="recorded",
        rating_basis_label="Recorded points",
        meets_pass_mark=True,
        pending_presentation_points=0.0,
        n_presentation_criteria=0,
    )
    notes = section_notes(section)
    assert notes[1] == (
        "Pass mark for this rubric: 75 out of 100 (12 of 16 points). "
        "The recorded rating reaches it."
    )
    assert not any("%" in note for note in notes)


# --- live: saving, locking, renaming ----------------------------------------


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
def session_factory(scratch_url):
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.db import sqlalchemy_url

    engine = create_async_engine(sqlalchemy_url(scratch_url))
    yield async_sessionmaker(engine, expire_on_commit=False)


async def _seed(session_factory, *, versions: int = 1):
    from app.models.instructor import Instructor
    from app.models.rubric import Criterion, Rubric

    async with session_factory() as session:
        instructor = Instructor(email=f"{uuid.uuid4()}@test.local", display_name="V108")
        session.add(instructor)
        await session.commit()
        family = uuid.uuid4()
        rubrics = []
        for version in range(1, versions + 1):
            rubric = Rubric(
                instructor_id=instructor.id,
                title="rubric_test.docx",
                source_file="r.docx",
                rubric_family_id=family,
                version=version,
            )
            session.add(rubric)
            await session.flush()
            session.add(
                Criterion(
                    rubric_id=rubric.id,
                    type="semantic",
                    text="Findings are discussed",
                    evidence=None,
                    weight=Decimal("1"),
                    position=0,
                    levels=None,
                )
            )
            rubrics.append(rubric)
        await session.commit()
        return instructor.id, family, [r.id for r in rubrics]


@live
async def test_an_instructor_writes_a_scale_for_a_criterion_parsed_without_one(session_factory):
    from app.rubric.schemas import RubricOut
    from app.rubric.service import get_rubric, update_criteria

    instructor_id, _, (rubric_id,) = await _seed(session_factory)
    async with session_factory() as session:
        rubric = await get_rubric(session, rubric_id, instructor_id)
        body = UpdateCriteriaRequest(
            criteria=[
                CriterionIn(
                    id=rubric.criteria[0].id,
                    type="semantic",
                    text="Findings are discussed",
                    weight=1,
                    levels=[CriterionLevel(**level) for level in _scale()],
                )
            ],
            expected_revision=rubric.revision,
        )
        saved = RubricOut.model_validate(
            await update_criteria(session, rubric_id, body, instructor_id)
        )
    levels = saved.criteria[0].levels
    assert [(level.name, level.points, level.origin) for level in levels] == [
        ("Beginner", 1, "instructor"),
        ("Acceptable", 2, "instructor"),
        ("Proficient", 3, "instructor"),
        ("Exemplary", 4, "instructor"),
    ]
    assert saved.parse_issue_details is None


@live
async def test_a_scale_on_a_version_a_check_used_is_refused(session_factory):
    from app.errors import RubricLockedError
    from app.models.manuscript import Manuscript
    from app.models.run import CheckRun
    from app.rubric.service import update_criteria

    instructor_id, _, (rubric_id,) = await _seed(session_factory)
    async with session_factory() as session:
        manuscript = Manuscript(instructor_id=instructor_id, group_label="G", file_ref="m.pdf")
        session.add(manuscript)
        await session.flush()
        session.add(CheckRun(manuscript_id=manuscript.id, rubric_id=rubric_id, status="done"))
        await session.commit()
    async with session_factory() as session:
        body = UpdateCriteriaRequest(criteria=[_criterion(_scale())])
        with pytest.raises(RubricLockedError):
            await update_criteria(session, rubric_id, body, instructor_id)


@live
async def test_renaming_names_every_version_and_is_recorded(session_factory):
    from app.errors import NotFoundError
    from app.models.audit import AuditLog
    from app.models.rubric import Rubric
    from app.rubric.service import set_rubric_family_title

    instructor_id, family, ids = await _seed(session_factory, versions=2)
    async with session_factory() as session:
        listed = await set_rubric_family_title(
            session, family, "SO Rubric, Research", instructor_id
        )
    assert {item.title for item in listed} == {"SO Rubric, Research"}
    async with session_factory() as session:
        titles = (await session.scalars(select(Rubric.title).where(Rubric.id.in_(ids)))).all()
        events = (
            await session.scalars(select(AuditLog).where(AuditLog.event_type == "rubric_renamed"))
        ).all()
    assert set(titles) == {"SO Rubric, Research"}
    assert any(event.payload["rubric_ids"] == sorted(ids) for event in events)
    other_instructor, _, _ = await _seed(session_factory)
    async with session_factory() as session:
        with pytest.raises(NotFoundError):
            await set_rubric_family_title(session, family, "Taken", other_instructor)
