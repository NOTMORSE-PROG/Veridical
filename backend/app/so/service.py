"""Student Outcome sets and criterion tags (V-101, D-040).

Every lookup is scoped to the signed-in instructor: another instructor's set
or outcome reads exactly like one that does not exist.

Removing an outcome removes the tags that point at it, which is refused
unless the caller confirms (`force`). Outcomes can be renamed, reordered or
removed whatever checks exist: each check keeps its own copy of the tags it
started with (`app/so/snapshot.py`), so a finished report never changes.
"""

from collections import defaultdict
from collections.abc import Iterable
from pathlib import PurePath

from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app import messages
from app.audit.service import write_audit_event
from app.config import Settings
from app.errors import (
    FileTooLargeError,
    InvalidOutcomeTagsError,
    NotFoundError,
    OutcomeProgramConflictError,
    StudentOutcomeInUseError,
    StudentOutcomesInvalidError,
)
from app.models.rubric import Criterion
from app.models.student_outcome import SoSet, StudentOutcome, criterion_student_outcome
from app.program_links import (
    check_programs_exist,
    clean_program_ids,
    program_names,
    programs_overlap,
    replace_so_set_programs,
    rubric_program_ids,
    so_set_program_ids,
)
from app.so.schemas import (
    CriterionOutcomeOut,
    OutcomeIn,
    OutcomeOut,
    OutcomesReplaceOut,
    PaginatedSoSets,
    SoSetCreate,
    SoSetDeleteOut,
    SoSetOut,
    SoSetSummaryOut,
    SoSetUpdate,
)
from app.so.validate import (
    CleanOutcome,
    RawOutcome,
    clean_outcomes,
    code_key,
    import_kind,
    parse_import,
)

_tags = criterion_student_outcome


# --- reading -----------------------------------------------------------------


async def _owned_set(
    session: AsyncSession, so_set_id: int, instructor_id: int, *, for_update: bool = False
) -> SoSet:
    query = (
        select(SoSet)
        .where(SoSet.id == so_set_id, SoSet.instructor_id == instructor_id)
        .options(selectinload(SoSet.outcomes))
        .execution_options(populate_existing=True)
    )
    if for_update:
        query = query.with_for_update(of=SoSet)
    so_set = await session.scalar(query)
    if so_set is None:
        raise NotFoundError(messages.SO_SET_NOT_FOUND)
    return so_set


async def _program_view(
    session: AsyncSession, so_set_ids: list[int]
) -> dict[int, tuple[list[int], list[str]]]:
    """Per set: its program ids and their names, in program id order."""
    linked = await so_set_program_ids(session, so_set_ids)
    names = await program_names(session, [p for ids in linked.values() for p in ids])
    return {set_id: (ids, [names[p] for p in ids if p in names]) for set_id, ids in linked.items()}


async def _tag_counts(session: AsyncSession, outcome_ids: Iterable[int]) -> dict[int, int]:
    ids = list(outcome_ids)
    if not ids:
        return {}
    rows = await session.execute(
        select(_tags.c.student_outcome_id, func.count())
        .where(_tags.c.student_outcome_id.in_(ids))
        .group_by(_tags.c.student_outcome_id)
    )
    return dict(rows.tuples().all())


async def _set_out(session: AsyncSession, so_set: SoSet) -> SoSetOut:
    counts = await _tag_counts(session, [o.id for o in so_set.outcomes])
    program_ids, programs = (await _program_view(session, [so_set.id]))[so_set.id]
    return SoSetOut(
        id=so_set.id,
        title=so_set.title,
        program_id=program_ids[0] if program_ids else None,
        program=programs[0] if programs else None,
        program_ids=program_ids,
        programs=programs,
        created_at=so_set.created_at,
        updated_at=so_set.updated_at,
        outcomes=[
            OutcomeOut(
                id=o.id,
                code=o.code,
                title=o.title,
                description=o.description,
                position=o.position,
                tagged_criteria_count=counts.get(o.id, 0),
            )
            for o in sorted(so_set.outcomes, key=lambda o: o.position)
        ],
    )


