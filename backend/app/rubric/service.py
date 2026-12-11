"""Rubric upload orchestration: file -> extraction -> decomposition ->
persisted rubric + criteria (F2.1, feeds the review screen 4c/4d), plus
versioning (F2.4, V-013): re-upload into an existing family, activate a
version, list families/versions, delete a version — all guarded so a
rubric with reports pinned to it is never silently mutated or dropped
(measurement integrity, TESTING.md §2).
"""

import asyncio
import logging
import unicodedata
import uuid
from collections.abc import AsyncIterator, Sequence
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import Subquery, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app import messages
from app.audit.service import write_audit_event
from app.checks.citations.recency import CitationRecencyFormatSettings, effective_settings
from app.config import Settings, get_settings
from app.errors import (
    ConflictError,
    InvalidPassMarkError,
    NotFoundError,
    OutcomeProgramConflictError,
    RubricChangedError,
    RubricLockedError,
    UnresolvedRubricIssuesError,
)
from app.ingest.admission import PreparationLease, preparation_scope
from app.ingest.service import detect_format, save_upload, select_extractor
from app.llm.base import LLMClient
from app.models.enums import CriterionScope, CriterionType, RubricKind, RubricParseStatus
from app.models.instructor import Instructor
from app.models.rubric import Criterion, Rubric
from app.models.run import CheckRun, CheckRunRubric
from app.panel.basis import sheet_max_points
from app.pipeline.applied_rubrics import effective_pass_mark, paper_criteria
from app.program_links import (
    check_programs_exist,
    clean_program_ids,
    program_names,
    replace_rubric_programs,
    rubric_program_ids,
)
from app.report.judgments import criterion_scale
from app.report.rubric_sections import rubric_section_copy
from app.rubric.issues import (
    acknowledge,
    initial_details,
    open_issue_ids,
    recheck,
    source_summary,
)
from app.rubric.schemas import (
    CitationRecencySettingsOut,
    RubricListItem,
    RubricPointsSummaryOut,
    UpdateCriteriaRequest,
)
from app.rubric.source import build_decomposition_source
from app.rubric.validate import attempt_decomposition
from app.so.schemas import OutcomeTagsUpdate
from app.so.service import (
    allowed_outcome_ids,
    check_outcome_ids,
    outcome_ids_by_criterion,
    program_conflicts,
    replace_criterion_tags,
    tags_by_criterion,
)
from app.storage import get_storage, storage_key_for

_logger = logging.getLogger(__name__)


async def create_rubric_from_upload(
    session: AsyncSession,
    chunks: AsyncIterator[bytes],
    filename: str,
    title: str,
    llm: LLMClient,
    settings: Settings | None = None,
    *,
    instructor_id: int,
    family_id: uuid.UUID | None = None,
    kind: RubricKind | None = None,
    pass_mark: Decimal | None = None,
) -> Rubric:
    """Share upload admission before a format family/version or stored file changes.

    `kind` and `pass_mark`, when sent with the upload, are the new version's
    own; otherwise a new version keeps its family's and a new rubric starts
    as general with the configured default pass mark."""
    settings = settings or get_settings()
    with preparation_scope(settings) as lease:
        work = asyncio.create_task(
            _create_rubric_from_upload(
                session,
                chunks,
                filename,
                title,
                llm,
                settings,
                instructor_id=instructor_id,
                family_id=family_id,
                preparation_lease=lease,
                kind=kind,
                pass_mark=pass_mark,
            )
        )
        try:
            return await asyncio.shield(work)
        except asyncio.CancelledError:
            while not work.done():
                try:
                    await asyncio.shield(work)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            if not work.cancelled():
                work.exception()
            raise


