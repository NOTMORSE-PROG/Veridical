"""V-101 live-DB tests: Student Outcome sets, criterion tags and the report
roll-up. The migration up and down over existing rubrics, ownership, the
replace and delete rules, tags through the criteria save and into a new
format version, and the roll-up in the report, the public share payload and
the PDF. Own scratch database per process.
"""

import asyncio
import json
import os
import time
from decimal import Decimal

import pytest
from sqlalchemy import select, text

from app.config import get_settings
from app.errors import (
    InvalidOutcomeTagsError,
    NotFoundError,
    OutcomeProgramConflictError,
    OutcomeTagsAfterDecisionError,
    RubricLockedError,
    StudentOutcomeInUseError,
    StudentOutcomesInvalidError,
)
from app.models.audit import AuditLog
from app.models.enums import (
    CheckKind,
    CheckRunStatus,
    CriterionScope,
    CriterionType,
    IngestStatus,
    ResultOutcome,
    RubricKind,
)
from app.models.group import Program
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckResult
from app.models.student_outcome import CheckRunOutcomeTag, criterion_student_outcome
from app.pipeline.service import create_check_run
from app.program_links import replace_rubric_programs
from app.report.export import build_report_pdf
from app.report.service import (
    aggregate_and_score,
    decide_report,
    get_report,
    get_report_export_data,
)
from app.report.so_rollup import so_rollup_copy
from app.rubric.schemas import CriterionIn, UpdateCriteriaRequest
from app.rubric.service import (
    create_rubric_from_upload,
    get_rubric,
    update_criteria,
    update_outcome_tags,
)
from app.share.service import create_share_link, get_shared_report
from app.so.schemas import (
    CriterionTagsIn,
    OutcomeIn,
    OutcomeTagsUpdate,
    SoSetCreate,
    SoSetUpdate,
)
from app.so.service import (
    create_set,
    delete_set,
    get_set,
    import_set,
    list_sets,
    replace_outcomes,
    update_set,
)
from app.so.snapshot import refresh_outcome_tags

live = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)
pytestmark = live

SCRATCH_DB = f"veridical_v101test_{os.getpid()}"

SCALE = [
    {"level": 1, "name": "Beginner", "descriptor": "no clear structure", "points": 1},
    {"level": 2, "name": "Acceptable", "descriptor": "states the topic", "points": 2},
    {"level": 3, "name": "Proficient", "descriptor": "states and previews", "points": 3},
    {"level": 4, "name": "Exemplary", "descriptor": "engaging and complete", "points": 4},
]


@pytest.fixture(scope="module")
def scratch_url():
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


@pytest.fixture(autouse=True)
async def _clean_tables(session_factory):
    async with session_factory() as session:
        await session.execute(
            text(
                "TRUNCATE check_run_outcome_tag, criterion_student_outcome, student_outcome, "
                "so_set, "
                "share_link, "
                "audit_log, readiness_report, check_result, check_run_rubric, check_run, "
                "criterion, rubric, manuscript, instructor RESTART IDENTITY CASCADE"
            )
        )
        await session.commit()
    yield


# --- helpers -----------------------------------------------------------------


async def _instructor(session) -> Instructor:
    instructor = Instructor(email=f"v101-{time.time_ns()}@test.local", display_name="V101 Test")
    session.add(instructor)
    await session.commit()
    # Detached so a test that rolls back after a refused save can still
    # read the id.
    session.expunge(instructor)
    return instructor


async def _manuscript(session, instructor: Instructor) -> Manuscript:
    manuscript = Manuscript(
        instructor_id=instructor.id,
        group_label="Group A",
        file_ref="x.pdf",
        ingest_status=IngestStatus.done,
    )
    session.add(manuscript)
    await session.commit()
    return manuscript


async def _rubric(session, instructor: Instructor, title: str, criteria: list[dict], **fields):
    program_id = fields.pop("program_id", None)
    rubric = Rubric(
        instructor_id=instructor.id,
        title=title,
        source_file="r.pdf",
        is_active=fields.pop("is_active", True),
        **fields,
    )
    session.add(rubric)
    await session.flush()
    await replace_rubric_programs(session, [rubric.id], [] if program_id is None else [program_id])
    await session.commit()
    rows = [
        Criterion(
            rubric_id=rubric.id,
            type=spec.get("type", CriterionType.semantic),
            text=spec["text"],
            evidence=None,
            weight=Decimal("1"),
            position=position,
            levels=spec.get("levels"),
            **({"scope": spec["scope"]} if "scope" in spec else {}),
        )
        for position, spec in enumerate(criteria)
    ]
    session.add_all(rows)
    await session.commit()
    for row in rows:
        await session.refresh(row)
    await session.refresh(rubric)
    return rubric, rows


async def _set(session, instructor, codes=("SO1", "SO2", "SO3"), **fields):
    body = SoSetCreate(
        title=fields.pop("title", "Outcomes"),
        outcomes=[OutcomeIn(code=code, title=f"Outcome {code}") for code in codes],
        **fields,
    )
    return await create_set(session, instructor.id, body, get_settings())


def _criteria_in(rubric, tags: dict[int, list[int]] | None = None) -> list[CriterionIn]:
    tags = tags or {}
    return [
        CriterionIn(
            id=c.id,
            type=c.type,
            text=c.text,
            evidence=c.evidence,
            weight=float(c.weight),
            levels=c.levels,
            **({"so_outcome_ids": tags[c.id]} if c.id in tags else {}),
        )
        for c in rubric.criteria
    ]


async def _tag(session, instructor, rubric_id: int, tags: dict[int, list[int]]):
    rubric = await get_rubric(session, rubric_id, instructor.id)
    return await update_criteria(
        session,
        rubric_id,
        UpdateCriteriaRequest(criteria=_criteria_in(rubric, tags)),
        instructor.id,
    )


async def _tag_rows(session) -> set[tuple[int, int]]:
    rows = await session.execute(select(criterion_student_outcome))
    return {tuple(row) for row in rows}