async def list_sets(
    session: AsyncSession, instructor_id: int, *, page: int, page_size: int
) -> PaginatedSoSets:
    total = await session.scalar(
        select(func.count()).select_from(SoSet).where(SoSet.instructor_id == instructor_id)
    )
    outcome_count = (
        select(func.count(StudentOutcome.id))
        .where(StudentOutcome.so_set_id == SoSet.id)
        .scalar_subquery()
    )
    tagged = (
        select(func.count(func.distinct(_tags.c.criterion_id)))
        .select_from(_tags.join(StudentOutcome, StudentOutcome.id == _tags.c.student_outcome_id))
        .where(StudentOutcome.so_set_id == SoSet.id)
        .scalar_subquery()
    )
    rows = (
        await session.execute(
            select(SoSet, outcome_count, tagged)
            .where(SoSet.instructor_id == instructor_id)
            .order_by(SoSet.created_at.desc(), SoSet.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    ).all()
    shown = await _program_view(session, [so_set.id for so_set, _, _ in rows])
    return PaginatedSoSets(
        items=[
            SoSetSummaryOut(
                id=so_set.id,
                title=so_set.title,
                program_id=shown[so_set.id][0][0] if shown[so_set.id][0] else None,
                program=shown[so_set.id][1][0] if shown[so_set.id][1] else None,
                program_ids=shown[so_set.id][0],
                programs=shown[so_set.id][1],
                created_at=so_set.created_at,
                updated_at=so_set.updated_at,
                outcome_count=n_outcomes or 0,
                tagged_criteria_count=n_tagged or 0,
            )
            for so_set, n_outcomes, n_tagged in rows
        ],
        total=total or 0,
        page=page,
        page_size=page_size,
    )


async def get_set(session: AsyncSession, so_set_id: int, instructor_id: int) -> SoSetOut:
    return await _set_out(session, await _owned_set(session, so_set_id, instructor_id))


# --- writing -----------------------------------------------------------------


def _clean_title(title: str, settings: Settings) -> str:
    value = title.strip()
    limit = settings.so_set_title_max_chars
    if not value or len(value) > limit:
        raise StudentOutcomesInvalidError(
            messages.SO_OUTCOMES_INVALID,
            [
                {
                    "row": None,
                    "field": "title",
                    "message": f"Enter a set title of up to {limit} characters.",
                }
            ],
        )
    return value


def _raw(outcomes: list[OutcomeIn]) -> list[RawOutcome]:
    return [
        RawOutcome(row, item.code, item.title, item.description, item.id)
        for row, item in enumerate(outcomes, start=1)
    ]


async def _create(
    session: AsyncSession,
    instructor_id: int,
    title: str,
    program_ids: list[int],
    outcomes: list[CleanOutcome],
    settings: Settings,
    *,
    source: str,
) -> SoSetOut:
    if any(outcome.id is not None for outcome in outcomes):
        raise StudentOutcomesInvalidError(
            messages.SO_OUTCOMES_INVALID,
            [
                {"row": row, "field": "id", "message": "A new set cannot name existing outcomes."}
                for row, outcome in enumerate(outcomes, start=1)
                if outcome.id is not None
            ],
        )
    title = _clean_title(title, settings)
    await check_programs_exist(session, program_ids)
    # Stored as plain text and only ever shown as text; there is no
    # spreadsheet export, so no formula escaping is applied.
    so_set = SoSet(instructor_id=instructor_id, title=title)
    so_set.outcomes = [
        StudentOutcome(
            code=outcome.code,
            title=outcome.title,
            description=outcome.description,
            position=position,
        )
        for position, outcome in enumerate(outcomes)
    ]
    session.add(so_set)
    await session.flush()
    await replace_so_set_programs(session, so_set.id, program_ids)
    await write_audit_event(
        session,
        event_type="so_set_created",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={
            "instructor_id": instructor_id,
            "so_set_id": so_set.id,
            "program_ids": program_ids,
            "outcome_ids": [o.id for o in so_set.outcomes],
            "source": source,
        },
    )
    await session.commit()
    return await get_set(session, so_set.id, instructor_id)


async def create_set(
    session: AsyncSession, instructor_id: int, body: SoSetCreate, settings: Settings
) -> SoSetOut:
    outcomes = clean_outcomes(_raw(body.outcomes), settings) if body.outcomes else []
    return await _create(
        session,
        instructor_id,
        body.title,
        clean_program_ids(body.program_ids),
        outcomes,
        settings,
        source="typed",
    )


async def import_set(
    session: AsyncSession,
    instructor_id: int,
    data: bytes,
    *,
    filename: str,
    content_type: str | None,
    title: str | None,
    program_ids: list[int] | None,
    settings: Settings,
) -> SoSetOut:
    """A new set from a CSV or JSON file the router has already read within
    `so_import_max_bytes`. Without a title the file name (less its
    extension) names the set."""
    kind = import_kind(filename, content_type)
    if len(data) > settings.so_import_max_bytes:
        raise FileTooLargeError(
            messages.SO_IMPORT_TOO_LARGE.format(max_bytes=settings.so_import_max_bytes)
        )
    outcomes = parse_import(data, kind, settings)
    if title and title.strip():
        name = title
    else:
        stem = PurePath(filename or "").stem.strip()
        name = stem[: settings.so_set_title_max_chars] or messages.SO_IMPORT_DEFAULT_TITLE
    return await _create(
        session,
        instructor_id,
        name,
        clean_program_ids(program_ids),
        outcomes,
        settings,
        source=kind,
    )


async def update_set(
    session: AsyncSession,
    so_set_id: int,
    instructor_id: int,
    body: SoSetUpdate,
    settings: Settings,
) -> SoSetOut:
    so_set = await _owned_set(session, so_set_id, instructor_id, for_update=True)
    changed: list[str] = []
    if "title" in body.model_fields_set and body.title is not None:
        title = _clean_title(body.title, settings)
        if title != so_set.title:
            so_set.title = title
            changed.append("title")
    if body.program_ids is not None:
        wanted = clean_program_ids(body.program_ids)
        if wanted != (await so_set_program_ids(session, [so_set.id]))[so_set.id]:
            await check_programs_exist(session, wanted)
            conflicts = await program_conflicts(
                session, program_ids=wanted, outcome_ids=[o.id for o in so_set.outcomes]
            )
            if conflicts:
                raise OutcomeProgramConflictError(messages.SO_PROGRAM_CONFLICT, conflicts)
            await replace_so_set_programs(session, so_set.id, wanted)
            changed.append("program_ids")
    if changed:
        so_set.updated_at = func.now()
        await write_audit_event(
            session,
            event_type="so_set_changed",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "instructor_id": instructor_id,
                "so_set_id": so_set.id,
                "fields": changed,
            },
        )
        await session.commit()
    return await get_set(session, so_set_id, instructor_id)


async def program_conflicts(
    session: AsyncSession,
    *,
    program_ids: list[int],
    outcome_ids: list[int] | None = None,
    rubric_family_id: object | None = None,
) -> list[dict]:
    """Tags that would join a criterion of a format tied to some programs with
    an outcome from a set tied only to others. Asked either for a set about to
    be tied to `program_ids` (its `outcome_ids`, against each tagged format's
    programs) or for a format family about to be (each tag's set programs
    against `program_ids`). A set or format for every program (no programs)
    never clashes, and two lists clash only when they share nothing."""
    from app.models.rubric import Rubric

    if not program_ids:
        return []
    query = (
        select(
            _tags.c.criterion_id,
            _tags.c.student_outcome_id,
            StudentOutcome.so_set_id,
            Criterion.rubric_id,
        )
        .join(StudentOutcome, StudentOutcome.id == _tags.c.student_outcome_id)
        .join(Criterion, Criterion.id == _tags.c.criterion_id)
        .order_by(_tags.c.criterion_id, _tags.c.student_outcome_id)
    )
    if outcome_ids is not None:
        if not outcome_ids:
            return []
        query = query.where(_tags.c.student_outcome_id.in_(outcome_ids))
    else:
        query = query.join(Rubric, Rubric.id == Criterion.rubric_id).where(
            Rubric.rubric_family_id == rubric_family_id
        )
    rows = (await session.execute(query)).all()
    set_programs = await so_set_program_ids(session, {row[2] for row in rows})
    rubric_programs = await rubric_program_ids(session, {row[3] for row in rows})
    conflicts = []
    for criterion_id, outcome_id, set_id, rubric_id in rows:
        # Asked for a set: the set's new programs meet each tagged format's.
        # Asked for a format: the format's new programs meet each tag's set.
        other = rubric_programs[rubric_id] if outcome_ids is not None else set_programs[set_id]
        if not programs_overlap(program_ids, other):
            conflicts.append(
                {"criterion_id": criterion_id, "outcome_id": outcome_id, "so_set_id": set_id}
            )
    return conflicts


async def _removal_tag_count(session: AsyncSession, outcome_ids: list[int], *, force: bool) -> int:
    """How many tags removing these outcomes would remove; refused unless
    the caller has confirmed. Reports are not affected: each check keeps its
    own copy of the tags (`app/so/snapshot.py`)."""
    if not outcome_ids:
        return 0
    counts = await _tag_counts(session, outcome_ids)
    tag_count = sum(counts.values())
    if tag_count and not force:
        raise StudentOutcomeInUseError(
            messages.SO_OUTCOME_IN_USE.format(tag_count=tag_count),
            outcome_ids=sorted(counts),
            tag_count=tag_count,
        )
    return tag_count


async def replace_outcomes(
    session: AsyncSession,
    so_set_id: int,
    instructor_id: int,
    outcomes_in: list[OutcomeIn],
    settings: Settings,
    *,
    force: bool,
) -> OutcomesReplaceOut:
    """Replaces the set's outcome list with `outcomes_in`, in that order.
    An outcome keeps its id, and so its criterion tags, when the row names
    its id or, without one, keeps its code (compared without case). Outcomes
    not kept are removed, subject to `_removal_tag_count`."""
    so_set = await _owned_set(session, so_set_id, instructor_id, for_update=True)
    cleaned = clean_outcomes(_raw(outcomes_in), settings)
    existing = {o.id: o for o in so_set.outcomes}
    unknown = [
        {"row": row, "field": "id", "message": "This outcome is not in this set."}
        for row, outcome in enumerate(cleaned, start=1)
        if outcome.id is not None and outcome.id not in existing
    ]
    if unknown:
        raise StudentOutcomesInvalidError(messages.SO_OUTCOMES_INVALID, unknown)

    claimed = {outcome.id for outcome in cleaned if outcome.id is not None}
    by_code = {code_key(o.code): o for o in so_set.outcomes if o.id not in claimed}
    kept: list[tuple[StudentOutcome, CleanOutcome]] = []
    added: list[CleanOutcome] = []
    for outcome in cleaned:
        if outcome.id is not None:
            kept.append((existing[outcome.id], outcome))
        elif (match := by_code.pop(code_key(outcome.code), None)) is not None:
            kept.append((match, outcome))
        else:
            added.append(outcome)
    kept_ids = {row.id for row, _ in kept}
    removed_ids = sorted(set(existing) - kept_ids)
    removed_tags = await _removal_tag_count(session, removed_ids, force=force)

    if removed_ids:
        await session.execute(delete(StudentOutcome).where(StudentOutcome.id.in_(removed_ids)))
    updated_ids = []
    positions = {id(outcome): position for position, outcome in enumerate(cleaned)}
    for row, outcome in kept:
        new_values = (outcome.code, outcome.title, outcome.description, positions[id(outcome)])
        if (row.code, row.title, row.description, row.position) != new_values:
            row.code, row.title, row.description, row.position = new_values
            updated_ids.append(row.id)
    new_rows = [
        StudentOutcome(
            so_set_id=so_set.id,
            code=outcome.code,
            title=outcome.title,
            description=outcome.description,
            position=positions[id(outcome)],
        )
        for outcome in added
    ]
    session.add_all(new_rows)
    await session.flush()
    if removed_ids or updated_ids or new_rows:
        so_set.updated_at = func.now()
        await write_audit_event(
            session,
            event_type="so_set_changed",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "instructor_id": instructor_id,
                "so_set_id": so_set.id,
                "fields": ["outcomes"],
                "added_outcome_ids": [row.id for row in new_rows],
                "updated_outcome_ids": sorted(updated_ids),
                "removed_outcome_ids": removed_ids,
                "removed_tag_count": removed_tags,
            },
        )
    await session.commit()
    return OutcomesReplaceOut(
        so_set=await get_set(session, so_set_id, instructor_id),
        removed_outcome_ids=removed_ids,
        removed_tag_count=removed_tags,
    )