async def _create_rubric_from_upload(
    session: AsyncSession,
    chunks: AsyncIterator[bytes],
    filename: str,
    title: str,
    llm: LLMClient,
    settings: Settings | None = None,
    *,
    instructor_id: int,
    preparation_lease: PreparationLease,
    family_id: uuid.UUID | None = None,
    kind: RubricKind | None = None,
    pass_mark: Decimal | None = None,
) -> Rubric:
    """`family_id=None` (V-010 default) starts a brand-new family at
    version 1. `family_id` set (V-013, "Upload new format" on screen 4m)
    adds the next version to an EXISTING family — old versions, and
    anything pinned to them, are untouched. `instructor_id` is the
    authenticated caller (BUG-001/D-020) — a family_id owned by a
    different instructor reads as NotFoundError, same as an unknown one."""
    settings = settings or get_settings()

    version = 1
    # A new version starts with the programs of the family. Every sibling
    # carries the same ones (`set_rubric_family_program` writes every row at
    # once), so any one of them names the current value. Without this a
    # routine "upload a corrected format" would silently turn a format for
    # one program back into one offered for every program.
    family_program_ids: list[int] = []
    # The family's citation recency setting is carried forward the same way.
    family_citation_recency: dict | None = None
    # A new version starts with the kind and pass mark of the newest one, so
    # re-uploading a format never silently resets them.
    inherited: dict[str, Any] = {}
    previous_version_id: int | None = None
    if family_id is not None:
        await _lock_rubric_family(session, family_id, instructor_id)
        siblings = (
            await session.scalars(
                select(Rubric)
                .where(Rubric.rubric_family_id == family_id, Rubric.instructor_id == instructor_id)
                .execution_options(populate_existing=True)
            )
        ).all()
        if not siblings:
            raise NotFoundError(f"No rubric family {family_id}.")
        version = max(r.version for r in siblings) + 1
        family_program_ids = (await rubric_program_ids(session, [siblings[0].id]))[siblings[0].id]
        family_citation_recency = siblings[0].citation_recency
        newest = max(siblings, key=lambda r: r.version)
        inherited = {"kind": newest.kind, "pass_mark": newest.pass_mark}
        previous_version_id = newest.id
    # Chosen in the upload dialog: these win over what the family had.
    if kind is not None:
        inherited["kind"] = kind
    if pass_mark is not None:
        inherited["pass_mark"] = _stored_pass_mark(pass_mark)

    # The row exists (and has its id) before the file does — same pattern
    # as manuscript ingestion: the server-owned id names the stored file,
    # never the user-supplied filename.
    rubric = Rubric(
        instructor_id=instructor_id,
        title=title,
        source_file="",
        program_id=family_program_ids[0] if family_program_ids else None,
        citation_recency=family_citation_recency,
        **inherited,
        **({"rubric_family_id": family_id, "version": version} if family_id is not None else {}),
    )
    session.add(rubric)
    await session.flush()
    await replace_rubric_programs(session, [rubric.id], family_program_ids)
    await session.commit()
    await session.refresh(rubric)

    suffix = Path(filename).suffix.lower()[:8]
    dest = settings.data_dir / settings.rubric_upload_subdir / f"{rubric.id}{suffix}"
    publication_attempted = False
    try:
        await save_upload(chunks, dest, settings)
        extractor = select_extractor(detect_format(dest))
        result = await preparation_lease.run(extractor, str(dest), settings)
        storage = get_storage(settings)
        try:
            publication_attempted = True
            await preparation_lease.run(
                storage.put_file, dest, storage_key_for(settings, str(dest))
            )
        finally:
            storage.close()
        rubric.source_file = str(dest)
        await session.commit()

    except Exception:
        if publication_attempted:
            try:
                storage = get_storage(settings)
                try:
                    await preparation_lease.run(
                        storage.delete, storage_key_for(settings, str(dest))
                    )
                finally:
                    storage.close()
            except Exception as cleanup_error:
                _logger.warning(
                    "Required-format source cleanup failed (%s)", type(cleanup_error).__name__
                )
        # BUG-027: an unreadable/corrupt file raises here, before there is
        # anything for the instructor to review (attempt_decomposition
        # below never raises, V-011 — everything after this point always
        # succeeds with a real, if possibly `needs_review`, outcome). Left
        # uncaught, the rubric row created above survives as a permanent
        # 0-criteria "Draft" — the family's new highest version — which
        # makes ReviewCriteriaPage's `readOnly` check treat the real
        # active version as superseded, contradicting its own "This
        # rubric is active" message on the same screen. Unlike a failed
        # MANUSCRIPT ingestion (kept as a permanent, informative row,
        # BUG-016 — the dashboard's whole job is listing every upload
        # attempt), a rubric VERSION that never had anything reviewable
        # was never real: delete it rather than leave a ghost in Version
        # History.
        #
        # backend review finding: if the exception that landed us here
        # was itself a DB-level failure mid-flush (a dropped connection,
        # a Neon idle-suspend blip — app/db.py's check_connectivity
        # docstring already documents this as a live condition), the
        # session needs a rollback before it can issue the DELETE below —
        # otherwise that commit raises its own DBAPIError, the original
        # exception never propagates, and the orphaned row survives
        # anyway (reproduced live: forcing a poisoned transaction here
        # left the ghost row in place). Same pattern as BUG-032
        # (app/pipeline/machine.py's except blocks) — rollback expires
        # the ORM object's attributes, so a refresh is needed before
        # `session.delete(rubric)` touches it again.
        await session.rollback()
        await session.refresh(rubric)
        dest.unlink(missing_ok=True)
        await session.delete(rubric)
        await session.commit()
        raise

    # BUG-566: recovered tables go to the model cell by cell, repeated
    # copies are read once, and values that differ between copies (names
    # filled in on each one) never leave the server.
    source = build_decomposition_source(result, settings)

    # Never raises (V-011): a persistent failure comes back as a
    # needs_review outcome, not an exception — the upload always succeeds
    # and lands the instructor on a reviewable rubric (charter rule 1).
    outcome = await attempt_decomposition(
        session,
        rubric.id,
        source.gate_blocks,
        source.prompt_text,
        llm,
        settings,
        source=source,
    )

    rows = [
        Criterion(
            rubric_id=rubric.id,
            type=CriterionType(criterion.type),
            text=criterion.text,
            evidence=criterion.evidence_needed,
            weight=Decimal(str(criterion.weight)),
            position=position,
            # V-069 AC1: structured, never squashed into `evidence` prose.
            # BUG-566: each level carries where in the format it was found.
            levels=[lvl.model_dump() for lvl in criterion.levels] if criterion.levels else None,
        )
        for position, criterion in enumerate(outcome.criteria)
    ]
    session.add_all(rows)
    await session.flush()
    if previous_version_id is not None:
        previous = await session.get(Rubric, previous_version_id)
        if previous is not None:
            await _carry_from_previous_version(session, rubric, previous, rows, instructor_id)
    rubric.parse_status = (
        RubricParseStatus.needs_review if outcome.needs_review else RubricParseStatus.parsed
    )
    rubric.parse_issues = outcome.issues or None
    rubric.parse_issue_details = initial_details(outcome.issue_details, rows)
    rubric.source_snapshot = source.to_snapshot()
    await session.commit()
    await session.refresh(rubric, attribute_names=["criteria"])
    return rubric


