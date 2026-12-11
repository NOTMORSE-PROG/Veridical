"""Which programs a format or a Student Outcome set is for, and who fits whom.

A format or a set holds a list of programs. An empty list means "every
program": nothing is guessed, and nothing is locked out because a program
was never set. This module is the only place that compares programs, so a
check start, a tag save and the lists all agree.

The old single `program_id` column on each owner is kept as a mirror of the
first linked program (lowest id) so older readers keep working; it is only
ever written here, from the link tables.
"""

from collections.abc import Collection, Iterable, Sequence

from sqlalchemy import delete, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.errors import InvalidProgramSelectionError, NotFoundError
from app.models.group import Program
from app.models.rubric import Rubric, rubric_program
from app.models.student_outcome import SoSet, so_set_program


def fits_program(item_program_ids: Collection[int], group_program_id: int | None) -> bool:
    """An item with no programs fits every group; a group with no program
    fits every item; otherwise the group's program must be one of the item's."""
    if not item_program_ids or group_program_id is None:
        return True
    return group_program_id in item_program_ids


def programs_overlap(first: Collection[int], second: Collection[int]) -> bool:
    """Two program lists can be used together when either is empty (every
    program) or they share at least one program."""
    if not first or not second:
        return True
    return not set(first).isdisjoint(second)


def clean_program_ids(program_ids: Iterable[int] | None) -> list[int]:
    """Sorted, without repeats. None and an empty list both mean every program."""
    return sorted(set(program_ids or ()))


def mirror_program_id(program_ids: Sequence[int]) -> int | None:
    return min(program_ids) if program_ids else None


async def check_programs_exist(session: AsyncSession, program_ids: Sequence[int]) -> None:
    if not program_ids:
        return
    limit = get_settings().program_selection_max
    if len(program_ids) > limit:
        raise InvalidProgramSelectionError(f"Choose at most {limit} programs.")
    found = set(
        (await session.scalars(select(Program.id).where(Program.id.in_(program_ids)))).all()
    )
    for program_id in program_ids:
        if program_id not in found:
            raise NotFoundError(f"No program with id {program_id}.")


async def program_names(session: AsyncSession, program_ids: Iterable[int]) -> dict[int, str]:
    wanted = set(program_ids)
    if not wanted:
        return {}
    rows = await session.execute(select(Program.id, Program.name).where(Program.id.in_(wanted)))
    return {program_id: name for program_id, name in rows.tuples().all()}


async def _links(session: AsyncSession, table, owner_col, owner_ids: Iterable[int]):
    ids = list(set(owner_ids))
    found: dict[int, list[int]] = {owner_id: [] for owner_id in ids}
    if not ids:
        return found
    rows = await session.execute(
        select(owner_col, table.c.program_id)
        .where(owner_col.in_(ids))
        .order_by(owner_col, table.c.program_id)
    )
    for owner_id, program_id in rows.tuples().all():
        found[owner_id].append(program_id)
    return found


async def rubric_program_ids(
    session: AsyncSession, rubric_ids: Iterable[int]
) -> dict[int, list[int]]:
    """Programs per rubric version row (an empty list = every program)."""
    return await _links(session, rubric_program, rubric_program.c.rubric_id, rubric_ids)


async def so_set_program_ids(
    session: AsyncSession, so_set_ids: Iterable[int]
) -> dict[int, list[int]]:
    return await _links(session, so_set_program, so_set_program.c.so_set_id, so_set_ids)


async def programs_of_rubric(session: AsyncSession, rubric_id: int) -> list[int]:
    return (await rubric_program_ids(session, [rubric_id]))[rubric_id]


async def replace_rubric_programs(
    session: AsyncSession, rubric_ids: Sequence[int], program_ids: Sequence[int]
) -> None:
    """Makes every given version row carry exactly `program_ids`."""
    if not rubric_ids:
        return
    await session.execute(delete(rubric_program).where(rubric_program.c.rubric_id.in_(rubric_ids)))
    if program_ids:
        await session.execute(
            insert(rubric_program),
            [{"rubric_id": r, "program_id": p} for r in rubric_ids for p in program_ids],
        )
    await session.execute(
        update(Rubric)
        .where(Rubric.id.in_(rubric_ids))
        .values(program_id=mirror_program_id(program_ids))
    )


async def replace_so_set_programs(
    session: AsyncSession, so_set_id: int, program_ids: Sequence[int]
) -> None:
    await session.execute(delete(so_set_program).where(so_set_program.c.so_set_id == so_set_id))
    if program_ids:
        await session.execute(
            insert(so_set_program),
            [{"so_set_id": so_set_id, "program_id": p} for p in program_ids],
        )
    await session.execute(
        update(SoSet).where(SoSet.id == so_set_id).values(program_id=mirror_program_id(program_ids))
    )