async def delete_set(
    session: AsyncSession, so_set_id: int, instructor_id: int, *, force: bool
) -> SoSetDeleteOut:
    so_set = await _owned_set(session, so_set_id, instructor_id, for_update=True)
    outcome_ids = [o.id for o in so_set.outcomes]
    removed_tags = await _removal_tag_count(session, outcome_ids, force=force)
    await write_audit_event(
        session,
        event_type="so_set_deleted",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={
            "instructor_id": instructor_id,
            "so_set_id": so_set.id,
            "outcome_ids": outcome_ids,
            "removed_tag_count": removed_tags,
        },
    )
    await session.execute(delete(SoSet).where(SoSet.id == so_set.id))
    await session.commit()
    return SoSetDeleteOut(deleted_so_set_id=so_set_id, removed_tag_count=removed_tags)


# --- criterion tags ------------------------------------------------------------


async def check_outcome_ids(
    session: AsyncSession,
    instructor_id: int,
    outcome_ids: Iterable[int],
    rubric_programs: list[int],
) -> None:
    """Refuses outcome ids that are not in one of the caller's sets, or that
    come from a set tied to another program than the format's. Holds a share
    lock on the outcomes until the caller's transaction ends, so a set being
    deleted at the same moment cannot leave a tag pointing at nothing."""
    wanted = sorted(set(outcome_ids))
    if not wanted:
        return
    rows = (
        await session.execute(
            select(StudentOutcome.id, SoSet.id)
            .join(SoSet, SoSet.id == StudentOutcome.so_set_id)
            .where(StudentOutcome.id.in_(wanted), SoSet.instructor_id == instructor_id)
            .with_for_update(read=True, of=StudentOutcome)
        )
    ).all()
    set_programs = await so_set_program_ids(session, {set_id for _, set_id in rows})
    found = {outcome_id: set_programs[set_id] for outcome_id, set_id in rows}
    missing = [outcome_id for outcome_id in wanted if outcome_id not in found]
    if missing:
        raise InvalidOutcomeTagsError(
            messages.SO_TAGS_UNKNOWN, outcome_ids=missing, reason="not_found"
        )
    clashing = [
        outcome_id
        for outcome_id, programs in found.items()
        if not programs_overlap(programs, rubric_programs)
    ]
    if clashing:
        raise InvalidOutcomeTagsError(
            messages.SO_TAGS_PROGRAM_MISMATCH,
            outcome_ids=sorted(clashing),
            reason="program_mismatch",
        )