def _criterion_text_key(text: str) -> str:
    """How criteria of two versions are matched: compatibility forms folded,
    spacing collapsed, case ignored and punctuation at the end dropped, so a
    re-typed full stop or a double space does not count as a new requirement."""
    folded = " ".join(unicodedata.normalize("NFKC", text).split()).casefold()
    end = len(folded)
    while end and (unicodedata.category(folded[end - 1]).startswith("P") or folded[end - 1] == " "):
        end -= 1
    return folded[:end]


async def _carry_from_previous_version(
    session: AsyncSession,
    rubric: Rubric,
    previous: Rubric,
    rows: list[Criterion],
    instructor_id: int,
) -> None:
    """A re-uploaded format is parsed afresh, so its criteria are new rows.
    A new criterion whose text matches exactly one criterion of the version
    before (`_criterion_text_key`), and no other new criterion, is the same
    requirement: it keeps that criterion's scope and Student Outcome tags,
    so the instructor does not redo them. Anything else starts as a paper
    criterion with no tags; a near match is never guessed at. Carried tags
    are checked again like any other tag save (still the instructor's, and
    not from a set for another program), and the rubric records which
    earlier criteria's tags were not carried so the review screen can say."""
    old_rows = (
        await session.scalars(select(Criterion).where(Criterion.rubric_id == previous.id))
    ).all()
    previous_tags = await outcome_ids_by_criterion(session, [c.id for c in old_rows])
    old_by_text: dict[str, list[Criterion]] = {}
    for criterion in old_rows:
        old_by_text.setdefault(_criterion_text_key(criterion.text), []).append(criterion)
    new_by_text: dict[str, list[Criterion]] = {}
    for row in rows:
        new_by_text.setdefault(_criterion_text_key(row.text), []).append(row)
    allowed = await allowed_outcome_ids(
        session,
        instructor_id,
        [oid for ids in previous_tags.values() for oid in ids],
        await _rubric_program_ids(session, rubric.id),
    )
    wanted: dict[int, list[int]] = {}
    not_carried: list[dict] = []
    for old in old_rows:
        tags = previous_tags.get(old.id, [])
        key = _criterion_text_key(old.text)
        matches = new_by_text.get(key, [])
        if len(old_by_text[key]) == 1 and len(matches) == 1:
            new = matches[0]
            new.scope = old.scope
            kept = [oid for oid in tags if oid in allowed]
            if kept:
                wanted[new.id] = kept
            if len(kept) < len(tags):
                not_carried.append(_not_carried(old, "outcome_not_allowed"))
        elif tags:
            not_carried.append(_not_carried(old, "ambiguous" if matches else "no_match"))
    changes = await replace_criterion_tags(session, wanted)
    if changes:
        await write_audit_event(
            session,
            event_type="so_tags_changed",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "instructor_id": instructor_id,
                "rubric_id": rubric.id,
                "carried_from_rubric_id": previous.id,
                "changes": changes,
            },
        )
    rubric.tag_carry_report = {
        "from_rubric_id": previous.id,
        "from_version": previous.version,
        "carried_count": len(wanted),
        "not_carried_count": len(not_carried),
        "not_carried": not_carried,
    }


