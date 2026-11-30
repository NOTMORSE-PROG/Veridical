"""Originality and reuse overview for the dashboard (F7, F8).

Read-only: every figure is aggregated from what the originality check already
saved (its `check_result` and `flag` rows). Nothing is compared again here, so
the overview can never disagree with the reports it summarises.

A manuscript is counted through its newest completed check only, the same run
`GET /stats` counts and the Review Desk links to. Overlap is described as a
band over a count of matched passages, never as a similarity percentage: a
match is a lead for the instructor to compare, not a verdict.
"""

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from sqlalchemy import BigInteger, Numeric, and_, case, cast, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.selectable import CTE

from app.config import Settings, get_settings
from app.dashboard.schemas import (
    MatchedRecordCount,
    OriginalityBand,
    OriginalityBandCount,
    OriginalityLibraryScope,
    OriginalityManuscriptRow,
    OriginalityOverview,
    OriginalityProgramCount,
    OriginalitySort,
    OriginalitySummary,
    PaginatedOriginalityManuscripts,
    ReasonCount,
    ReasonCounts,
    ReuseFindingCounts,
    ReuseLevelCounts,
    ReuseLevelRef,
    TopMatchedRecord,
)
from app.dashboard.service import program_condition
from app.groups.service import UNSET_PROGRAM_FILTER
from app.library.schemas import LibraryRecordRefOut
from app.library.service import library_record_refs
from app.models.enums import CheckKind, CheckRunStatus, LibraryEntryStatus, ManuscriptOrigin
from app.models.group import Group, Program
from app.models.library import LibraryEntry
from app.models.manuscript import Manuscript
from app.models.run import CheckResult, CheckRun, Flag

_INCLUDED = "included"
_STATES = ("open", "confirmed", "set_aside")


@dataclass(frozen=True)
class _Level:
    key: str
    label: str
    kinds: tuple[str, ...]
    # False for a lead about the instructor's own earlier upload of the same
    # work: that is a resubmission question, so its record is not listed as a
    # matched source.
    names_matched_record: bool
    # A finding of one of `floor_kinds` that was not set aside puts the
    # manuscript in at least `floor_band`, however few passages matched.
    floor_band: OriginalityBand | None = None
    floor_kinds: tuple[str, ...] = ()


@lru_cache(maxsize=1)
def _copy() -> dict[str, Any]:
    path = Path(__file__).parent / "data" / "originality_overview.json"
    return json.loads(path.read_text("utf-8"))


@lru_cache(maxsize=1)
def _levels() -> tuple[_Level, ...]:
    """Kinds of reuse finding, strongest first, with a last level for any
    kind the data file does not list so no finding drops out of the totals."""
    copy = _copy()
    listed = tuple(
        _Level(
            key=level["key"],
            label=level["label"],
            kinds=tuple(level["kinds"]),
            names_matched_record=level["names_matched_record"],
            floor_band=OriginalityBand(floor["band"]) if floor else None,
            floor_kinds=tuple(floor["kinds"]) if floor else (),
        )
        for level in copy["levels"]
        for floor in (level.get("band_floor"),)
    )
    other = copy["other_level"]
    return (*listed, _Level(other["key"], other["label"], (), True))


def _reason_counts(counts: dict[str, int], labels: dict[str, str]) -> ReasonCounts:
    unknown = _copy()["unknown_reason"]
    return ReasonCounts(
        total=sum(counts.values()),
        reasons=[
            ReasonCount(reason=reason, label=labels.get(reason, unknown), count=count)
            for reason, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        ],
    )


# The steps of the scale, lowest first; a step's position is its rank.
_SCALE = (
    OriginalityBand.none,
    OriginalityBand.low,
    OriginalityBand.medium,
    OriginalityBand.high,
)


