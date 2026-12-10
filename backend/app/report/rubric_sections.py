"""One report section per applied rubric (V-099, D-038, D-040).

Each rubric's points, rating and pass mark are worked out here, apart from
the readiness band: the band is VERIDICAL's judgment across the whole check,
while these are the rubric's own printed scale over the levels recorded for
its criteria. Keeping them in separate code keeps them from being merged.

Whether a paper reaches a rubric's pass mark is a statement about a grade, so
it is made only on grades people stand behind: the official points are the
mean of the panel's submitted score sheets (D-043, `app/panel/basis.py`).
Until a sheet is in, the system's own points are a suggestion, labelled as
one, and no result is stated (ground rule 1).
"""

import json
from decimal import Decimal
from fractions import Fraction
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from app.checks.levels import is_levelled, max_points
from app.config import Settings
from app.models.enums import RubricParseStatus
from app.models.rubric import Rubric
from app.panel.basis import PanelBasis, rubric_panel_points
from app.pipeline.applied_rubrics import effective_pass_mark, is_presentation, paper_criteria
from app.report.rating import compute_levelled_rating
from app.report.schemas import CriterionResultOut, RubricSectionOut

RatingBasis = Literal["recorded", "automatic", "panel", "waiting"]


@lru_cache
def rubric_section_copy() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "rubric_section_copy.json").read_text("utf-8")
    )


def _level_points(result: Any) -> Any:
    detail = (getattr(result, "detail", None) or {}) if result is not None else {}
    level = detail.get("level")
    return level["points"] if level is not None else None


def reaches_pass_mark(
    criteria: list[Any], results_by_criterion_id: dict[int, Any], pass_mark: Decimal
) -> bool | None:
    """Whether the points recorded for `criteria` reach `pass_mark` percent of
    the points possible. None while any levelled criterion has no level, or
    when there are no points to reach: a partial sum is not a result.

    Worked in exact fractions. In floating point 29 of 50 is 57.99999999999999
    percent, which would miss a pass mark of 58 the paper actually reaches."""
    levelled = [c for c in criteria if is_levelled(c)]
    achieved = Fraction(0)
    possible = Fraction(0)
    for criterion in levelled:
        possible += Fraction(str(max_points(criterion) or 0))
        points = _level_points(results_by_criterion_id.get(criterion.id))
        if points is None:
            return None
        achieved += Fraction(str(points))
    if possible <= 0:
        return None
    return achieved * 100 >= Fraction(str(pass_mark)) * possible


def rating_basis(
    criteria: list[Any], results_by_criterion_id: dict[int, Any], *, decision_recorded: bool
) -> RatingBasis:
    """ "recorded" when a person stands behind every counted level: the
    instructor recorded the report's final decision, or set each of those
    levels. Otherwise the points come at least partly from automatic grades."""
    if decision_recorded:
        return "recorded"
    counted = [
        result
        for criterion in criteria
        if is_levelled(criterion)
        and _level_points(result := results_by_criterion_id.get(criterion.id)) is not None
    ]
    confirmed = all((getattr(result, "detail", None) or {}).get("resolution") for result in counted)
    return "recorded" if counted and confirmed else "automatic"


def count_confirmed_levels(
    criteria: list[Any], results_by_criterion_id: dict[int, Any], *, decision_recorded: bool
) -> int:
    """Levelled criteria whose level a person stands behind: the instructor
    set it, or recorded the report's final decision. The other levels that
    count toward the points are the system's proposals."""
    confirmed = 0
    for criterion in criteria:
        if not is_levelled(criterion):
            continue
        result = results_by_criterion_id.get(criterion.id)
        if _level_points(result) is None:
            continue
        if decision_recorded or (getattr(result, "detail", None) or {}).get("resolution"):
            confirmed += 1
    return confirmed


GradeState = Literal["confirmed", "proposed"]
_GRADED_OUTCOMES = {"passed", "failed"}