def _not_carried(criterion: Criterion, reason: str) -> dict:
    return {"criterion_id": criterion.id, "text": criterion.text, "reason": reason}


async def _lock_rubric_family(
    session: AsyncSession, family_id: uuid.UUID, instructor_id: int
) -> None:
    # Family writers must acquire siblings in one order before touching a target.
    # Otherwise confirmation can deadlock with a family-wide program change.
    ids = (
        await session.scalars(
            select(Rubric.id)
            .where(Rubric.rubric_family_id == family_id, Rubric.instructor_id == instructor_id)
            .order_by(Rubric.id)
            .with_for_update()
        )
    ).all()
    if not ids:
        raise NotFoundError(f"No rubric family {family_id}.")


async def get_rubric(
    session: AsyncSession, rubric_id: int, instructor_id: int, *, for_update: bool = False
) -> Rubric:
    """Row-level authorized (BUG-001/D-020): a rubric owned by a different
    instructor reads as NotFoundError, identical to an unknown id — no
    existence leak, same pattern as `_owned_check_run` in
    `app/report/service.py`."""
    if for_update:
        family_id = await session.scalar(
            select(Rubric.rubric_family_id).where(
                Rubric.id == rubric_id, Rubric.instructor_id == instructor_id
            )
        )
        if family_id is None:
            raise NotFoundError(f"No rubric with id {rubric_id}.")
        await _lock_rubric_family(session, family_id, instructor_id)
    query = (
        select(Rubric)
        .where(Rubric.id == rubric_id, Rubric.instructor_id == instructor_id)
        .options(selectinload(Rubric.criteria))
    )
    if for_update:
        query = query.execution_options(populate_existing=True)
    rubric = await session.scalar(query)
    if rubric is None:
        raise NotFoundError(f"No rubric with id {rubric_id}.")
    max_version = await session.scalar(
        select(func.max(Rubric.version)).where(Rubric.rubric_family_id == rubric.rubric_family_id)
    )
    # Not an ORM column — attached so RubricOut.model_validate(rubric,
    # from_attributes=True) can read it like any other field (CODING.md
    # §2: routers stay thin, shaping stays here).
    rubric.is_latest_version = max_version == rubric.version  # type: ignore[attr-defined]
    rubric.can_edit_criteria = (  # type: ignore[attr-defined]
        rubric.is_latest_version and not await _has_reports(session, rubric_id)
    )
    shown = await _program_view(session, [rubric.id])
    rubric.program_ids, rubric.programs = shown[rubric.id]  # type: ignore[attr-defined]
    rubric.program = rubric.programs[0] if rubric.programs else None  # type: ignore[attr-defined]
    rubric.citation_recency_settings = _recency_view(rubric.citation_recency)  # type: ignore[attr-defined]
    rubric.effective_pass_mark = float(effective_pass_mark(rubric, get_settings()))  # type: ignore[attr-defined]
    rubric.source_summary = source_summary(rubric)  # type: ignore[attr-defined]
    rubric.points_summary = _points_summary(rubric)  # type: ignore[attr-defined]
    tags = await tags_by_criterion(session, [c.id for c in rubric.criteria])
    for criterion in rubric.criteria:
        criterion.student_outcomes = tags.get(criterion.id, [])  # type: ignore[attr-defined]
    return rubric


def _recency_view(stored: dict | None) -> CitationRecencySettingsOut:
    try:
        return CitationRecencySettingsOut(**effective_settings(stored, get_settings()))
    except ValueError:
        # A saved setting that no longer validates is shown as such; the
        # check reports it as unassessed instead of guessing a window.
        return CitationRecencySettingsOut(
            **effective_settings(None, get_settings()), saved_setting_invalid=True
        )


async def set_rubric_family_citation_recency(
    session: AsyncSession,
    family_id: uuid.UUID,
    body: CitationRecencyFormatSettings,
    instructor_id: int,
) -> CitationRecencySettingsOut:
    """Sets the whole family's citation recency setting in one write, like
    `set_rubric_family_program`. A field left null uses the configured
    default; all fields null clears the setting. Reports already made keep
    the values recorded with them."""
    await _lock_rubric_family(session, family_id, instructor_id)
    stored = body.model_dump(exclude_none=True) or None
    await session.execute(
        update(Rubric)
        .where(Rubric.rubric_family_id == family_id, Rubric.instructor_id == instructor_id)
        .values(citation_recency=stored)
    )
    await session.commit()
    return _recency_view(stored)