def _passage_ranges(settings: Settings) -> dict[OriginalityBand, tuple[int | None, int | None]]:
    medium = settings.originality_overview_medium_min_passages
    high = settings.originality_overview_high_min_passages
    return {
        OriginalityBand.none: (0, 0),
        OriginalityBand.low: (1, medium - 1),
        OriginalityBand.medium: (medium, high - 1),
        OriginalityBand.high: (high, None),
        OriginalityBand.not_compared: (None, None),
    }


def _flag_kind() -> ColumnElement[str]:
    return Flag.detail["kind"].astext


def _state_filters() -> dict[str, ColumnElement[bool]]:
    """The same three states the report uses: a dismissed finding is set
    aside whatever else is recorded on it, and is never open."""
    return {
        "open": and_(Flag.overridden.is_(False), Flag.finding_confirmed.is_(False)),
        "confirmed": and_(Flag.overridden.is_(False), Flag.finding_confirmed.is_(True)),
        "set_aside": Flag.overridden.is_(True),
    }


def _level_filter(level: _Level, listed_kinds: tuple[str, ...]) -> ColumnElement[bool]:
    kind = _flag_kind()
    if level.kinds:
        return kind.in_(level.kinds)
    return or_(kind.is_(None), kind.not_in(listed_kinds))


def _scoped_ctes(instructor_id: int) -> tuple[CTE, CTE]:
    """Each check upload's newest completed run, and that run's originality
    result. Library submissions are never check inputs (D-028)."""
    latest_done = (
        select(
            CheckRun.manuscript_id.label("manuscript_id"),
            func.max(CheckRun.id).label("run_id"),
        )
        .join(Manuscript, Manuscript.id == CheckRun.manuscript_id)
        .where(
            Manuscript.instructor_id == instructor_id,
            Manuscript.origin == ManuscriptOrigin.check_upload,
            CheckRun.status == CheckRunStatus.done,
        )
        .group_by(CheckRun.manuscript_id)
    ).cte("latest_done")
    originality = (
        select(
            CheckResult.check_run_id.label("run_id"),
            func.max(CheckResult.id).label("result_id"),
        )
        .where(
            CheckResult.kind == CheckKind.originality_reuse,
            CheckResult.check_run_id.in_(select(latest_done.c.run_id)),
        )
        .group_by(CheckResult.check_run_id)
    ).cte("originality")
    return latest_done, originality


