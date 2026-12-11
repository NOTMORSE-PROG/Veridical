"""What a panelist may read of a check they were given (V-103, D-039).

Every function first asks `resolve_assigned_run`, then calls the
instructor's own builder with the owning instructor's id. Nothing here
assembles a report or reads a document itself.

The report is cut from the share link's projection (`app.share.service`)
by `app.panel.report_view`: no decision, no comment count, no private
reasoning, no panel data, and the instructor's recorded work withheld until
the panelist's own sheet is submitted. Findings and evidence are
at the share-link level too, and a finding's shared state (dismissed,
confirmed, who last acted) is shown from the start: it is the panel's own.
The Library and the reuse exploration list are not offered to panelists at
all.
"""

from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, get_settings
from app.models.enums import PanelSheetStatus
from app.models.panel import PanelSheet
from app.models.run import CheckRun
from app.panel.chair import chair_for_run, chair_out
from app.panel.findings_read import panelist_cards
from app.panel.freeze import result_is_recorded
from app.panel.reach import resolve_assigned_run
from app.panel.report_view import panelist_report_view
from app.panel.sheet_schemas import PanelistReportOut
from app.report.evidence_service import (
    EvidenceManifestOut,
    EvidencePageOut,
    get_evidence_manifest,
    get_evidence_page,
)
from app.report.module_scope import public_modules
from app.report.schemas import DocumentParagraphsOut, ManuscriptViewerOut
from app.report.service import (
    decision_note_rules,
    flags_for_check_run,
    get_manuscript_docx_image,
    get_manuscript_file_path,
    get_manuscript_paragraphs,
    get_manuscript_viewer,
    get_report,
)
from app.share.service import finding_flag_outs, public_detail_of, public_report


async def panelist_report(
    session: AsyncSession, panelist_id: int, check_run_id: int
) -> PanelistReportOut:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    report = await get_report(session, check_run_id, owner_id)
    # The share projection already has no comment count, no private
    # reasoning and no panel data. The decision is dropped by the view,
    # which names its fields; the instructor's recorded work is withheld
    # until this panelist's own sheet is submitted.
    public = public_report(report).model_copy(
        update={
            "subject": report.subject,
            "integrity_modules": public_modules(report.integrity_modules),
        }
    )
    status = await session.scalar(
        select(PanelSheet.status).where(
            PanelSheet.check_run_id == check_run_id, PanelSheet.panelist_id == panelist_id
        )
    )
    submitted = status == PanelSheetStatus.submitted
    run = await session.get(CheckRun, check_run_id)
    chair = chair_out(await chair_for_run(session, check_run_id), panelist_id)
    records = await finding_flag_outs(session, run, report.assessment_revision or 0)
    return PanelistReportOut(
        withheld_until_submitted=not submitted,
        report=panelist_report_view(public, submitted),
        flags=await panelist_cards(
            session,
            run.id,
            await flags_for_check_run(session, run.id),
            submitted,
            records,
            panelist_id,
        ),
        finding_details=[public_detail_of(record) for record in records],
        decision_note_rules=await decision_note_rules(session, run, report.status, get_settings()),
        chair=chair,
        is_chair=chair is not None and chair.is_you,
        result_recorded=await result_is_recorded(session, check_run_id),
    )


async def panelist_evidence_manifest(
    session: AsyncSession, panelist_id: int, check_run_id: int, settings: Settings
) -> EvidenceManifestOut:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    return await get_evidence_manifest(
        session, settings, check_run_id=check_run_id, instructor_id=owner_id, audience="public"
    )


async def panelist_evidence_page(
    session: AsyncSession,
    panelist_id: int,
    check_run_id: int,
    reference_id: str,
    snapshot_id: str,
    settings: Settings,
) -> EvidencePageOut:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    page = await get_evidence_page(
        session,
        reference_id,
        snapshot_id,
        settings,
        check_run_id=check_run_id,
        instructor_id=owner_id,
        audience="public",
    )
    # Rendering takes a while; an assignment removed meanwhile must not
    # still receive the page.
    await resolve_assigned_run(session, panelist_id, check_run_id)
    return page


async def panelist_viewer(
    session: AsyncSession, panelist_id: int, check_run_id: int
) -> ManuscriptViewerOut:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    return await get_manuscript_viewer(session, check_run_id, owner_id)


async def panelist_paragraphs(
    session: AsyncSession, panelist_id: int, check_run_id: int
) -> DocumentParagraphsOut:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    return await get_manuscript_paragraphs(session, check_run_id, owner_id)


async def panelist_file_path(
    session: AsyncSession, panelist_id: int, check_run_id: int, settings: Settings
) -> Path:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    return await get_manuscript_file_path(session, check_run_id, owner_id, settings)


async def panelist_docx_image(
    session: AsyncSession, panelist_id: int, check_run_id: int, image_index: int, settings: Settings
) -> tuple[bytes, str]:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    return await get_manuscript_docx_image(session, check_run_id, owner_id, image_index, settings)