def grade_state(result: Any, *, decision_recorded: bool) -> GradeState | None:
    """Whether a criterion's grade is confirmed by a person, only proposed by
    the system, or neither. Proposed covers an automatic grade nobody has
    confirmed, a level kept on a criterion sent for review, and the level
    the grading passes agreed on when the system left it for a person (the
    one the instructor's "Accept the suggested level" offers)."""
    detail = (getattr(result, "detail", None) or {}) if result is not None else {}
    outcome = getattr(getattr(result, "outcome", None), "value", None)
    if detail.get("resolution") or (decision_recorded and outcome in _GRADED_OUTCOMES):
        return "confirmed"
    if outcome in _GRADED_OUTCOMES or isinstance(detail.get("level"), dict):
        return "proposed"
    verdict = detail.get("verdict")
    if (
        outcome == "escalated"
        and isinstance(verdict, str)
        and verdict.strip()
        and not detail.get("verdict_unrecognized")
        and not detail.get("support_withheld")
    ):
        return "proposed"
    return None


def readiness_reason_without_points(n_proposed: int, n_total: int) -> str:
    """The readiness line when no grade counts toward the band yet. Says
    whether the system proposed grades the instructor can confirm, so it
    never reads as "nothing was graded" beside suggested points."""
    copy = rubric_section_copy()
    if n_proposed <= 0:
        return copy["readiness_nothing_proposed"]
    key = "readiness_proposed_one" if n_proposed == 1 else "readiness_proposed_many"
    return copy[key].format(n_proposed=n_proposed, n_total=n_total)


def build_rubric_sections(
    rubrics: list[Rubric],
    results_by_criterion_id: dict[int, Any],
    rows: list[CriterionResultOut],
    settings: Settings,
    *,
    pass_marks: dict[int, Decimal] | None = None,
    reported_only: set[int] | None = None,
    decision_recorded: bool = False,
    panel: PanelBasis | None = None,
) -> list[RubricSectionOut]:
    """`rubrics` in applied order with criteria loaded; `rows` are the
    report's criterion rows in display order; `results_by_criterion_id` maps
    a criterion to its stored result for this check. `pass_marks` are the
    ones written down when the check started; a rubric missing from it (a
    check saved before they were recorded) uses its pass mark as it is now.
    `reported_only` are the rubrics that do not count toward the readiness
    band in this check; they get the same full section as any other. `panel`
    carries the submitted sheets' totals: the section's panel fields, its
    basis and its pass-mark result come from them. `achieved_points` and the
    rating stay the system's own suggestion."""
    copy = rubric_section_copy()
    sections = []
    for position, rubric in enumerate(rubrics):
        paper = paper_criteria(rubric)
        paper_ids = {criterion.id for criterion in paper}
        presentation = [c for c in rubric.criteria if is_presentation(c)]
        rating = compute_levelled_rating(paper, results_by_criterion_id)
        pass_mark = (pass_marks or {}).get(rubric.id)
        if pass_mark is None:
            pass_mark = effective_pass_mark(rubric, settings)
        basis: RatingBasis | None = None
        label: str | None = None
        final = provisional = None
        if rating is not None:
            basis = rating_basis(
                paper, results_by_criterion_id, decision_recorded=decision_recorded
            )
            reached = reaches_pass_mark(paper, results_by_criterion_id, pass_mark)
            if basis == "recorded":
                final = reached
            else:
                provisional = reached
            label = copy[f"basis_{basis}"]
            if panel is not None and panel.legacy_recorded and basis == "recorded":
                label = copy["basis_recorded_before_panels"]
        panel_fields: dict[str, Any] = {}
        # A decision an instructor recorded before panels, with no sheet
        # submitted since, keeps reading as that recorded result.
        if panel is not None and not panel.legacy_recorded:
            points = rubric_panel_points(rubric, panel, pass_mark)
            # The system's reading of the points never states a result: only
            # the panel's mean does, and only once a sheet is in.
            final = {"met": True, "below": False}.get(points.state)
            provisional = reached if rating is not None and points.sheets == 0 else None
            if points.has_scale:
                basis = "panel" if points.sheets else "waiting"
                label = copy[f"basis_{basis}"].format(
                    sheets=points.sheets, assigned=points.assigned
                )
            panel_fields = {
                "panel_points": points.mean_rounded(settings.panel_mean_decimals),
                "panel_max_points": float(points.max_points) if points.has_scale else None,
                "panel_sheets": points.sheets,
                "panel_assigned": points.assigned,
                "panel_state": points.state,
            }
        sections.append(
            RubricSectionOut(
                rubric_id=rubric.id,
                title=rubric.title,
                kind=rubric.kind.value,
                position=position,
                counts_toward_readiness=rubric.id not in (reported_only or set()),
                achieved_points=rating.achieved_points if rating else None,
                max_points=rating.max_points if rating else None,
                rating_percent=rating.rating_percent if rating else None,
                rating_basis=basis,
                rating_basis_label=label,
                pass_mark=float(pass_mark),
                meets_pass_mark=final,
                provisional_meets_pass_mark=provisional,
                n_decided=rating.n_decided if rating else 0,
                n_confirmed=count_confirmed_levels(
                    paper, results_by_criterion_id, decision_recorded=decision_recorded
                ),
                n_levelled=rating.n_levelled if rating else 0,
                pending_presentation_points=sum(
                    max_points(c) or 0.0 for c in presentation if is_levelled(c)
                ),
                n_presentation_criteria=len(presentation),
                is_current=rubric.is_active,
                needs_review=rubric.parse_status == RubricParseStatus.needs_review,
                criteria=[row for row in rows if row.criterion_id in paper_ids],
                **panel_fields,
            )
        )
    return sections


