"""The panelist's own routes (V-103): home, the score sheet, and read-only
access to the report, evidence and manuscript of checks they were given.
Every route is panelist-only; which checks a panelist reaches is decided in
`app.panel.reach`, not here."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_panelist
from app.config import get_settings
from app.db import DbInt, get_session
from app.flags.schemas import (
    AnnotateFlagIn,
    BulkResolveFlagsIn,
    ConfirmCitationSourceIn,
    ConfirmFindingIn,
    CorrectStatValuesIn,
    OverrideFlagIn,
)
from app.models.instructor import Instructor
from app.models.run import CheckRun
from app.panel import findings
from app.panel.chair import record_result, reopen_result, require_chair_to_compare
from app.panel.comparison import comparison_for_run
from app.panel.home import panel_home
from app.panel.review import (
    panelist_docx_image,
    panelist_evidence_manifest,
    panelist_evidence_page,
    panelist_file_path,
    panelist_paragraphs,
    panelist_report,
    panelist_viewer,
)
from app.panel.sheet_schemas import (
    FindingHistoryOut,
    PanelComparisonOut,
    PanelHomeOut,
    PanelistFindingActionOut,
    PanelistReportOut,
    PanelSheetOut,
    SheetEntryIn,
    SheetRevisionIn,
)
from app.panel.sheets import accept_all, open_sheet, set_entry, submit_sheet
from app.ratelimit import enforce_action_rate_limit
from app.report.evidence_service import EvidenceManifestOut, EvidencePageOut
from app.report.schemas import DecisionIn, DocumentParagraphsOut, ManuscriptViewerOut, ReopenIn

router = APIRouter(prefix="/panel", tags=["panel"])

_settings = get_settings()
_DEFAULT_PAGE_SIZE = _settings.panel_list_default_page_size
_MAX_PAGE_SIZE = _settings.list_max_page_size
_MAX_PAGE = _settings.list_max_page

_RUN = "/check-runs/{check_run_id}"
_PRIVATE_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


@router.get("/home", response_model=PanelHomeOut)
async def panel_home_route(
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
    page: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE)] = 1,
    page_size: Annotated[DbInt, Query(ge=1, le=_MAX_PAGE_SIZE)] = _DEFAULT_PAGE_SIZE,
) -> PanelHomeOut:
    return await panel_home(session, panelist.id, get_settings(), page=page, page_size=page_size)


# ---- score sheet -------------------------------------------------------------


@router.get(_RUN + "/sheet", response_model=PanelSheetOut)
async def open_sheet_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelSheetOut:
    return await open_sheet(session, panelist.id, check_run_id, get_settings())


@router.put(_RUN + "/sheet/entries/{criterion_id}", response_model=PanelSheetOut)
async def set_entry_route(
    check_run_id: DbInt,
    criterion_id: DbInt,
    body: SheetEntryIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelSheetOut:
    return await set_entry(session, panelist.id, check_run_id, criterion_id, body, get_settings())


@router.post(_RUN + "/sheet/accept-all", response_model=PanelSheetOut)
async def accept_all_route(
    check_run_id: DbInt,
    body: SheetRevisionIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelSheetOut:
    return await accept_all(
        session, panelist.id, check_run_id, body.expected_revision, get_settings()
    )


@router.post(_RUN + "/sheet/submit", response_model=PanelSheetOut)
async def submit_sheet_route(
    check_run_id: DbInt,
    body: SheetRevisionIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelSheetOut:
    return await submit_sheet(
        session, panelist.id, check_run_id, body.expected_revision, get_settings()
    )


# ---- read-only review --------------------------------------------------------


@router.get(_RUN + "/report", response_model=PanelistReportOut)
async def panelist_report_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistReportOut:
    report = await panelist_report(session, panelist.id, check_run_id)
    # Ends the read transaction, which holds the assessment's share lock.
    await session.commit()
    return report


@router.get(_RUN + "/evidence", response_model=EvidenceManifestOut)
async def panelist_evidence_route(
    check_run_id: DbInt,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> EvidenceManifestOut:
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return await panelist_evidence_manifest(session, panelist.id, check_run_id, get_settings())


@router.get(_RUN + "/evidence/{reference_id}/page", response_model=EvidencePageOut)
async def panelist_evidence_page_route(
    check_run_id: DbInt,
    reference_id: Annotated[str, Path(pattern=r"^[a-f0-9]{64}$")],
    snapshot_id: Annotated[str, Query(pattern=r"^[a-f0-9]{64}$")],
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> EvidencePageOut:
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return await panelist_evidence_page(
        session, panelist.id, check_run_id, reference_id, snapshot_id, get_settings()
    )


@router.get(_RUN + "/document", response_model=ManuscriptViewerOut)
async def panelist_viewer_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> ManuscriptViewerOut:
    return await panelist_viewer(session, panelist.id, check_run_id)


@router.get(_RUN + "/document/paragraphs", response_model=DocumentParagraphsOut)
async def panelist_paragraphs_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> DocumentParagraphsOut:
    return await panelist_paragraphs(session, panelist.id, check_run_id)


@router.get(_RUN + "/document/file")
async def panelist_file_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> FileResponse:
    path = await panelist_file_path(session, panelist.id, check_run_id, get_settings())
    return FileResponse(path, media_type="application/pdf", headers=_PRIVATE_HEADERS)


@router.get(_RUN + "/document/images/{image_index}")
async def panelist_docx_image_route(
    check_run_id: DbInt,
    image_index: Annotated[DbInt, Path(ge=0)],
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> Response:
    settings = get_settings()
    enforce_action_rate_limit(settings, "docx_source_image", panelist.id)
    content, content_type = await panelist_docx_image(
        session, panelist.id, check_run_id, image_index, settings
    )
    return Response(content, media_type=content_type, headers=_PRIVATE_HEADERS)


# ---- findings: the panel's shared state --------------------------------------


@router.post(_RUN + "/findings/bulk-resolve", response_model=PanelistFindingActionOut)
async def bulk_resolve_route(
    check_run_id: DbInt,
    body: BulkResolveFlagsIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.bulk_resolve(session, panelist.id, check_run_id, body)


@router.get(_RUN + "/findings/{flag_id}/history", response_model=FindingHistoryOut)
async def finding_history_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> FindingHistoryOut:
    return await findings.history(session, panelist.id, check_run_id, flag_id)


@router.post(_RUN + "/findings/{flag_id}/annotate", response_model=PanelistFindingActionOut)
async def annotate_finding_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    body: AnnotateFlagIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.annotate(session, panelist.id, check_run_id, flag_id, body)


@router.post(_RUN + "/findings/{flag_id}/override", response_model=PanelistFindingActionOut)
async def dismiss_finding_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    body: OverrideFlagIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.dismiss(session, panelist.id, check_run_id, flag_id, body)


@router.post(_RUN + "/findings/{flag_id}/restore", response_model=PanelistFindingActionOut)
async def restore_finding_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    body: OverrideFlagIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.restore(session, panelist.id, check_run_id, flag_id, body)


@router.post(_RUN + "/findings/{flag_id}/confirm-finding", response_model=PanelistFindingActionOut)
async def confirm_finding_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    body: ConfirmFindingIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.confirm(session, panelist.id, check_run_id, flag_id, body)


@router.post(_RUN + "/findings/{flag_id}/confirm-source", response_model=PanelistFindingActionOut)
async def confirm_source_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    body: ConfirmCitationSourceIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.confirm_source(session, panelist.id, check_run_id, flag_id, body)


@router.post(_RUN + "/findings/{flag_id}/correct-values", response_model=PanelistFindingActionOut)
async def correct_values_route(
    check_run_id: DbInt,
    flag_id: DbInt,
    body: CorrectStatValuesIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistFindingActionOut:
    return await findings.correct_values(session, panelist.id, check_run_id, flag_id, body)


# ---- the chair: the group's result -------------------------------------------


@router.get(_RUN + "/panel", response_model=PanelComparisonOut)
async def chair_comparison_route(
    check_run_id: DbInt,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelComparisonOut:
    """The panel's submitted sheets side by side, for the chair only. Another
    panelist's draft is never part of it."""
    await require_chair_to_compare(session, panelist.id, check_run_id)
    run = await session.get(CheckRun, check_run_id)
    out = await comparison_for_run(session, run, get_settings(), viewer_id=panelist.id)
    await session.commit()
    return out


@router.post(_RUN + "/decision", response_model=PanelistReportOut)
async def record_result_route(
    check_run_id: DbInt,
    body: DecisionIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistReportOut:
    await record_result(
        session,
        panelist.id,
        check_run_id,
        body.decision,
        body.note,
        body.expected_revision,
        get_settings(),
    )
    report = await panelist_report(session, panelist.id, check_run_id)
    await session.commit()
    return report


@router.post(_RUN + "/reopen", response_model=PanelistReportOut)
async def reopen_result_route(
    check_run_id: DbInt,
    body: ReopenIn,
    session: Annotated[AsyncSession, Depends(get_session)],
    panelist: Annotated[Instructor, Depends(get_current_panelist)],
) -> PanelistReportOut:
    await reopen_result(
        session, panelist.id, check_run_id, body.reason, body.expected_revision, get_settings()
    )
    report = await panelist_report(session, panelist.id, check_run_id)
    await session.commit()
    return report