async def _events(session, event_type: str) -> list[dict]:
    rows = await session.scalars(select(AuditLog).where(AuditLog.event_type == event_type))
    return [row.payload for row in rows]


def _level_result(run_id: int, criterion: Criterion, ordinal: int, *, confirmed=True):
    level = SCALE[ordinal - 1]
    detail = {
        "basis": "llm",
        "verdict": level["name"],
        "level": {
            "name": level["name"],
            "ordinal": ordinal,
            "points": level["points"],
            "max_points": 4,
        },
    }
    if confirmed:
        detail["resolution"] = {"type": "mark_level", "reason": "Read it myself."}
    return CheckResult(
        check_run_id=run_id,
        criterion_id=criterion.id,
        kind=CheckKind.semantic,
        outcome=ResultOutcome.passed,
        score=Decimal(str(level["points"] / 4 * 100)),
        detail=detail,
    )


# --- migration ----------------------------------------------------------------


def test_migration_0053_goes_up_and_down_over_existing_rubrics():
    import asyncpg

    from alembic import command
    from tests.test_schema import _admin_execute, _alembic_config, _swap_db

    base = os.environ["DATABASE_URL"]
    name = f"veridical_v101mig_{os.getpid()}"
    url = _swap_db(base, name)
    cfg = _alembic_config(url)

    async def fetch(sql: str):
        conn = await asyncpg.connect(url)
        try:
            return await conn.fetch(sql)
        finally:
            await conn.close()

    async def tables() -> set[str]:
        rows = await fetch("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
        return {row["tablename"] for row in rows}

    asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{name}"'))
    asyncio.run(_admin_execute(base, f'CREATE DATABASE "{name}"'))
    try:
        command.upgrade(cfg, "0057")
        asyncio.run(
            fetch(
                "WITH i AS (INSERT INTO instructor (email, display_name) "
                "VALUES ('m@test.local', 'M') RETURNING id), "
                "r AS (INSERT INTO rubric (instructor_id, title, source_file) "
                "SELECT id, 'Existing', 'r.pdf' FROM i RETURNING id) "
                "INSERT INTO criterion (rubric_id, type, text, weight, position) "
                "SELECT id, 'semantic', 'Existing criterion', 1, 0 FROM r"
            )
        )

        command.upgrade(cfg, "0053")
        assert {"so_set", "student_outcome", "criterion_student_outcome"} <= asyncio.run(tables())
        asyncio.run(
            fetch(
                "WITH s AS (INSERT INTO so_set (instructor_id, title) "
                "SELECT id, 'Set' FROM instructor RETURNING id), "
                "o AS (INSERT INTO student_outcome (so_set_id, code, title, position) "
                "SELECT id, 'SO1', 'One', 0 FROM s RETURNING id) "
                "INSERT INTO criterion_student_outcome (criterion_id, student_outcome_id) "
                "SELECT c.id, o.id FROM criterion c, o"
            )
        )
        assert len(asyncio.run(fetch("SELECT * FROM criterion_student_outcome"))) == 1
        asyncio.run(
            fetch(
                "WITH m AS (INSERT INTO manuscript (instructor_id, group_label, file_ref) "
                "SELECT id, 'G', 'x.pdf' FROM instructor RETURNING id) "
                "INSERT INTO check_run (manuscript_id, rubric_id) "
                "SELECT m.id, r.id FROM m, rubric r"
            )
        )

        # 0053b copies today's tags to the existing check and records it.
        command.upgrade(cfg, "0053b")
        copied = asyncio.run(
            fetch("SELECT code, title, so_set_title, set_order FROM check_run_outcome_tag")
        )
        assert [tuple(row) for row in copied] == [("SO1", "One", "Set", 1)]
        audit = asyncio.run(
            fetch(
                "SELECT payload::text AS payload FROM audit_log "
                "WHERE event_type = 'so_tag_snapshot_backfilled'"
            )
        )
        assert [json.loads(row["payload"]) for row in audit] == [{"rows": 1, "check_runs": 1}]

        command.downgrade(cfg, "0057")
        assert not {"so_set", "student_outcome", "criterion_student_outcome"} & asyncio.run(
            tables()
        )
        kept = asyncio.run(
            fetch("SELECT r.title, c.text FROM rubric r JOIN criterion c ON c.rubric_id = r.id")
        )
        assert [(row["title"], row["text"]) for row in kept] == [("Existing", "Existing criterion")]

        command.upgrade(cfg, "head")
        assert "so_set" in asyncio.run(tables())
    finally:
        asyncio.run(_admin_execute(base, f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


# --- sets: create, read, own -------------------------------------------------


async def test_a_new_set_keeps_its_outcomes_in_the_order_given_and_is_audited(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)

        created = await _set(session, instructor, codes=("B", "A", "C"))

        assert [(o.code, o.position) for o in created.outcomes] == [("B", 0), ("A", 1), ("C", 2)]
        events = await _events(session, "so_set_created")
        assert events == [
            {
                "instructor_id": instructor.id,
                "so_set_id": created.id,
                "program_ids": [],
                "outcome_ids": [o.id for o in created.outcomes],
                "source": "typed",
            }
        ]


async def test_a_typed_list_with_duplicate_codes_is_refused_row_by_row(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)

        with pytest.raises(StudentOutcomesInvalidError) as excinfo:
            await _set(session, instructor, codes=("SO1", "so1", ""))

        assert [(e["row"], e["field"]) for e in excinfo.value.details["errors"]] == [
            (2, "code"),
            (3, "code"),
        ]


async def test_another_instructors_set_reads_as_not_found_everywhere(session_factory):
    async with session_factory() as session:
        owner = await _instructor(session)
        stranger = await _instructor(session)
        so_set = await _set(session, owner)
        settings = get_settings()

        with pytest.raises(NotFoundError):
            await get_set(session, so_set.id, stranger.id)
        with pytest.raises(NotFoundError):
            await update_set(session, so_set.id, stranger.id, SoSetUpdate(title="x"), settings)
        with pytest.raises(NotFoundError):
            await replace_outcomes(session, so_set.id, stranger.id, [], settings, force=True)
        with pytest.raises(NotFoundError):
            await delete_set(session, so_set.id, stranger.id, force=True)
        assert (await list_sets(session, stranger.id, page=1, page_size=10)).total == 0
        assert (await get_set(session, so_set.id, owner.id)).title == "Outcomes"


async def test_the_list_is_paginated_newest_first_with_counts(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        first = await _set(session, instructor, title="First", codes=("A",))
        second = await _set(session, instructor, title="Second", codes=("A", "B"))
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [second.outcomes[1].id]})

        page_one = await list_sets(session, instructor.id, page=1, page_size=1)
        page_two = await list_sets(session, instructor.id, page=2, page_size=1)

        assert page_one.total == 2
        assert [(s.id, s.outcome_count, s.tagged_criteria_count) for s in page_one.items] == [
            (second.id, 2, 1)
        ]
        assert [s.id for s in page_two.items] == [first.id]


async def test_renaming_a_set_and_tying_it_to_a_program(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        program = Program(name=f"P-{time.time_ns()}")
        session.add(program)
        await session.commit()
        so_set = await _set(session, instructor)

        updated = await update_set(
            session,
            so_set.id,
            instructor.id,
            SoSetUpdate(title="  Renamed  ", program_id=program.id),
            get_settings(),
        )

        assert (updated.title, updated.program_id, updated.program) == (
            "Renamed",
            program.id,
            program.name,
        )
        assert (await _events(session, "so_set_changed"))[0]["fields"] == ["title", "program_ids"]


# --- replacing outcomes ----------------------------------------------------------


async def test_replacing_outcomes_keeps_ids_and_tags_for_unchanged_codes(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor, codes=("SO1", "SO2"))
        so1, so2 = so_set.outcomes
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [so1.id]})

        result = await replace_outcomes(
            session,
            so_set.id,
            instructor.id,
            [
                OutcomeIn(code="SO0", title="New first"),
                OutcomeIn(code="so1", title="Retitled"),
                OutcomeIn(code="SO2", title=so2.title),
            ],
            get_settings(),
            force=False,
        )

        after = {o.code: o for o in result.so_set.outcomes}
        assert after["so1"].id == so1.id
        assert after["so1"].title == "Retitled"
        assert after["SO2"].id == so2.id
        assert [o.code for o in result.so_set.outcomes] == ["SO0", "so1", "SO2"]
        assert (result.removed_outcome_ids, result.removed_tag_count) == ([], 0)
        assert await _tag_rows(session) == {(rows[0].id, so1.id)}


async def test_an_outcome_named_by_id_keeps_its_tags_when_its_code_changes(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor, codes=("SO1", "SO2"))
        so1, so2 = so_set.outcomes
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [so1.id, so2.id]})

        # Swapping two codes is one save; the code check runs at commit.
        result = await replace_outcomes(
            session,
            so_set.id,
            instructor.id,
            [
                OutcomeIn(id=so1.id, code="SO2", title="Was one"),
                OutcomeIn(id=so2.id, code="SO1", title="Was two"),
            ],
            get_settings(),
            force=False,
        )

        assert [(o.id, o.code) for o in result.so_set.outcomes] == [
            (so1.id, "SO2"),
            (so2.id, "SO1"),
        ]
        assert len(await _tag_rows(session)) == 2


