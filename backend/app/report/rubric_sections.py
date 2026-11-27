"""One report section per applied rubric (V-099, D-038, D-040).

Each rubric's points, rating and pass mark are worked out here, apart from
the readiness band: the band is VERIDICAL's judgment across the whole check,
while these are the rubric's own printed scale over the levels recorded for
its criteria. Keeping them in separate code keeps them from being merged.
"""

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.checks.levels import is_levelled, max_points
from app.config import Settings
from app.models.enums import RubricParseStatus
from app.models.rubric import Rubric
from app.pipeline.applied_rubrics import is_presentation, paper_criteria
from app.report.rating import LevelledRating, compute_levelled_rating
from app.report.schemas import CriterionResultOut, RubricSectionOut


@lru_cache
def rubric_section_copy() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "rubric_section_copy.json").read_text("utf-8")
    )


def pass_mark_for(rubric: Rubric, settings: Settings) -> float:
    """The rating a paper must reach on this rubric: its own pass mark, or
    the configured default when it sets none."""
    if rubric.pass_mark is not None:
        return float(rubric.pass_mark)
    return settings.scoring_rubric_pass_mark_default


def meets_pass_mark(rating: LevelledRating | None, pass_mark: float) -> bool | None:
    """None while any levelled criterion is still undecided, or when the
    rubric has no points at all: a partial sum is not a result. Compared on
    the exact ratio, so a rating that only rounds up to the pass mark is not
    reported as reaching it."""
    if rating is None or rating.max_points <= 0 or rating.n_decided < rating.n_levelled:
        return None
    return rating.achieved_points / rating.max_points * 100.0 >= pass_mark


def build_rubric_sections(
    rubrics: list[Rubric],
    results_by_criterion_id: dict[int, Any],
    rows: list[CriterionResultOut],
    settings: Settings,
) -> list[RubricSectionOut]:
    """`rubrics` in applied order with criteria loaded; `rows` are the
    report's criterion rows in display order; `results_by_criterion_id` maps
    a criterion to its stored result for this check."""
    sections = []
    for position, rubric in enumerate(rubrics):
        paper = paper_criteria(rubric)
        paper_ids = {criterion.id for criterion in paper}
        presentation = [c for c in rubric.criteria if is_presentation(c)]
        rating = compute_levelled_rating(paper, results_by_criterion_id)
        pass_mark = pass_mark_for(rubric, settings)
        sections.append(
            RubricSectionOut(
                rubric_id=rubric.id,
                title=rubric.title,
                kind=rubric.kind.value,
                position=position,
                achieved_points=rating.achieved_points if rating else None,
                max_points=rating.max_points if rating else None,
                rating_percent=rating.rating_percent if rating else None,
                pass_mark=pass_mark,
                meets_pass_mark=meets_pass_mark(rating, pass_mark),
                n_decided=rating.n_decided if rating else 0,
                n_levelled=rating.n_levelled if rating else 0,
                pending_presentation_points=sum(
                    max_points(c) or 0.0 for c in presentation if is_levelled(c)
                ),
                n_presentation_criteria=len(presentation),
                is_current=rubric.is_active,
                needs_review=rubric.parse_status == RubricParseStatus.needs_review,
                criteria=[row for row in rows if row.criterion_id in paper_ids],
            )
        )
    return sections


def section_notes(section: Any) -> list[str]:
    """The printed lines that follow a rubric's points line: whether the pass
    mark is reached, and what the presentation still owes. Plain text; the
    caller escapes it. Works on the instructor's and the public section."""
    copy = rubric_section_copy()
    notes = []
    if section.max_points is not None:
        values = {
            "pass_mark": f"{section.pass_mark:g}",
            "n_undecided": section.n_levelled - section.n_decided,
            "n_levelled": section.n_levelled,
        }
        key = (
            "pass_mark_undetermined"
            if section.meets_pass_mark is None
            else "pass_mark_met"
            if section.meets_pass_mark
            else "pass_mark_not_met"
        )
        notes.append(copy[key].format(**values))
    if section.pending_presentation_points > 0:
        notes.append(
            copy["presentation_pending"].format(points=f"{section.pending_presentation_points:g}")
        )
    elif section.n_presentation_criteria > 0:
        notes.append(
            copy["presentation_pending_no_points"].format(count=section.n_presentation_criteria)
        )
    return notes
