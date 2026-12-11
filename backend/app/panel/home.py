"""The panelist's own home page: the groups whose panel they sit on, each
group's finished checks with the state of the panelist's sheet, and how
many checks are still to score (V-103). Only the panelist's own sheets are
read here; nothing about the other panelists is."""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.models.enums import CheckRunStatus, PanelSheetStatus
from app.models.group import Group
from app.models.manuscript import Manuscript
from app.models.panel import PanelAssignment, PanelSheet
from app.models.run import CheckRun, ReadinessReport
from app.panel.chair import chair_of_group, chair_out
from app.panel.reach import reachable_runs
from app.panel.sheet_schemas import HomeCheckOut, HomeGroupOut, PanelHomeOut
from app.panel.sheet_state import sheet_state


async def panel_home(
    session: AsyncSession, panelist_id: int, settings: Settings, *, page: int, page_size: int
) -> PanelHomeOut:
    assigned = (
        select(Group)
        .join(PanelAssignment, PanelAssignment.group_id == Group.id)
        .where(PanelAssignment.panelist_id == panelist_id)
    )
    total = await session.scalar(select(func.count()).select_from(assigned.subquery()))
    groups = list(
        await session.scalars(
            assigned.order_by(Group.name, Group.id).offset((page - 1) * page_size).limit(page_size)
        )
    )
    group_ids = [group.id for group in groups]
    checks: dict[int, list[HomeCheckOut]] = {}
    counts: dict[int, int] = {}
    if group_ids:
        ranked = (
            select(
                Manuscript.group_id.label("group_id"),
                CheckRun.id.label("check_run_id"),
                Manuscript.original_filename.label("filename"),
                CheckRun.finished_at.label("finished_at"),
                func.row_number()
                .over(
                    partition_by=Manuscript.group_id,
                    order_by=(CheckRun.finished_at.desc().nulls_last(), CheckRun.id.desc()),
                )
                .label("rank"),
                func.count().over(partition_by=Manuscript.group_id).label("n"),
            )
            .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
            .where(Manuscript.group_id.in_(group_ids), CheckRun.status == CheckRunStatus.done)
            .subquery()
        )
        rows = list(
            await session.execute(
                select(ranked, PanelSheet.status, PanelSheet.revision, ReadinessReport.decision)
                .outerjoin(
                    PanelSheet,
                    (PanelSheet.check_run_id == ranked.c.check_run_id)
                    & (PanelSheet.panelist_id == panelist_id),
                )
                .outerjoin(ReadinessReport, ReadinessReport.check_run_id == ranked.c.check_run_id)
                .where(ranked.c.rank <= settings.panel_checks_per_group_max)
                .order_by(ranked.c.group_id, ranked.c.rank)
            )
        )
        for row in rows:
            counts[row.group_id] = row.n
            checks.setdefault(row.group_id, []).append(
                HomeCheckOut(
                    check_run_id=row.check_run_id,
                    manuscript_original_filename=row.filename,
                    finished_at=row.finished_at,
                    sheet_state=sheet_state(row.status, row.revision),
                    result_recorded=row.decision is not None,
                )
            )
    reachable = reachable_runs(panelist_id).subquery()
    n_reachable = await session.scalar(select(func.count()).select_from(reachable))
    n_submitted = await session.scalar(
        select(func.count())
        .select_from(PanelSheet)
        .join(reachable, reachable.c.id == PanelSheet.check_run_id)
        .where(
            PanelSheet.panelist_id == panelist_id,
            PanelSheet.status == PanelSheetStatus.submitted,
        )
    )
    chairs = {group.id: await chair_of_group(session, group.id) for group in groups}
    return PanelHomeOut(
        items=[
            HomeGroupOut(
                group_id=group.id,
                group_name=group.name,
                group_title=group.title,
                checks=checks.get(group.id, []),
                total_checks=counts.get(group.id, 0),
                chair=chair_out(chairs[group.id], panelist_id),
                is_chair=chairs[group.id] is not None
                and chairs[group.id].panelist_id == panelist_id,
            )
            for group in groups
        ],
        total=total or 0,
        page=page,
        page_size=page_size,
        to_score=(n_reachable or 0) - (n_submitted or 0),
        submitted=n_submitted or 0,
    )