async def test_naming_an_outcome_of_another_set_is_refused(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        first = await _set(session, instructor, codes=("A",))
        other = await _set(session, instructor, codes=("B",))

        with pytest.raises(StudentOutcomesInvalidError) as excinfo:
            await replace_outcomes(
                session,
                first.id,
                instructor.id,
                [OutcomeIn(id=other.outcomes[0].id, code="B", title="x")],
                get_settings(),
                force=False,
            )

        assert excinfo.value.details["errors"][0]["field"] == "id"


async def test_removing_a_used_outcome_is_refused_then_force_removes_its_tags(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor, codes=("SO1", "SO2"))
        so1, so2 = so_set.outcomes
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}, {"text": "b"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [so2.id], rows[1].id: [so2.id]})
        keep_first = [OutcomeIn(code="SO1", title=so1.title)]

        with pytest.raises(StudentOutcomeInUseError) as excinfo:
            await replace_outcomes(
                session, so_set.id, instructor.id, keep_first, get_settings(), force=False
            )
        assert excinfo.value.details == {"outcome_ids": [so2.id], "tag_count": 2}
        await session.rollback()
        assert len(await _tag_rows(session)) == 2

        result = await replace_outcomes(
            session, so_set.id, instructor.id, keep_first, get_settings(), force=True
        )

        assert (result.removed_outcome_ids, result.removed_tag_count) == ([so2.id], 2)
        assert await _tag_rows(session) == set()
        change = (await _events(session, "so_set_changed"))[-1]
        assert change["removed_outcome_ids"] == [so2.id]
        assert change["removed_tag_count"] == 2


async def test_deleting_a_set_with_tags_needs_force_and_says_how_many(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor, codes=("SO1",))
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [so_set.outcomes[0].id]})

        with pytest.raises(StudentOutcomeInUseError):
            await delete_set(session, so_set.id, instructor.id, force=False)
        await session.rollback()

        deleted = await delete_set(session, so_set.id, instructor.id, force=True)

        assert (deleted.deleted_so_set_id, deleted.removed_tag_count) == (so_set.id, 1)
        assert await _tag_rows(session) == set()
        with pytest.raises(NotFoundError):
            await get_set(session, so_set.id, instructor.id)
        assert (await _events(session, "so_set_deleted"))[0]["removed_tag_count"] == 1


async def test_an_outcome_tagging_a_checked_version_can_be_removed_with_force(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        so_set = await _set(session, instructor, codes=("SO1", "SO2"))
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [so_set.outcomes[0].id]})
        run = await create_check_run(session, instructor.id, manuscript.id, rubric.id)

        deleted = await delete_set(session, so_set.id, instructor.id, force=True)

        assert deleted.removed_tag_count == 1
        # The check's copy keeps the label; only the link to the outcome goes.
        copy = (
            await session.execute(
                select(CheckRunOutcomeTag.code, CheckRunOutcomeTag.outcome_id).where(
                    CheckRunOutcomeTag.check_run_id == run.id
                )
            )
        ).all()
        assert [tuple(row) for row in copy] == [("SO1", None)]


