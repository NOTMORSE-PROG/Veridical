"""What the panel said about each criterion: how many submitted sheets chose
each level, and whether they agree. The instructor reads this next to the
system's suggested level, so a split panel is never shown as one settled
level. Counts only, no names: who chose what stays on the comparison."""

from collections import Counter

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import AccountRole, PanelSheetStatus
from app.models.group import Group
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet, PanelSheetEntry
from app.models.run import CheckRun
from app.report.schemas import PanelCriterionLevelsOut, PanelLevelCountOut


async def criterion_panel_levels(
    session: AsyncSession, check_run_id: int
) -> dict[int, PanelCriterionLevelsOut]:
    rows = await session.execute(
        select(PanelSheetEntry.criterion_id, PanelSheetEntry.level_name, PanelSheetEntry.points)
        .join(PanelSheet, PanelSheet.id == PanelSheetEntry.sheet_id)
        .join(CheckRun, CheckRun.id == PanelSheet.check_run_id)
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .join(
            Group,
            (Group.id == Manuscript.group_id) & (Group.instructor_id == Manuscript.instructor_id),
        )
        .join(
            PanelAssignment,
            (PanelAssignment.group_id == Group.id)
            & (PanelAssignment.panelist_id == PanelSheet.panelist_id),
        )
        .join(Instructor, Instructor.id == PanelSheet.panelist_id)
        .where(
            PanelSheet.check_run_id == check_run_id,
            PanelSheet.status == PanelSheetStatus.submitted,
            Instructor.role == AccountRole.panelist,
            Instructor.deactivated_at.is_(None),
            PanelSheetEntry.level_name.is_not(None),
        )
    )
    counts: dict[int, Counter] = {}
    points: dict[tuple[int, str], float] = {}
    for criterion_id, level_name, level_points in rows:
        counts.setdefault(criterion_id, Counter())[level_name] += 1
        if level_points is not None:
            points[(criterion_id, level_name)] = float(level_points)
    found: dict[int, PanelCriterionLevelsOut] = {}
    for criterion_id, counter in counts.items():
        # Highest points first, so the list reads from best to weakest.
        ordered = sorted(
            counter.items(),
            key=lambda item: (-points.get((criterion_id, item[0]), 0.0), item[0]),
        )
        scored = sum(counter.values())
        found[criterion_id] = PanelCriterionLevelsOut(
            n_scored=scored,
            levels=[PanelLevelCountOut(level_name=name, count=count) for name, count in ordered],
            agree=(len(counter) == 1) if scored >= 2 else None,
        )
    return found