async def _rubric_program_ids(session: AsyncSession, rubric_id: int) -> list[int]:
    return (await rubric_program_ids(session, [rubric_id]))[rubric_id]


async def _program_view(
    session: AsyncSession, rubric_ids: list[int]
) -> dict[int, tuple[list[int], list[str]]]:
    """Per version row: its program ids and their names, in program id order."""
    linked = await rubric_program_ids(session, rubric_ids)
    names = await program_names(session, [p for ids in linked.values() for p in ids])
    return {
        rubric_id: (ids, [names[p] for p in ids if p in names]) for rubric_id, ids in linked.items()
    }


def _points_summary(rubric: Rubric) -> RubricPointsSummaryOut | None:
    """What the rubric's points add up to, stated for both readers: the
    panel's sheets (presentation included) and the written paper alone."""
    panel = sheet_max_points(rubric)
    if panel <= 0:
        return None
    paper = sum(
        (
            max(Decimal(str(level.points)) for level in scale)
            for criterion in paper_criteria(rubric)
            if (scale := criterion_scale(criterion)) is not None
        ),
        Decimal(0),
    )
    mark = effective_pass_mark(rubric, get_settings())
    pass_panel = round(panel * mark / 100, 2)
    pass_paper = round(paper * mark / 100, 2)
    copy = rubric_section_copy()
    return RubricPointsSummaryOut(
        panel_max_points=float(panel),
        paper_max_points=float(paper),
        presentation_max_points=float(panel - paper),
        pass_points_panel=float(pass_panel),
        pass_points_paper=float(pass_paper) if paper > 0 else None,
        note=copy["rubric_points_note" if panel != paper else "rubric_points_note_same"].format(
            panel=f"{panel:g}",
            paper=f"{paper:g}",
            presentation=f"{panel - paper:g}",
            pass_points=f"{pass_panel:g}",
        ),
    )


def _stored_pass_mark(value: Decimal | None) -> Decimal | None:
    """The pass mark exactly as sent. The column keeps two decimal places; a
    finer value is refused rather than rounded, because rounding 79.995 to
    80.00 would quietly move the line a paper has to reach."""
    if value is None:
        return None
    if value != value.quantize(Decimal("0.01")):
        raise InvalidPassMarkError(
            "A pass mark can have at most two decimal places. Enter a value such as 80 or 79.5."
        )
    return value


def _checks_using(rubric_id: int) -> Subquery:
    """Ids of the checks that apply this rubric, as the primary rubric or as
    one of several (V-099). Either way the version is pinned."""
    return (
        select(CheckRun.id)
        .where(CheckRun.rubric_id == rubric_id)
        .union(select(CheckRunRubric.check_run_id).where(CheckRunRubric.rubric_id == rubric_id))
        .subquery()
    )


async def _has_reports(session: AsyncSession, rubric_id: int) -> bool:
    count = await session.scalar(select(func.count()).select_from(_checks_using(rubric_id)))
    return bool(count)


async def _activate_only(session: AsyncSession, rubric: Rubric) -> None:
    """Exactly one active version per family (F2.4 AC) — deactivate every
    sibling before activating this one, in the same transaction."""
    await session.execute(
        update(Rubric)
        .where(Rubric.rubric_family_id == rubric.rubric_family_id, Rubric.id != rubric.id)
        .values(is_active=False)
    )
    rubric.is_active = True