# --- tags on criteria -------------------------------------------------------------


async def test_tags_are_saved_with_the_criteria_and_returned_on_the_rubric(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor)
        so1, so2, _ = so_set.outcomes
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}, {"text": "b"}])

        saved = await _tag(session, instructor, rubric.id, {rows[0].id: [so2.id, so1.id, so2.id]})

        tags = [[(t.id, t.code, t.so_set_id) for t in c.student_outcomes] for c in saved.criteria]
        assert tags == [[(so1.id, "SO1", so_set.id), (so2.id, "SO2", so_set.id)], []]
        events = await _events(session, "so_tags_changed")
        assert events == [
            {
                "instructor_id": instructor.id,
                "rubric_id": rubric.id,
                "changes": [
                    {"criterion_id": rows[0].id, "added": sorted([so1.id, so2.id]), "removed": []}
                ],
            }
        ]


async def test_a_save_without_tag_ids_keeps_tags_and_an_empty_list_clears_them(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor)
        so1 = so_set.outcomes[0]
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}, {"text": "b"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [so1.id], rows[1].id: [so1.id]})
        current = await get_rubric(session, rubric.id, instructor.id)
        criteria = _criteria_in(current)
        criteria[1] = criteria[1].model_copy(update={"so_outcome_ids": []})
        criteria.append(CriterionIn(type="semantic", text="Added by hand", weight=1))

        saved = await update_criteria(
            session, rubric.id, UpdateCriteriaRequest(criteria=criteria), instructor.id
        )

        assert [[t.code for t in c.student_outcomes] for c in saved.criteria] == [
            ["SO1"],
            [],
            [],
        ]


async def test_a_tag_to_another_instructors_outcome_is_refused_and_nothing_is_saved(
    session_factory,
):
    async with session_factory() as session:
        owner = await _instructor(session)
        stranger = await _instructor(session)
        theirs = await _set(session, stranger)
        rubric, rows = await _rubric(session, owner, "Paper", [{"text": "a"}])
        rubric_id = rubric.id
        current = await get_rubric(session, rubric.id, owner.id)
        criteria = _criteria_in(current, {rows[0].id: [theirs.outcomes[0].id]})
        criteria[0] = criteria[0].model_copy(update={"text": "Edited"})

        with pytest.raises(InvalidOutcomeTagsError) as excinfo:
            await update_criteria(
                session, rubric.id, UpdateCriteriaRequest(criteria=criteria), owner.id
            )
        await session.rollback()

        assert excinfo.value.details == {
            "outcome_ids": [theirs.outcomes[0].id],
            "reason": "not_found",
        }
        assert (await get_rubric(session, rubric_id, owner.id)).criteria[0].text == "a"
        assert await _tag_rows(session) == set()


