"""Check-run HTTP surface (screens 4f/4g)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_instructor
from app.config import get_settings
from app.db import DbInt, get_session
from app.models.instructor import Instructor
from app.models.manuscript import Manuscript
from app.models.rubric import Rubric
from app.pipeline.applied_rubrics import applied_rubrics_by_run, recorded_roles
from app.pipeline.schemas import (
    CheckRunOut,
    CheckRunRubricOut,
    CreateCheckRunRequest,
    RerunEstimateOut,
)
from app.pipeline.service import (
    cancel_check_run,
    create_check_run,
    estimate_rerun_calls,
    get_check_run,
    list_check_runs,
    queue_position,
    remaining_calls_today,
)
from app.ratelimit import enforce_action_rate_limit

router = APIRouter(tags=["check-runs"])


def wake_pipeline(request: Request) -> None:
    request.app.state.pipeline_wake_event.set()


async def _to_out(
    session: AsyncSession,
    check_run,
    rubrics: list[Rubric] | None = None,
    roles: dict[int, bool] | None = None,
) -> CheckRunOut:
    position = await queue_position(session, check_run)
    # session.get() hits the identity map when already loaded this
    # session (the common case, since create/get already touched these
    # rows) — display-only fields for screen 4g, never load-bearing.
    manuscript = await session.get(Manuscript, check_run.manuscript_id)
    rubric = await session.get(Rubric, check_run.rubric_id)
    if rubrics is None:
        rubrics = (await applied_rubrics_by_run(session, [check_run]))[check_run.id]
    if roles is None:
        roles = (await recorded_roles(session, [check_run]))[check_run.id]
    return CheckRunOut(
        id=check_run.id,
        manuscript_id=check_run.manuscript_id,
        rubric_id=check_run.rubric_id,
        status=check_run.status.value,
        stage_status=check_run.stage_status,
        cancel_requested_at=check_run.cancel_requested_at,
        queue_position=position,
        started_at=check_run.started_at,
        finished_at=check_run.finished_at,
        created_at=check_run.created_at,
        manuscript_group_label=manuscript.group_label if manuscript else None,
        manuscript_original_filename=manuscript.original_filename if manuscript else None,
        manuscript_uploaded_at=manuscript.created_at if manuscript else None,
        rubric_title=rubric.title if rubric else None,
        rubrics=[
            CheckRunRubricOut(
                id=r.id,
                title=r.title,
                kind=r.kind.value,
                position=position,
                counts_toward_readiness=roles.get(r.id, True),
            )
            for position, r in enumerate(rubrics)
        ],
    )


@router.post("/check-runs", response_model=CheckRunOut, status_code=201)
async def create_check_run_route(
    body: CreateCheckRunRequest,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> CheckRunOut:
    enforce_action_rate_limit(get_settings(), "check_run", instructor.id)
    check_run = await create_check_run(
        session,
        instructor.id,
        body.manuscript_id,
        rubric_ids=body.selected_rubric_ids(),
        rubric_roles=body.rubric_roles,
    )
    receipt = await _to_out(session, check_run)
    # The committed request wakes the common fair scheduler; its ID cannot
    # bypass another instructor's turn or a fresh global execution lease.
    wake_pipeline(request)
    return receipt


@router.get("/check-runs/rerun-estimate", response_model=RerunEstimateOut)
async def rerun_estimate_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
    rubric_id: DbInt | None = None,
    rubric_ids: Annotated[list[DbInt] | None, Query()] = None,
    counts_rubric_ids: Annotated[list[DbInt] | None, Query()] = None,
    reported_only_rubric_ids: Annotated[list[DbInt] | None, Query()] = None,
    manuscript_id: Annotated[list[int] | None, Query()] = None,
) -> RerunEstimateOut:
    # Registered BEFORE /check-runs/{check_run_id} -- a literal path
    # segment must win over the dynamic int param, not the reverse.
    selected = rubric_ids if rubric_ids else ([rubric_id] if rubric_id is not None else [])
    calls_remaining, daily_limit = await remaining_calls_today(
        session, get_settings(), instructor.id
    )
    return await estimate_rerun_calls(
        session,
        instructor.id,
        manuscript_id or [],
        rubric_ids=selected,
        # Role overrides, as two id lists because this is a query string.
        rubric_roles={
            **{rubric: "counts" for rubric in counts_rubric_ids or []},
            **{rubric: "reported_only" for rubric in reported_only_rubric_ids or []},
        },
        calls_remaining=calls_remaining,
        daily_limit=daily_limit,
    )


@router.get("/check-runs/{check_run_id}", response_model=CheckRunOut)
async def get_check_run_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> CheckRunOut:
    check_run = await get_check_run(session, check_run_id, instructor.id)
    return await _to_out(session, check_run)


@router.post("/check-runs/{check_run_id}/cancel", response_model=CheckRunOut)
async def cancel_check_run_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> CheckRunOut:
    """Request a cooperative stop at the next safe stage boundary.

    The endpoint never claims already-spent quota was refunded. A queued run
    can stop immediately; an active run exposes `cancel_requested_at` until
    the worker records the terminal `cancelled` transition.
    """
    check_run = await cancel_check_run(session, check_run_id, instructor.id)
    return await _to_out(session, check_run)


@router.get("/check-runs", response_model=list[CheckRunOut])
async def list_check_runs_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> list[CheckRunOut]:
    runs = await list_check_runs(session, instructor.id)
    rubrics = await applied_rubrics_by_run(session, runs)
    roles = await recorded_roles(session, runs)
    return [await _to_out(session, run, rubrics[run.id], roles[run.id]) for run in runs]