async def update_criteria(
    session: AsyncSession, rubric_id: int, body: UpdateCriteriaRequest, instructor_id: int
) -> Rubric:
    """Screen 4d's Save/Confirm action (F2.3): replaces the full criteria
    set (edits, additions, deletions) in one transaction, and — only when
    the instructor explicitly confirms — activates the rubric. Nothing
    runs against a rubric before that flip (charter rule 1: the human
    confirms the parse).

    F2.4 edge case: editing the ACTIVE version once it has reports pinned
    to it would silently change what those reports measured — blocked;
    the instructor uploads a new version instead (`family_id=` on
    create_rubric_from_upload)."""
    rubric = await get_rubric(session, rubric_id, instructor_id, for_update=True)
    if not rubric.can_edit_criteria:
        raise RubricLockedError(
            "This version is used by a check or belongs to the version history "
            "and can no longer be edited. Upload a new version instead "
            "(old reports stay pinned to this one)."
        )
    if body.expected_revision is not None and body.expected_revision != rubric.revision:
        raise RubricChangedError(
            "This format changed since it was loaded. Load the latest version before saving again."
        )
    existing = {c.id: c for c in rubric.criteria}
    incoming_ids = {c.id for c in body.criteria if c.id is not None}

    unknown_ids = incoming_ids - existing.keys()
    if unknown_ids:
        raise NotFoundError(f"Criteria {sorted(unknown_ids)} do not belong to rubric {rubric_id}.")

    # V-101: tags are checked before anything is written, so a refused tag
    # leaves the whole save undone.
    await check_outcome_ids(
        session,
        instructor_id,
        [oid for c in body.criteria for oid in (c.so_outcome_ids or [])],
        await _rubric_program_ids(session, rubric.id),
    )

    stale_ids = existing.keys() - incoming_ids
    if stale_ids:
        await session.execute(delete(Criterion).where(Criterion.id.in_(stale_ids)))

    saved_rows: list[tuple[Criterion, list[int] | None]] = []
    for position, criterion_in in enumerate(body.criteria):
        # V-069 round-trips the parsed scale; since V-108 the instructor may
        # also write or change it here, checked by `CriterionIn`. A hand-made
        # scale carries origin "instructor" and is not traced to the source.
        levels = [lvl.model_dump() for lvl in criterion_in.levels] if criterion_in.levels else None
        if criterion_in.id is None:
            row = Criterion(
                rubric_id=rubric_id,
                type=CriterionType(criterion_in.type),
                text=criterion_in.text,
                evidence=criterion_in.evidence,
                weight=Decimal(str(criterion_in.weight)),
                position=position,
                levels=levels,
                scope=CriterionScope(criterion_in.scope or CriterionScope.paper.value),
            )
            session.add(row)
        else:
            row = existing[criterion_in.id]
            row.type = CriterionType(criterion_in.type)
            row.text = criterion_in.text
            row.evidence = criterion_in.evidence
            row.weight = Decimal(str(criterion_in.weight))
            row.position = position
            row.levels = levels
            if criterion_in.scope is not None:
                row.scope = CriterionScope(criterion_in.scope)
        saved_rows.append((row, criterion_in.so_outcome_ids))

    if "kind" in body.model_fields_set and body.kind is not None:
        rubric.kind = RubricKind(body.kind)
    if "pass_mark" in body.model_fields_set:
        rubric.pass_mark = _stored_pass_mark(body.pass_mark)

    # BUG-566: the saved levels are traced to the stored source again, so an
    # issue an edit fixed is resolved and one it caused is raised; then the
    # instructor's acknowledgements are recorded.
    await session.flush()
    # V-101: a row sent without `so_outcome_ids` keeps its tags; a new row
    # sent without them starts untagged.
    tag_changes = await replace_criterion_tags(
        session, {row.id: ids for row, ids in saved_rows if ids is not None}
    )
    if tag_changes:
        await write_audit_event(
            session,
            event_type="so_tags_changed",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={
                "instructor_id": instructor_id,
                "rubric_id": rubric_id,
                "changes": tag_changes,
            },
        )
    rows = (
        await session.scalars(
            select(Criterion)
            .where(Criterion.rubric_id == rubric_id)
            .execution_options(populate_existing=True)
        )
    ).all()
    recheck(rubric, list(rows), get_settings())
    instructor = await session.get(Instructor, instructor_id)
    if instructor is not None:
        acknowledge(session, rubric, body.acknowledgements, instructor, list(rows), get_settings())
    rubric_revision = rubric.revision
    if rubric.is_active:
        # An active version grades every new check, so it never holds an open
        # issue: an edit that would leave one is refused and nothing is saved.
        # The instructor resolves or keeps it in the same save, or edits a
        # new version instead.
        still_open = open_issue_ids(rubric)
        if still_open:
            await session.rollback()
            raise UnresolvedRubricIssuesError(
                _ACTIVE_UNRESOLVED_MESSAGE, still_open, revision=rubric_revision
            )
    rubric.revision += 1
    saved_revision = rubric.revision
    blocked = open_issue_ids(rubric) if body.confirm and not rubric.is_active else []

    if body.confirm and not blocked:
        # BUG-052: confirming used to reset `parse_status` to `parsed` and
        # wipe `parse_issues` unconditionally -- true in the narrow sense
        # that the instructor's review IS the human-in-the-loop resolution
        # (charter rule 1), but it erased the one piece of information the
        # rest of the product needs to keep showing: THAT the parser
        # flagged this rubric before it was confirmed. `parse_status`/
        # `parse_issues` are left exactly as `attempt_decomposition` (or a
        # prior save) set them -- confirming activates the rubric, it does
        # not retroactively rewrite the parser's own history. Nothing else
        # in the pipeline gates on `parse_status` (grepped: only the
        # pre-confirm review-screen banner reads it), so a rubric staying
        # `needs_review` after activation blocks nothing; it only means
        # the report can honestly say so (`ReportOut.rubric_needs_review`).
        await _activate_only(session, rubric)

    await session.commit()
    if blocked:
        # The edits and acknowledgements are saved; only activation waits.
        # The new revision is returned so the client can save again on it
        # without reloading (and without adopting another tab's save unseen).
        raise UnresolvedRubricIssuesError(_UNRESOLVED_MESSAGE, blocked, revision=saved_revision)
    await session.refresh(rubric, attribute_names=["criteria"])
    return await get_rubric(session, rubric_id, instructor_id)