async def test_a_tag_from_a_set_for_another_program_is_refused(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        cs = Program(name=f"CS-{time.time_ns()}")
        it = Program(name=f"IT-{time.time_ns()}")
        session.add_all([cs, it])
        await session.commit()
        it_set = await _set(session, instructor, program_id=it.id)
        any_set = await _set(session, instructor, codes=("X1",))
        rubric, rows = await _rubric(
            session, instructor, "Paper", [{"text": "a"}], program_id=cs.id
        )
        rubric_id, row_id = rubric.id, rows[0].id

        with pytest.raises(InvalidOutcomeTagsError) as excinfo:
            await _tag(session, instructor, rubric_id, {row_id: [it_set.outcomes[0].id]})
        await session.rollback()
        assert excinfo.value.details["reason"] == "program_mismatch"

        # A set with no program may tag any format.
        saved = await _tag(session, instructor, rubric_id, {row_id: [any_set.outcomes[0].id]})
        assert [t.code for t in saved.criteria[0].student_outcomes] == ["X1"]


async def test_tying_a_set_to_a_program_is_refused_while_it_tags_another_programs_format(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        cs = Program(name=f"CS-{time.time_ns()}")
        it = Program(name=f"IT-{time.time_ns()}")
        session.add_all([cs, it])
        await session.commit()
        so_set = await _set(session, instructor)
        rubric, rows = await _rubric(
            session, instructor, "Paper", [{"text": "a"}], program_id=cs.id
        )
        await _tag(session, instructor, rubric.id, {rows[0].id: [so_set.outcomes[0].id]})

        with pytest.raises(OutcomeProgramConflictError) as excinfo:
            await update_set(
                session, so_set.id, instructor.id, SoSetUpdate(program_id=it.id), get_settings()
            )
        assert excinfo.value.details["conflicts"] == [
            {
                "criterion_id": rows[0].id,
                "outcome_id": so_set.outcomes[0].id,
                "so_set_id": so_set.id,
            }
        ]


async def test_tags_stay_editable_on_a_used_version_and_only_new_checks_see_them(
    session_factory,
):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        so_set = await _set(session, instructor)
        so1 = so_set.outcomes[0]
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        rubric_id, row_id, manuscript_id = rubric.id, rows[0].id, manuscript.id
        first = await create_check_run(session, instructor.id, manuscript_id, rubric_id)
        first.status = CheckRunStatus.done
        await session.commit()

        # The other criterion fields stay locked on a used version.
        with pytest.raises(RubricLockedError):
            await _tag(session, instructor, rubric_id, {row_id: [so1.id]})
        await session.rollback()

        saved = await update_outcome_tags(
            session,
            rubric_id,
            OutcomeTagsUpdate(
                criteria=[CriterionTagsIn(criterion_id=row_id, so_outcome_ids=[so1.id])]
            ),
            instructor.id,
        )
        assert [t.code for t in saved.criteria[0].student_outcomes] == ["SO1"]
        assert (await _events(session, "so_tags_changed"))[0]["rubric_id"] == rubric_id

        second = await create_check_run(session, instructor.id, manuscript_id, rubric_id)

        copies = (
            await session.execute(select(CheckRunOutcomeTag.check_run_id, CheckRunOutcomeTag.code))
        ).all()
        assert [tuple(row) for row in copies] == [(second.id, "SO1")]


async def test_the_tags_endpoint_refuses_a_criterion_of_another_rubric(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor)
        rubric, _ = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        _, other_rows = await _rubric(session, instructor, "Other", [{"text": "b"}])

        with pytest.raises(NotFoundError):
            await update_outcome_tags(
                session,
                rubric.id,
                OutcomeTagsUpdate(
                    criteria=[
                        CriterionTagsIn(
                            criterion_id=other_rows[0].id,
                            so_outcome_ids=[so_set.outcomes[0].id],
                        )
                    ]
                ),
                instructor.id,
            )


async def test_a_check_copies_its_tags_when_it_starts(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        so_set = await _set(session, instructor, codes=("B", "A"), title="Program list")
        b, a = so_set.outcomes
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "x"}, {"text": "y"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [a.id, b.id], rows[1].id: [a.id]})

        run = await create_check_run(session, instructor.id, manuscript.id, rubric.id)

        copy = (
            await session.execute(
                select(
                    CheckRunOutcomeTag.criterion_id,
                    CheckRunOutcomeTag.code,
                    CheckRunOutcomeTag.title,
                    CheckRunOutcomeTag.so_set_title,
                    CheckRunOutcomeTag.outcome_id,
                    CheckRunOutcomeTag.set_order,
                    CheckRunOutcomeTag.outcome_position,
                )
                .where(CheckRunOutcomeTag.check_run_id == run.id)
                .order_by(CheckRunOutcomeTag.criterion_id, CheckRunOutcomeTag.code)
            )
        ).all()
        assert [tuple(row) for row in copy] == [
            (rows[0].id, "A", "Outcome A", "Program list", a.id, 1, 1),
            (rows[0].id, "B", "Outcome B", "Program list", b.id, 1, 0),
            (rows[1].id, "A", "Outcome A", "Program list", a.id, 1, 1),
        ]


async def test_a_family_program_change_is_refused_while_tags_from_another_program_remain(
    session_factory,
):
    from app.rubric.service import set_rubric_family_program

    async with session_factory() as session:
        instructor = await _instructor(session)
        cs = Program(name=f"CS-{time.time_ns()}")
        it = Program(name=f"IT-{time.time_ns()}")
        session.add_all([cs, it])
        await session.commit()
        cs_id, it_id = cs.id, it.id
        it_set = await _set(session, instructor, program_id=it_id)
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a"}])
        await _tag(session, instructor, rubric.id, {rows[0].id: [it_set.outcomes[0].id]})
        family_id, rubric_id, row_id = rubric.rubric_family_id, rubric.id, rows[0].id

        with pytest.raises(OutcomeProgramConflictError) as excinfo:
            await set_rubric_family_program(session, family_id, [cs_id], instructor.id)
        await session.rollback()

        assert excinfo.value.details["conflicts"] == [
            {"criterion_id": row_id, "outcome_id": it_set.outcomes[0].id, "so_set_id": it_set.id}
        ]
        assert (await session.get(Rubric, rubric_id)).program_id is None
        # The matching program is accepted.
        await set_rubric_family_program(session, family_id, [it_id], instructor.id)


async def test_a_new_format_version_carries_scope_and_tags_for_the_same_criteria(
    session_factory, tmp_path, monkeypatch
):
    from tests.test_rubric_versioning import SCRIPTED_RESPONSE, SpyLLM, _chunks, _rubric_pdf

    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    settings = get_settings()
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor)
        so1, so2, _ = so_set.outcomes
        path = _rubric_pdf(tmp_path)
        v1 = await create_rubric_from_upload(
            session,
            _chunks(path),
            "rubric.pdf",
            "Format",
            SpyLLM(SCRIPTED_RESPONSE),
            settings,
            instructor_id=instructor.id,
        )
        v1 = await get_rubric(session, v1.id, instructor.id)
        v1_second_id, v1_second_text = v1.criteria[1].id, v1.criteria[1].text
        criteria = _criteria_in(v1, {v1.criteria[0].id: [so1.id], v1.criteria[1].id: [so2.id]})
        criteria[1] = criteria[1].model_copy(update={"scope": "presentation"})
        await update_criteria(
            session, v1.id, UpdateCriteriaRequest(criteria=criteria), instructor.id
        )
        changed = {
            "criteria": [
                SCRIPTED_RESPONSE["criteria"][0],
                {**SCRIPTED_RESPONSE["criteria"][1], "text": "A reworded requirement"},
            ]
        }

        v2 = await create_rubric_from_upload(
            session,
            _chunks(path),
            "rubric.pdf",
            "Format",
            SpyLLM(changed),
            settings,
            instructor_id=instructor.id,
            family_id=v1.rubric_family_id,
        )

        v2 = await get_rubric(session, v2.id, instructor.id)
        assert v2.version == 2
        carried = [(c.text, c.scope.value, [t.id for t in c.student_outcomes]) for c in v2.criteria]
        assert carried == [
            ("Has an abstract", "paper", [so1.id]),
            ("A reworded requirement", "paper", []),
        ]
        report = v2.tag_carry_report
        assert report["from_rubric_id"] == v1.id
        assert (report["carried_count"], report["not_carried_count"]) == (1, 1)
        assert report["not_carried"] == [
            {"criterion_id": v1_second_id, "text": v1_second_text, "reason": "no_match"}
        ]
        carried_event = (await _events(session, "so_tags_changed"))[-1]
        assert carried_event["carried_from_rubric_id"] == v1.id
        # The earlier version keeps its own tags.
        v1_again = await get_rubric(session, v1.id, instructor.id)
        assert [[t.id for t in c.student_outcomes] for c in v1_again.criteria] == [
            [so1.id],
            [so2.id],
        ]