def _manuscript_rows(
    instructor_id: int,
    settings: Settings,
    latest_done: CTE,
    originality: CTE,
    scope_program: str | None = None,
) -> CTE:
    """One row per check upload of this instructor, with everything the
    overview counts already worked out, so every figure reads the same rows.
    `scope_program` keeps only manuscripts of that program."""
    levels = _levels()
    listed_kinds = tuple(kind for level in levels for kind in level.kinds)
    states = _state_filters()
    kind = _flag_kind()

    flag_counts = (
        select(
            Flag.check_result_id.label("result_id"),
            func.count()
            .filter(kind.endswith("_passage", autoescape=True), Flag.overridden.is_(False))
            .label("matched_passages"),
            # Position in the strongest-first list, so the smallest wins.
            func.min(
                case(
                    *(
                        (_level_filter(level, listed_kinds), index)
                        for index, level in enumerate(levels)
                    )
                )
            )
            .filter(Flag.overridden.is_(False))
            .label("top_level"),
            func.count().label("findings"),
            # A set-aside finding never lifts the band.
            func.max(
                case(
                    *(
                        (kind.in_(level.floor_kinds), _SCALE.index(level.floor_band))
                        for level in levels
                        if level.floor_band is not None
                    ),
                    else_=0,
                )
            )
            .filter(Flag.overridden.is_(False))
            .label("floor_rank"),
            *(
                func.count()
                .filter(_level_filter(level, listed_kinds), states[state])
                .label(f"{level.key}_{state}")
                for level in levels
                for state in _STATES
            ),
        )
        .where(Flag.check_result_id.in_(select(originality.c.result_id)))
        .group_by(Flag.check_result_id)
    ).cte("flag_counts")

    detail = CheckResult.detail
    comparison_ran = detail["comparison_ran"].astext
    coverage = detail["coverage_reason"].astext
    archive_size_text = detail["archive_size_n"].astext
    # What the check saved about its own scope decides the bucket; a result
    # with no findings is never read as "compared and clean" on its own.
    nothing_reason = case(
        (
            comparison_ran == "false",
            func.coalesce(coverage, detail["not_compared_reason"].astext, literal("no_text")),
        ),
        (coverage == "no_comparison_archive", literal("no_comparison_archive")),
        # Nothing saved about scope. With findings the comparison clearly
        # ran, so only a result without any is filed as not recorded.
        (
            and_(
                comparison_ran.is_(None),
                archive_size_text.is_(None),
                func.coalesce(flag_counts.c.findings, 0) == 0,
            ),
            literal("not_recorded"),
        ),
        # Results saved before the check recorded a coverage reason.
        (
            and_(
                archive_size_text == "0",
                coverage.is_(None),
                func.coalesce(detail["n_flags"].astext, "0") == "0",
            ),
            literal("no_comparison_archive"),
        ),
    )
    archive_size = case(
        (
            and_(nothing_reason.is_(None), func.jsonb_typeof(detail["archive_size_n"]) == "number"),
            cast(archive_size_text, Numeric),
        )
    )

    matched_passages = func.coalesce(flag_counts.c.matched_passages, 0)
    medium = settings.originality_overview_medium_min_passages
    high = settings.originality_overview_high_min_passages
    passage_rank = case(
        (matched_passages >= high, _SCALE.index(OriginalityBand.high)),
        (matched_passages >= medium, _SCALE.index(OriginalityBand.medium)),
        (matched_passages >= 1, _SCALE.index(OriginalityBand.low)),
        else_=_SCALE.index(OriginalityBand.none),
    )
    # The higher of the passage count and the strongest finding's floor.
    rank = func.greatest(passage_rank, func.coalesce(flag_counts.c.floor_rank, 0))
    band = case(
        # Nothing to compare against and nothing found is its own answer, not
        # the bottom of the scale. A lead found anyway (the same file already
        # in the instructor's Library, say) still places the manuscript.
        (and_(nothing_reason.is_not(None), rank == 0), OriginalityBand.not_compared.value),
        *((rank == index, each.value) for index, each in enumerate(_SCALE)),
    )
    scope = case(
        (Manuscript.dismissed_at.is_not(None), "dismissed_from_desk"),
        (Manuscript.purged_at.is_not(None), "purged"),
        (latest_done.c.run_id.is_(None), "no_completed_check"),
        (originality.c.result_id.is_(None), "no_originality_result"),
        else_=_INCLUDED,
    )
    return (
        select(
            Manuscript.id.label("manuscript_id"),
            Manuscript.group_label.label("group_label"),
            Manuscript.original_filename.label("original_filename"),
            Group.title.label("title"),
            Program.name.label("program"),
            latest_done.c.run_id.label("run_id"),
            originality.c.result_id.label("result_id"),
            scope.label("scope"),
            band.label("band"),
            nothing_reason.label("nothing_reason"),
            case((nothing_reason.is_(None), coverage)).label("partly_reason"),
            archive_size.label("archive_size"),
            matched_passages.label("matched_passages"),
            flag_counts.c.top_level.label("top_level"),
            *(
                func.coalesce(flag_counts.c[f"{level.key}_{state}"], 0).label(
                    f"{level.key}_{state}"
                )
                for level in levels
                for state in _STATES
            ),
        )
        .select_from(Manuscript)
        .outerjoin(latest_done, latest_done.c.manuscript_id == Manuscript.id)
        .outerjoin(originality, originality.c.run_id == latest_done.c.run_id)
        .outerjoin(CheckResult, CheckResult.id == originality.c.result_id)
        .outerjoin(flag_counts, flag_counts.c.result_id == originality.c.result_id)
        .outerjoin(Group, Group.id == Manuscript.group_id)
        .outerjoin(Program, Program.id == Group.program_id)
        .where(
            Manuscript.instructor_id == instructor_id,
            Manuscript.origin == ManuscriptOrigin.check_upload,
            program_condition(scope_program),
        )
    ).cte("manuscript_rows")