async def update_outcome_tags(
    session: AsyncSession, rubric_id: int, body: OutcomeTagsUpdate, instructor_id: int
) -> Rubric:
    """Sets Student Outcome tags on any version of a format, including one a
    check already used: unlike the criteria themselves, tags are not part of
    what a check measured. Each check keeps its own copy of the tags taken
    when it started (`app/so/snapshot.py`), so a finished report does not
    change; only checks started afterwards, or a check whose copy the
    instructor refreshes, use the new tags."""
    rubric = await get_rubric(session, rubric_id, instructor_id, for_update=True)
    own_ids = {c.id for c in rubric.criteria}
    unknown = sorted({item.criterion_id for item in body.criteria} - own_ids)
    if unknown:
        raise NotFoundError(f"Criteria {unknown} do not belong to rubric {rubric_id}.")
    wanted: dict[int, list[int]] = {}
    for item in body.criteria:
        wanted[item.criterion_id] = item.so_outcome_ids
    await check_outcome_ids(
        session,
        instructor_id,
        [oid for ids in wanted.values() for oid in ids],
        await _rubric_program_ids(session, rubric.id),
    )
    changes = await replace_criterion_tags(session, wanted)
    if changes:
        await write_audit_event(
            session,
            event_type="so_tags_changed",
            check_run_id=None,
            instructor_id=instructor_id,
            payload={"instructor_id": instructor_id, "rubric_id": rubric_id, "changes": changes},
        )
    await session.commit()
    return await get_rubric(session, rubric_id, instructor_id)


_ACTIVE_UNRESOLVED_MESSAGE = (
    "This format is active, and this change would leave items to check open. "
    "Nothing was saved. Correct or keep each item in the same save, or make the "
    "change in a new version."
)
_UNRESOLVED_MESSAGE = (
    "This format has items to check that are still open. Correct or keep each "
    "one before activating it."
)


async def activate_rubric(session: AsyncSession, rubric_id: int, instructor_id: int) -> Rubric:
    """Screen 4m's "Activate" action — switch which EXISTING version is
    active without touching its criteria (unlike confirm, which follows
    an edit)."""
    rubric = await get_rubric(session, rubric_id, instructor_id, for_update=True)
    if rubric.is_active:
        return rubric
    blocked = open_issue_ids(rubric)
    if blocked:
        raise UnresolvedRubricIssuesError(_UNRESOLVED_MESSAGE, blocked, revision=rubric.revision)
    await _activate_only(session, rubric)
    rubric.revision += 1
    await session.commit()
    return await get_rubric(session, rubric_id, instructor_id)


async def _to_list_items(session: AsyncSession, rubrics: Sequence[Rubric]) -> list[RubricListItem]:
    # One program lookup for the whole list, not one per row.
    shown = await _program_view(session, [r.id for r in rubrics])
    return [await _to_list_item(session, r, shown[r.id]) for r in rubrics]


async def _to_list_item(
    session: AsyncSession, rubric: Rubric, shown: tuple[list[int], list[str]]
) -> RubricListItem:
    program_ids, programs = shown
    criteria_count = await session.scalar(
        select(func.count()).select_from(Criterion).where(Criterion.rubric_id == rubric.id)
    )
    report_count = await session.scalar(select(func.count()).select_from(_checks_using(rubric.id)))
    return RubricListItem(
        id=rubric.id,
        rubric_family_id=rubric.rubric_family_id,
        version=rubric.version,
        title=rubric.title,
        is_active=rubric.is_active,
        created_at=rubric.created_at,
        criteria_count=criteria_count or 0,
        report_count=report_count or 0,
        program=programs[0] if programs else None,
        program_ids=program_ids,
        programs=programs,
    )