async def test_a_new_version_carries_presentation_scope_for_an_identical_criterion(
    session_factory, tmp_path, monkeypatch
):
    from tests.test_rubric_versioning import SCRIPTED_RESPONSE, SpyLLM, _chunks, _rubric_pdf

    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    settings = get_settings()
    async with session_factory() as session:
        instructor = await _instructor(session)
        path = _rubric_pdf(tmp_path)
        v1 = await create_rubric_from_upload(
            session,
            _chunks(path),
            "rubric.pdf",
            "Format",
            SpyLLM(SCRIPTED_RESPONSE),
            settings,
            instructor_id=instructor.id,
        )
        v1 = await get_rubric(session, v1.id, instructor.id)
        criteria = _criteria_in(v1)
        criteria[1] = criteria[1].model_copy(update={"scope": "presentation"})
        await update_criteria(
            session, v1.id, UpdateCriteriaRequest(criteria=criteria), instructor.id
        )

        v2 = await create_rubric_from_upload(
            session,
            _chunks(path),
            "rubric.pdf",
            "Format",
            SpyLLM(SCRIPTED_RESPONSE),
            settings,
            instructor_id=instructor.id,
            family_id=v1.rubric_family_id,
        )

        v2 = await get_rubric(session, v2.id, instructor.id)
        assert [c.scope.value for c in v2.criteria] == ["paper", "presentation"]


async def _upload_version(session, tmp_path, instructor, response, *, family_id=None):
    from tests.test_rubric_versioning import SpyLLM, _chunks, _rubric_pdf

    rubric = await create_rubric_from_upload(
        session,
        _chunks(_rubric_pdf(tmp_path)),
        "rubric.pdf",
        "Format",
        SpyLLM(response),
        get_settings(),
        instructor_id=instructor.id,
        family_id=family_id,
    )
    return await get_rubric(session, rubric.id, instructor.id)


def _response(*texts):
    return {
        "criteria": [
            {"text": text, "type": "semantic", "evidence_needed": "x", "weight": 1}
            for text in texts
        ]
    }


async def test_carrying_ignores_trailing_punctuation_and_reports_duplicates(
    session_factory, tmp_path, monkeypatch
):
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    async with session_factory() as session:
        instructor = await _instructor(session)
        so_set = await _set(session, instructor)
        so1, so2, so3 = so_set.outcomes
        v1 = await _upload_version(
            session,
            tmp_path,
            instructor,
            _response("States the problem clearly", "Cites sources", "Has a timeline"),
        )
        await _tag(
            session,
            instructor,
            v1.id,
            {
                v1.criteria[0].id: [so1.id],
                v1.criteria[1].id: [so2.id],
                v1.criteria[2].id: [so3.id],
            },
        )

        v2 = await _upload_version(
            session,
            tmp_path,
            instructor,
            # A full stop and a double space added; the second criterion now
            # appears twice; the third is gone.
            _response("States  the problem clearly.", "Cites sources", "cites sources"),
            family_id=v1.rubric_family_id,
        )

        assert [[t.id for t in c.student_outcomes] for c in v2.criteria] == [[so1.id], [], []]
        report = v2.tag_carry_report
        assert (report["carried_count"], report["not_carried_count"]) == (1, 2)
        assert [(item["text"], item["reason"]) for item in report["not_carried"]] == [
            ("Cites sources", "ambiguous"),
            ("Has a timeline", "no_match"),
        ]


async def test_carried_tags_from_another_programs_set_are_dropped_and_reported(
    session_factory, tmp_path, monkeypatch
):
    from app.rubric.service import set_rubric_family_program

    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    async with session_factory() as session:
        instructor = await _instructor(session)
        it = Program(name=f"IT-{time.time_ns()}")
        cs = Program(name=f"CS-{time.time_ns()}")
        session.add_all([it, cs])
        await session.commit()
        it_id, cs_id = it.id, cs.id
        it_set = await _set(session, instructor, codes=("I1",), program_id=it_id)
        any_set = await _set(session, instructor, codes=("A1",))
        v1 = await _upload_version(session, tmp_path, instructor, _response("Has an abstract"))
        await _tag(session, instructor, v1.id, {v1.criteria[0].id: [any_set.outcomes[0].id]})
        await set_rubric_family_program(session, v1.rubric_family_id, [cs_id], instructor.id)
        # A tag that no longer passes the program check, as an older
        # database could hold it.
        await session.execute(
            criterion_student_outcome.insert().values(
                criterion_id=v1.criteria[0].id, student_outcome_id=it_set.outcomes[0].id
            )
        )
        await session.commit()

        v2 = await _upload_version(
            session,
            tmp_path,
            instructor,
            _response("Has an abstract"),
            family_id=v1.rubric_family_id,
        )

        assert [t.code for t in v2.criteria[0].student_outcomes] == ["A1"]
        assert v2.tag_carry_report["not_carried"][0]["reason"] == "outcome_not_allowed"


async def test_import_from_the_placeholder_fixture_names_the_set_after_the_file(session_factory):
    from pathlib import Path

    data = (Path(__file__).parent / "fixtures" / "so_placeholder.csv").read_bytes()
    async with session_factory() as session:
        instructor = await _instructor(session)

        created = await import_set(
            session,
            instructor.id,
            data,
            filename="so_placeholder.csv",
            content_type="text/csv",
            title=None,
            program_ids=None,
            settings=get_settings(),
        )

        assert created.title == "so_placeholder"
        assert [o.code for o in created.outcomes] == ["SO1", "SO2", "SO3", "SO4", "SO5"]
        assert (await _events(session, "so_set_created"))[0]["source"] == "csv"


# --- the report roll-up ------------------------------------------------------------


