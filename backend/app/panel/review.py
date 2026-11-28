"""What a panelist may read of a check they were given (V-103, D-039).

Every function first asks `resolve_assigned_run`, then calls the
instructor's own builder with the owning instructor's id. Nothing here
assembles a report or reads a document itself.

The report is the share link's projection (`app.share.service`), with the
instructor's decision taken out: it never carried the comment count, the
instructor's private reasoning or any panel data. Findings and evidence are
at the share-link level too. The Library and the reuse exploration list are
not offered to panelists at all.
"""

from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.models.run import CheckRun
from app.panel.reach import resolve_assigned_run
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
    flags_for_check_run,
    get_manuscript_docx_image,
    get_manuscript_file_path,
    get_manuscript_paragraphs,
    get_manuscript_viewer,
    get_report,
)
from app.share.service import public_finding_details, public_report


async def panelist_report(
    session: AsyncSession, panelist_id: int, check_run_id: int
) -> PanelistReportOut:
    owner_id = await resolve_assigned_run(session, panelist_id, check_run_id)
    report = await get_report(session, check_run_id, owner_id)
    public = public_report(report).model_copy(
        update={
            "subject": report.subject,
            "integrity_modules": public_modules(report.integrity_modules),
            # The final decision is the instructor's (D-039); a panelist
            # neither records nor reads it.
            "decision": None,
            "decided_at": None,
            "decision_note": None,
        }
    )
    run = await session.get(CheckRun, check_run_id)
    return PanelistReportOut(
        report=public,
        flags=await flags_for_check_run(session, check_run_id),
        finding_details=await public_finding_details(session, run, report.assessment_revision or 0),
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