async def allowed_outcome_ids(
    session: AsyncSession,
    instructor_id: int,
    outcome_ids: Iterable[int],
    rubric_programs: list[int],
) -> set[int]:
    """The subset of `outcome_ids` that `check_outcome_ids` would accept,
    for copying tags without refusing the whole upload."""
    wanted = sorted(set(outcome_ids))
    if not wanted:
        return set()
    rows = await session.execute(
        select(StudentOutcome.id, SoSet.id)
        .join(SoSet, SoSet.id == StudentOutcome.so_set_id)
        .where(StudentOutcome.id.in_(wanted), SoSet.instructor_id == instructor_id)
    )
    pairs = rows.tuples().all()
    set_programs = await so_set_program_ids(session, {set_id for _, set_id in pairs})
    return {
        outcome_id
        for outcome_id, set_id in pairs
        if programs_overlap(set_programs[set_id], rubric_programs)
    }


async def outcome_ids_by_criterion(
    session: AsyncSession, criterion_ids: Iterable[int]
) -> dict[int, list[int]]:
    ids = list(criterion_ids)
    tagged: dict[int, list[int]] = defaultdict(list)
    if not ids:
        return tagged
    rows = await session.execute(
        select(_tags.c.criterion_id, _tags.c.student_outcome_id).where(
            _tags.c.criterion_id.in_(ids)
        )
    )
    for criterion_id, outcome_id in rows:
        tagged[criterion_id].append(outcome_id)
    return tagged