async def _two_rubric_run(session, *, confirmed=True, decide=False):
    """A finished check on two rubrics. Paper rubric: criteria a (4 points
    recorded) and b (3) and a presentation criterion; outcomes rubric:
    criterion c (2). Tags: a and c to SO1, a and b to SO2 (a counts twice),
    the presentation criterion to SO2; the second criterion of the outcomes
    rubric is untagged."""
    instructor = await _instructor(session)
    manuscript = await _manuscript(session, instructor)
    so_set = await _set(session, instructor, codes=("SO1", "SO2", "SO3"))
    so1, so2, _ = so_set.outcomes
    paper, paper_rows = await _rubric(
        session,
        instructor,
        "Paper rubric",
        [
            {"text": "a", "levels": SCALE},
            {"text": "b", "levels": SCALE},
            {"text": "talk", "levels": SCALE, "scope": CriterionScope.presentation},
        ],
    )
    outcomes, outcome_rows = await _rubric(
        session,
        instructor,
        "Outcomes rubric",
        [{"text": "c", "levels": SCALE}, {"text": "d", "levels": SCALE}],
        kind=RubricKind.student_outcome,
    )
    await _tag(
        session,
        instructor,
        paper.id,
        {
            paper_rows[0].id: [so1.id, so2.id],
            paper_rows[1].id: [so2.id],
            paper_rows[2].id: [so2.id],
        },
    )
    await _tag(session, instructor, outcomes.id, {outcome_rows[0].id: [so1.id]})
    run = await create_check_run(
        session, instructor.id, manuscript.id, rubric_ids=[paper.id, outcomes.id]
    )
    run.status = CheckRunStatus.done
    session.add_all(
        [
            _level_result(run.id, paper_rows[0], 4, confirmed=confirmed),
            _level_result(run.id, paper_rows[1], 3, confirmed=confirmed),
            _level_result(run.id, outcome_rows[0], 2, confirmed=confirmed),
            _level_result(run.id, outcome_rows[1], 1, confirmed=confirmed),
        ]
    )
    await session.commit()
    await aggregate_and_score(session, run.id, commit=True)
    if decide:
        await decide_report(session, run.id, instructor.id, "returned", None, expected_revision=0)
    return instructor, run, so_set


async def test_report_rolls_points_up_per_outcome_across_both_rubrics(session_factory):
    async with session_factory() as session:
        instructor, run, so_set = await _two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        rows = {row.code: row for row in report.so_rollup}
        assert list(rows) == ["SO1", "SO2"]
        # SO1: a (4 of 4) + c (2 of 4).
        assert (rows["SO1"].achieved_points, rows["SO1"].max_points) == (6.0, 8.0)
        assert rows["SO1"].rating_percent == 75.0
        assert [r.title for r in rows["SO1"].contributing_rubrics] == [
            "Paper rubric",
            "Outcomes rubric",
        ]
        # SO2: a (4) + b (3) of 8, the presentation criterion pending.
        assert (rows["SO2"].achieved_points, rows["SO2"].max_points) == (7.0, 8.0)
        assert rows["SO2"].pending_presentation_points == 4.0
        assert (rows["SO2"].n_criteria, rows["SO2"].n_shared_criteria) == (3, 1)
        assert rows["SO1"].so_set_id == so_set.id
        assert all(row.rating_basis == "recorded" for row in rows.values())
        assert report.so_untagged_criteria == 1
        assert report.so_rollup_note is not None


async def test_unconfirmed_automatic_levels_roll_up_as_suggested_points_only(session_factory):
    async with session_factory() as session:
        instructor, run, _ = await _two_rubric_run(session, confirmed=False)

        report = await get_report(session, run.id, instructor.id)

        assert {row.rating_basis for row in report.so_rollup} == {"automatic"}
        assert all(row.rating_basis_label.startswith("Suggested") for row in report.so_rollup)