async def list_rubric_versions(
    session: AsyncSession, family_id: uuid.UUID, instructor_id: int
) -> list[RubricListItem]:
    """Row-level authorized (BUG-001/D-020): a family owned by a different
    instructor reads as NotFoundError, same as an unknown id."""
    rubrics = (
        await session.scalars(
            select(Rubric)
            .where(Rubric.rubric_family_id == family_id, Rubric.instructor_id == instructor_id)
            .order_by(Rubric.version.desc())
        )
    ).all()
    if not rubrics:
        raise NotFoundError(f"No rubric family {family_id}.")
    return await _to_list_items(session, rubrics)


async def list_rubric_families(session: AsyncSession, instructor_id: int) -> list[RubricListItem]:
    """One row per family (screen 4m's top-level list) — the active
    version if one exists, else the latest version. Two families (e.g.
    a CS format and an IT format) coexist independently (ticket edge
    case)."""
    rubrics = (
        await session.scalars(
            select(Rubric)
            .where(Rubric.instructor_id == instructor_id)
            .order_by(Rubric.rubric_family_id, Rubric.is_active.desc(), Rubric.version.desc())
        )
    ).all()
    seen: set[uuid.UUID] = set()
    representatives = []
    for rubric in rubrics:
        if rubric.rubric_family_id not in seen:
            seen.add(rubric.rubric_family_id)
            representatives.append(rubric)
    return await _to_list_items(session, representatives)


async def set_rubric_family_program(
    session: AsyncSession,
    family_id: uuid.UUID,
    program_ids: Sequence[int] | None,
    instructor_id: int,
) -> list[RubricListItem]:
    """Screen 4m: sets the programs of the WHOLE family in one write (an
    empty list clears them: offered for every program) -- every version
    row, not just the latest, so an older (still-readable, V-013) version
    of the family never disagrees with its own family's current programs.
    Row-level authorized: a family owned by a different instructor reads
    as NotFoundError, same as every other rubric lookup in this module."""
    await _lock_rubric_family(session, family_id, instructor_id)
    rubrics = (
        await session.scalars(
            select(Rubric).where(
                Rubric.rubric_family_id == family_id, Rubric.instructor_id == instructor_id
            )
        )
    ).all()
    if not rubrics:
        raise NotFoundError(f"No rubric family {family_id}.")
    wanted = clean_program_ids(program_ids)
    await check_programs_exist(session, wanted)
    # V-101: a family tied to programs must not keep tags from a set tied
    # only to other programs; the instructor removes those first.
    conflicts = await program_conflicts(session, program_ids=wanted, rubric_family_id=family_id)
    if conflicts:
        raise OutcomeProgramConflictError(messages.SO_PROGRAM_CONFLICT, conflicts)
    await replace_rubric_programs(session, [r.id for r in rubrics], wanted)
    await session.commit()
    return await list_rubric_versions(session, family_id, instructor_id)


async def set_rubric_family_title(
    session: AsyncSession, family_id: uuid.UUID, title: str, instructor_id: int
) -> list[RubricListItem]:
    """V-108: renames every version of a rubric family, like the program
    above. The name is a label: criteria, levels and finished checks are
    unchanged, though reports show the rubric under its current name."""
    await _lock_rubric_family(session, family_id, instructor_id)
    rubrics = (
        await session.scalars(
            select(Rubric).where(
                Rubric.rubric_family_id == family_id, Rubric.instructor_id == instructor_id
            )
        )
    ).all()
    if not rubrics:
        raise NotFoundError(f"No rubric family {family_id}.")
    previous = rubrics[0].title
    await session.execute(
        update(Rubric).where(Rubric.rubric_family_id == family_id).values(title=title)
    )
    await write_audit_event(
        session,
        event_type="rubric_renamed",
        check_run_id=None,
        instructor_id=instructor_id,
        payload={
            "instructor_id": instructor_id,
            "rubric_family_id": str(family_id),
            "rubric_ids": sorted(r.id for r in rubrics),
            "previous_title_chars": len(previous),
            "title_chars": len(title),
        },
    )
    await session.commit()
    return await list_rubric_versions(session, family_id, instructor_id)


async def delete_rubric(session: AsyncSession, rubric_id: int, instructor_id: int) -> None:
    """F2.4 AC: blocked (with an explanation) when reports are pinned to
    this version — history is immutable."""
    rubric = await get_rubric(session, rubric_id, instructor_id, for_update=True)
    if await _has_reports(session, rubric_id):
        raise ConflictError(
            "This version has reports based on it and can't be deleted. "
            "History stays available for comparability."
        )
    await session.delete(rubric)
    await session.commit()