def _state_total(rows: CTE, state: str) -> ColumnElement[int]:
    total: ColumnElement[int] = literal(0)
    for level in _levels():
        total = total + rows.c[f"{level.key}_{state}"]
    return total


def _matched_record_id() -> ColumnElement[int | None]:
    text_id = Flag.detail["matched_manuscript_id"].astext
    # Guarded, so one malformed stored id cannot fail the whole overview.
    return case((text_id.op("~")("^[0-9]{1,18}$"), cast(text_id, BigInteger)))


def _names_a_matched_record() -> ColumnElement[bool]:
    kind = _flag_kind()
    own_work_kinds = tuple(
        k for level in _levels() if not level.names_matched_record for k in level.kinds
    )
    return and_(
        Flag.overridden.is_(False),
        _matched_record_id().is_not(None),
        or_(kind.is_(None), kind.not_in(own_work_kinds)),
    )


async def get_originality_overview(
    session: AsyncSession,
    instructor_id: int,
    *,
    page: int = 1,
    page_size: int | None = None,
    program: str | None = None,
    band: OriginalityBand | None = None,
    sort: OriginalitySort = OriginalitySort.most_matched,
    settings: Settings | None = None,
    scope_program: str | None = None,
) -> OriginalityOverview:
    """Everything the dashboard's originality and reuse view shows.

    `program` and `band` narrow the manuscript list only; the summary, the
    distribution and the per-program counts always describe the whole
    account, so a chart never changes under the list it links to.

    `scope_program` is the Overview's page-level filter: it narrows every
    figure here, the counts and the list alike, to that program's
    manuscripts, so this block describes the same manuscripts as the rest of
    the page.

    A fixed number of statements whatever the account holds. Every count in
    `summary`, `not_included`, `distribution` and `by_program` comes from one
    of them, so those always add up; the list and the matched records are read
    separately and can be one finding ahead of the counts if the instructor is
    resolving findings in another tab at that moment.
    """
    settings = settings or get_settings()
    page_size = page_size or settings.originality_overview_default_page_size
    levels = _levels()
    copy = _copy()
    latest_done, originality = _scoped_ctes(instructor_id)
    rows = _manuscript_rows(instructor_id, settings, latest_done, originality, scope_program)

    open_total = _state_total(rows, "open")
    grouping = (rows.c.scope, rows.c.band, rows.c.program, rows.c.nothing_reason)
    groups = (
        await session.execute(
            select(
                *grouping,
                rows.c.partly_reason,
                func.count().label("manuscripts"),
                func.count().filter(open_total > 0).label("with_open"),
                func.min(rows.c.archive_size).label("archive_min"),
                func.max(rows.c.archive_size).label("archive_max"),
                *(
                    func.sum(rows.c[f"{level.key}_{state}"]).label(f"{level.key}_{state}")
                    for level in levels
                    for state in _STATES
                ),
            ).group_by(*grouping, rows.c.partly_reason)
        )
    ).mappings()

    not_included: dict[str, int] = {}
    nothing: dict[str, int] = {}
    partly: dict[str, int] = {}
    by_band = dict.fromkeys(OriginalityBand, 0)
    by_program: dict[str | None, list[int]] = {}
    level_counts = {level.key: dict.fromkeys(_STATES, 0) for level in levels}
    checked = with_open = 0
    archive_sizes: list[int] = []
    for group in groups:
        count = group["manuscripts"]
        if group["scope"] != _INCLUDED:
            not_included[group["scope"]] = not_included.get(group["scope"], 0) + count
            continue
        checked += count
        with_open += group["with_open"]
        by_band[OriginalityBand(group["band"])] += count
        program_counts = by_program.setdefault(group["program"], [0, 0])
        program_counts[0] += count
        program_counts[1] += group["with_open"]
        if group["nothing_reason"] is not None:
            reason = group["nothing_reason"]
            nothing[reason] = nothing.get(reason, 0) + count
        elif group["partly_reason"] is not None:
            reason = group["partly_reason"]
            partly[reason] = partly.get(reason, 0) + count
        for bound in (group["archive_min"], group["archive_max"]):
            if bound is not None:
                archive_sizes.append(int(bound))
        for level in levels:
            for state in _STATES:
                level_counts[level.key][state] += int(group[f"{level.key}_{state}"] or 0)

    records_now = await session.scalar(
        select(func.count())
        .select_from(LibraryEntry)
        .where(LibraryEntry.status == LibraryEntryStatus.active)
    )

    included = (
        select(latest_done.c.manuscript_id, originality.c.result_id)
        .join(originality, originality.c.run_id == latest_done.c.run_id)
        .join(Manuscript, Manuscript.id == latest_done.c.manuscript_id)
        .where(
            Manuscript.dismissed_at.is_(None),
            Manuscript.purged_at.is_(None),
            program_condition(scope_program),
        )
    ).subquery("included")
    record_id = _matched_record_id().label("record_id")
    manuscripts_matching = func.count(func.distinct(included.c.manuscript_id))
    top_records = (
        await session.execute(
            select(record_id, manuscripts_matching.label("manuscripts"), func.count().label("n"))
            .select_from(Flag)
            .join(included, included.c.result_id == Flag.check_result_id)
            .where(_names_a_matched_record())
            .group_by(record_id)
            .order_by(manuscripts_matching.desc(), func.count().desc(), record_id)
            .limit(settings.originality_overview_top_records_limit)
        )
    ).all()

    filters = [rows.c.scope == _INCLUDED]
    if program == UNSET_PROGRAM_FILTER:
        filters.append(rows.c.program.is_(None))
    elif program is not None:
        filters.append(rows.c.program == program)
    if band is not None:
        filters.append(rows.c.band == band.value)
    newest_first = rows.c.manuscript_id.desc()
    order_by = {
        OriginalitySort.most_matched: (rows.c.matched_passages.desc(), open_total.desc()),
        OriginalitySort.fewest_matched: (rows.c.matched_passages.asc(), open_total.asc()),
        OriginalitySort.most_open: (open_total.desc(), rows.c.matched_passages.desc()),
        OriginalitySort.group_asc: (func.lower(rows.c.group_label).asc(),),
        OriginalitySort.newest: (),
    }[sort]
    page_rows = (
        (
            await session.execute(
                select(
                    rows,
                    func.count().over().label("total"),
                    open_total.label("open"),
                    _state_total(rows, "confirmed").label("confirmed"),
                    _state_total(rows, "set_aside").label("set_aside"),
                )
                .where(*filters)
                .order_by(*order_by, newest_first)
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
        )
        .mappings()
        .all()
    )
    if page_rows:
        total = page_rows[0]["total"]
    elif page == 1:
        total = 0
    else:
        # A page past the end has no row to carry the count.
        total = await session.scalar(select(func.count()).select_from(rows).where(*filters))

    row_records: dict[int, list[tuple[int, int]]] = {}
    result_ids = [row["result_id"] for row in page_rows]
    if result_ids:
        per_result = (
            select(
                Flag.check_result_id.label("result_id"),
                record_id,
                func.count().label("n"),
                func.row_number()
                .over(
                    partition_by=Flag.check_result_id,
                    order_by=(func.count().desc(), record_id),
                )
                .label("position"),
            )
            .where(Flag.check_result_id.in_(result_ids), _names_a_matched_record())
            .group_by(Flag.check_result_id, record_id)
        ).subquery("per_result")
        for result_id, matched_id, n in await session.execute(
            select(per_result.c.result_id, per_result.c.record_id, per_result.c.n)
            .where(per_result.c.position <= settings.originality_overview_row_records_limit)
            .order_by(per_result.c.result_id, per_result.c.position)
        ):
            row_records.setdefault(result_id, []).append((matched_id, n))

    refs: dict[int, LibraryRecordRefOut] = await library_record_refs(
        session,
        instructor_id,
        {matched_id for matched_id, _, _ in top_records}
        | {matched_id for records in row_records.values() for matched_id, _ in records},
    )

    floors = _passage_ranges(settings)
    band_labels = copy["bands"]
    state_totals = {
        state: sum(level_counts[level.key][state] for level in levels) for state in _STATES
    }
    nothing_counts = _reason_counts(nothing, copy["nothing_to_compare_reasons"])
    return OriginalityOverview(
        summary=OriginalitySummary(
            manuscripts_checked=checked,
            compared=checked - nothing_counts.total,
            partly_compared=_reason_counts(partly, copy["partly_compared_reasons"]),
            nothing_to_compare=nothing_counts,
            manuscripts_with_open_findings=with_open,
            findings=ReuseFindingCounts(total=sum(state_totals.values()), **state_totals),
            findings_by_level=[
                ReuseLevelCounts(
                    level=level.key,
                    label=level.label,
                    total=sum(level_counts[level.key].values()),
                    **level_counts[level.key],
                )
                for level in levels
                # The catch-all level is shown only when something fell in it.
                if level.kinds or any(level_counts[level.key].values())
            ],
            library=OriginalityLibraryScope(
                records_now=records_now or 0,
                compared_against_min=min(archive_sizes, default=None),
                compared_against_max=max(archive_sizes, default=None),
            ),
        ),
        not_included=_reason_counts(not_included, copy["not_included_reasons"]),
        distribution=[
            OriginalityBandCount(
                band=each,
                label=band_labels[each.value],
                min_passages=floors[each][0],
                max_passages=floors[each][1],
                manuscripts=by_band[each],
            )
            for each in OriginalityBand
        ],
        by_program=[
            OriginalityProgramCount(
                program=name,
                manuscripts_checked=counts[0],
                manuscripts_with_open_findings=counts[1],
            )
            # Named programs in order, "not set" last.
            for name, counts in sorted(
                by_program.items(), key=lambda item: (item[0] is None, item[0] or "")
            )
        ],
        top_matched_records=[
            TopMatchedRecord(record=refs[matched_id], manuscripts=manuscripts, findings=n)
            for matched_id, manuscripts, n in top_records
        ],
        manuscripts=PaginatedOriginalityManuscripts(
            items=[
                OriginalityManuscriptRow(
                    manuscript_id=row["manuscript_id"],
                    check_run_id=row["run_id"],
                    group_label=row["group_label"],
                    title=row["title"],
                    original_filename=row["original_filename"],
                    program=row["program"],
                    band=OriginalityBand(row["band"]),
                    band_label=band_labels[row["band"]],
                    matched_passage_count=row["matched_passages"],
                    open_reuse_findings=row["open"],
                    confirmed_reuse_findings=row["confirmed"],
                    set_aside_reuse_findings=row["set_aside"],
                    highest_level=(
                        None
                        if row["top_level"] is None
                        else ReuseLevelRef(
                            level=levels[row["top_level"]].key,
                            label=levels[row["top_level"]].label,
                        )
                    ),
                    top_matched_records=[
                        MatchedRecordCount(record=refs[matched_id], findings=n)
                        for matched_id, n in row_records.get(row["result_id"], [])
                    ],
                )
                for row in page_rows
            ],
            total=total or 0,
            page=page,
            page_size=page_size,
        ),
    )