async def test_a_report_with_no_tagged_criteria_has_an_empty_rollup(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a", "levels": SCALE}])
        run = await create_check_run(session, instructor.id, manuscript.id, rubric.id)
        run.status = CheckRunStatus.done
        session.add(_level_result(run.id, rows[0], 3))
        await session.commit()
        await aggregate_and_score(session, run.id, commit=True)

        report = await get_report(session, run.id, instructor.id)

        assert report.so_rollup == []
        assert report.so_rollup_note is None
        assert report.so_untagged_criteria == 1


async def test_public_share_payload_names_outcomes_by_code_without_ids(session_factory):
    async with session_factory() as session:
        instructor, run, _ = await _two_rubric_run(session, decide=True)
        link = await create_share_link(session, run.id, instructor.id, None)

        shared = await get_shared_report(session, link.token)

        rows = shared.report.so_rollup
        assert [(r.set_position, r.code) for r in rows] == [(0, "SO1"), (0, "SO2")]
        assert (rows[0].achieved_points, rows[0].max_points) == (6.0, 8.0)
        dumped = shared.report.model_dump()["so_rollup"][0]
        assert not {"so_set_id", "outcome_id"} & dumped.keys()
        assert shared.report.so_untagged_criteria == 1
        assert shared.report.so_rollup_note is not None


async def test_pdf_export_prints_the_rollup_table_after_the_rubric_sections(session_factory):
    from tests.test_v099_multi_rubric_live import _pdf_text

    async with session_factory() as session:
        instructor, run, _ = await _two_rubric_run(session, decide=True)
        data = await get_report_export_data(session, run.id, instructor.id)

        printed = _pdf_text(build_report_pdf(data))

        assert "Student Outcomes" in printed
        assert "SO1 Outcome SO1" in printed
        # A share of possible points is a whole number "out of 100", never a percent.
        assert "6/8" in printed and "75 out of 100" in printed and "75.0%" not in printed
        assert "with levels: " in printed and " confirmed, " in printed
        assert "presentation points are graded by people at the defense" in printed
        assert "SO2 (" in printed
        assert "1 applied criterion is not tagged with any Student Outcome" in printed
        assert "counts toward each of them" in printed
        assert printed.index("Rubric formula detail, Outcomes rubric") < printed.index(
            "SO1 Outcome SO1"
        )


# --- the check's own copy, and refreshing it ------------------------------------


async def test_renaming_swapping_and_removing_outcomes_after_a_decision_changes_nothing(
    session_factory,
):
    from tests.test_v099_multi_rubric_live import _pdf_text

    async with session_factory() as session:
        instructor, run, so_set = await _two_rubric_run(session, decide=True)
        so1, so2, so3 = so_set.outcomes
        before = await get_report(session, run.id, instructor.id)
        pdf_before = _pdf_text(
            build_report_pdf(await get_report_export_data(session, run.id, instructor.id))
        )

        await update_set(
            session, so_set.id, instructor.id, SoSetUpdate(title="Renamed set"), get_settings()
        )
        await replace_outcomes(
            session,
            so_set.id,
            instructor.id,
            [
                OutcomeIn(id=so1.id, code="SO2", title="Swapped"),
                OutcomeIn(id=so2.id, code="SO1", title="Swapped too"),
            ],
            get_settings(),
            force=True,
        )
        after = await get_report(session, run.id, instructor.id)
        pdf_after = _pdf_text(
            build_report_pdf(await get_report_export_data(session, run.id, instructor.id))
        )
        await delete_set(session, so_set.id, instructor.id, force=True)
        after_delete = await get_report(session, run.id, instructor.id)

        def rows(report):
            return [
                (r.so_set_title, r.code, r.title, r.achieved_points, r.max_points)
                for r in report.so_rollup
            ]

        assert rows(after) == rows(before) == rows(after_delete)
        assert rows(before)[0] == ("Outcomes", "SO1", "Outcome SO1", 6.0, 8.0)
        assert [r.outcome_id for r in after_delete.so_rollup] == [None, None]

        def table(text):
            return text[text.index("Student Outcomes") :]

        # The PDF carries a print date; the outcome table itself is the same.
        assert table(pdf_after) == table(pdf_before)
        assert "Swapped" not in pdf_after


async def test_refreshing_a_check_copies_the_current_tags_and_is_audited(session_factory):
    async with session_factory() as session:
        instructor = await _instructor(session)
        manuscript = await _manuscript(session, instructor)
        so_set = await _set(session, instructor)
        so1, so2, _ = so_set.outcomes
        rubric, rows = await _rubric(session, instructor, "Paper", [{"text": "a", "levels": SCALE}])
        run = await create_check_run(session, instructor.id, manuscript.id, rubric.id)
        run_id = run.id
        run.status = CheckRunStatus.done
        session.add(_level_result(run_id, rows[0], 3))
        await session.commit()
        await aggregate_and_score(session, run_id, commit=True)
        await update_outcome_tags(
            session,
            rubric.id,
            OutcomeTagsUpdate(
                criteria=[CriterionTagsIn(criterion_id=rows[0].id, so_outcome_ids=[so1.id, so2.id])]
            ),
            instructor.id,
        )

        result = await refresh_outcome_tags(
            session, run_id, instructor.id, confirm_after_decision=False
        )

        assert (result.rows_before, result.rows_after, result.after_decision) == (0, 2, False)
        report = await get_report(session, run_id, instructor.id)
        assert [r.code for r in report.so_rollup] == ["SO1", "SO2"]
        assert report.so_tags_refreshed_at == result.refreshed_at
        assert report.so_tags_refreshed_note is None
        event = (await _events(session, "so_tag_snapshot_refreshed"))[0]
        assert event == {
            "instructor_id": instructor.id,
            "rows_before": 0,
            "rows_after": 2,
            "after_decision": False,
        }


async def test_refreshing_a_decided_check_needs_confirmation_and_the_report_says_so(
    session_factory,
):
    from tests.test_v099_multi_rubric_live import _pdf_text

    async with session_factory() as session:
        instructor, run, so_set = await _two_rubric_run(session, decide=True)
        run_id, instructor_id = run.id, instructor.id
        await replace_outcomes(
            session,
            so_set.id,
            instructor_id,
            [OutcomeIn(id=o.id, code=o.code, title=f"Official {o.code}") for o in so_set.outcomes],
            get_settings(),
            force=False,
        )

        with pytest.raises(OutcomeTagsAfterDecisionError):
            await refresh_outcome_tags(session, run_id, instructor_id, confirm_after_decision=False)
        await session.rollback()
        assert [r.title for r in (await get_report(session, run_id, instructor_id)).so_rollup] == [
            "Outcome SO1",
            "Outcome SO2",
        ]

        result = await refresh_outcome_tags(
            session, run_id, instructor_id, confirm_after_decision=True
        )

        assert result.after_decision is True
        report = await get_report(session, run_id, instructor_id)
        assert [r.title for r in report.so_rollup] == ["Official SO1", "Official SO2"]
        date = f"{result.refreshed_at:%Y-%m-%d}"
        assert report.so_tags_refreshed_note == so_rollup_copy()["refreshed_after_decision"].format(
            date=date
        )
        printed = _pdf_text(
            build_report_pdf(await get_report_export_data(session, run_id, instructor_id))
        )
        assert f"refreshed on {date}, after the panel chair recorded the result" in printed
        link = await create_share_link(session, run_id, instructor_id, None)
        shared = await get_shared_report(session, link.token)
        assert shared.report.so_tags_refreshed_note == report.so_tags_refreshed_note


async def test_another_instructor_cannot_refresh_a_check(session_factory):
    async with session_factory() as session:
        instructor, run, _ = await _two_rubric_run(session)
        stranger = await _instructor(session)

        with pytest.raises(NotFoundError):
            await refresh_outcome_tags(session, run.id, stranger.id, confirm_after_decision=True)


async def test_points_from_the_reported_only_rubric_are_marked_in_the_report(session_factory):
    async with session_factory() as session:
        instructor, run, _ = await _two_rubric_run(session)

        report = await get_report(session, run.id, instructor.id)

        so1 = next(r for r in report.so_rollup if r.code == "SO1")
        # The student outcome rubric is reported only by default.
        assert [(r.title, r.counts_toward_readiness) for r in so1.contributing_rubrics] == [
            ("Paper rubric", True),
            ("Outcomes rubric", False),
        ]
        assert "Outcomes rubric" in so1.reported_only_note
        so2 = next(r for r in report.so_rollup if r.code == "SO2")
        assert so2.reported_only_note is None
        assert so1.rating_percent_label == "Share of possible points"