async def tags_by_criterion(
    session: AsyncSession, criterion_ids: Iterable[int]
) -> dict[int, list[CriterionOutcomeOut]]:
    """Each criterion's tags, in set then outcome order."""
    ids = list(criterion_ids)
    tagged: dict[int, list[CriterionOutcomeOut]] = defaultdict(list)
    if not ids:
        return tagged
    rows = await session.execute(
        select(_tags.c.criterion_id, StudentOutcome)
        .join(StudentOutcome, StudentOutcome.id == _tags.c.student_outcome_id)
        .where(_tags.c.criterion_id.in_(ids))
        .order_by(StudentOutcome.so_set_id, StudentOutcome.position, StudentOutcome.id)
    )
    for criterion_id, outcome in rows:
        tagged[criterion_id].append(
            CriterionOutcomeOut(
                id=outcome.id, code=outcome.code, title=outcome.title, so_set_id=outcome.so_set_id
            )
        )
    return tagged


async def replace_criterion_tags(session: AsyncSession, wanted: dict[int, list[int]]) -> list[dict]:
    """Makes each criterion in `wanted` carry exactly those outcome ids (the
    caller has checked them). Returns what changed, one entry per criterion
    with `added` and `removed` ids, for the audit trail."""
    if not wanted:
        return []
    current = await outcome_ids_by_criterion(session, wanted.keys())
    changes = []
    for criterion_id, outcome_ids in wanted.items():
        before = set(current.get(criterion_id, []))
        after = set(outcome_ids)
        removed = sorted(before - after)
        added = sorted(after - before)
        if removed:
            await session.execute(
                delete(_tags).where(
                    _tags.c.criterion_id == criterion_id,
                    _tags.c.student_outcome_id.in_(removed),
                )
            )
        if added:
            await session.execute(
                insert(_tags),
                [{"criterion_id": criterion_id, "student_outcome_id": oid} for oid in added],
            )
        if added or removed:
            changes.append({"criterion_id": criterion_id, "added": added, "removed": removed})
    return changes