def readiness_basis_statement(sections: list[Any]) -> str | None:
    """One plain sentence saying which rubrics the readiness band is based
    on, and which are reported only. None for a one-rubric check, where
    there is nothing to tell apart."""
    if len(sections) < 2:
        return None
    copy = rubric_section_copy()
    counting = [s.title for s in sections if s.counts_toward_readiness]
    reported = [s.title for s in sections if not s.counts_toward_readiness]
    statement = copy["readiness_basis_counting"].format(titles="; ".join(counting))
    if reported:
        statement += " " + copy["readiness_basis_reported_only"].format(titles="; ".join(reported))
    return statement


def section_notes(section: Any) -> list[str]:
    """The printed lines that follow a rubric's points line: where the points
    come from, whether the pass mark is reached, and what the presentation
    still owes. A result is printed only for recorded points; suggested
    points never print met or not met. Plain text; the caller escapes it.
    Works on the instructor's and the public section."""
    copy = rubric_section_copy()
    notes = []
    if getattr(section, "panel_max_points", None) is not None:
        # D-043: the panel's mean is the official reading. The system's own
        # suggestion is shown separately and never states a result.
        needed = round(section.panel_max_points * section.pass_mark / 100, 2)
        values = {
            "pass_mark": f"{section.pass_mark:g}",
            "points": copy["pass_mark_points"].format(
                needed=f"{needed:g}", possible=f"{section.panel_max_points:g}"
            ),
        }
        notes.append(f"{section.rating_basis_label}.")
        if section.panel_points is not None:
            notes.append(
                copy["panel_points_line"].format(
                    mean=f"{section.panel_points:g}", possible=f"{section.panel_max_points:g}"
                )
            )
        notes.append(copy[f"pass_mark_panel_{section.panel_state}"].format(**values))
    elif section.max_points is not None:
        undecided = section.n_levelled - section.n_decided
        # One unit everywhere the pass mark is shown: out of 100, and the
        # rubric's own points it stands for (V-108).
        needed = round(section.max_points * section.pass_mark / 100, 2)
        values = {
            "pass_mark": f"{section.pass_mark:g}",
            "points": copy["pass_mark_points"].format(
                needed=f"{needed:g}", possible=f"{section.max_points:g}"
            ),
            "n_undecided": undecided,
            "n_levelled": section.n_levelled,
        }
        if section.rating_basis_label:
            notes.append(f"{section.rating_basis_label}.")
        if undecided > 0:
            key = "pass_mark_undetermined_one" if undecided == 1 else "pass_mark_undetermined_many"
        elif section.rating_basis != "recorded" or section.meets_pass_mark is None:
            key = "pass_mark_awaiting_confirmation"
        else:
            key = "pass_mark_met" if section.meets_pass_mark else "pass_mark_not_met"
        notes.append(copy[key].format(**values))
    if section.pending_presentation_points > 0:
        notes.append(
            copy["presentation_pending"].format(points=f"{section.pending_presentation_points:g}")
        )
    elif section.n_presentation_criteria > 0:
        key = (
            "presentation_pending_no_points_one"
            if section.n_presentation_criteria == 1
            else "presentation_pending_no_points_many"
        )
        notes.append(copy[key].format(count=section.n_presentation_criteria))
    return notes
