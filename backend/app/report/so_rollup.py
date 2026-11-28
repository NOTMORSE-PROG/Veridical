"""Points per Student Outcome across every rubric a check applied (V-101,
D-038, D-040).

Each outcome row sums the levels recorded for the applied criteria tagged
with it, using the same arithmetic as a rubric section
(`compute_levelled_rating`) and the same rule for whose grades they are
(`rating_basis`). Nothing here works out points on its own, so a roll-up
row can never disagree with the sections it is built from.

There is no pass mark per outcome and no verdict word: a row is the
rubrics' own points regrouped, labelled with who stands behind them.
"""

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.checks.levels import is_levelled, max_points
from app.models.rubric import Rubric
from app.pipeline.applied_rubrics import is_presentation
from app.report.rating import compute_levelled_rating
from app.report.rubric_sections import rating_basis, rubric_section_copy
from app.report.schemas import SoContributingRubricOut, SoRollupRowOut


@dataclass(frozen=True)
class OutcomeTag:
    """One outcome a criterion is tagged with, as the report names it."""

    so_set_id: int
    so_set_title: str
    outcome_id: int
    code: str
    title: str
    # Sort key: set, then the outcome's place in its set.
    order: tuple[int, int, int]


@lru_cache
def so_rollup_copy() -> dict[str, str]:
    return json.loads((Path(__file__).parent / "data" / "so_rollup_copy.json").read_text("utf-8"))


@dataclass(frozen=True)
class SoRollup:
    rows: list[SoRollupRowOut]
    untagged_criteria: int
    note: str | None


def build_so_rollup(
    rubrics: list[Rubric],
    results_by_criterion_id: dict[int, Any],
    tags_by_criterion_id: dict[int, list[OutcomeTag]],
    *,
    decision_recorded: bool,
) -> SoRollup:
    """`rubrics` in applied order with criteria loaded, as given to
    `build_rubric_sections`. A criterion tagged with two outcomes counts in
    both rows, and each row says how many of its criteria are shared."""
    section_copy = rubric_section_copy()
    criteria_by_outcome: dict[int, list[Any]] = {}
    positions_by_outcome: dict[int, set[int]] = {}
    outcomes: dict[int, OutcomeTag] = {}
    untagged = 0
    shared_ids: set[int] = set()
    for position, rubric in enumerate(rubrics):
        for criterion in rubric.criteria:
            tags = tags_by_criterion_id.get(criterion.id, [])
            if not tags:
                untagged += 1
                continue
            if len({tag.outcome_id for tag in tags}) > 1:
                shared_ids.add(criterion.id)
            for tag in tags:
                outcomes.setdefault(tag.outcome_id, tag)
                criteria_by_outcome.setdefault(tag.outcome_id, []).append(criterion)
                positions_by_outcome.setdefault(tag.outcome_id, set()).add(position)

    rows = []
    for outcome_id, tag in sorted(outcomes.items(), key=lambda item: item[1].order):
        tagged = criteria_by_outcome[outcome_id]
        paper = [c for c in tagged if not is_presentation(c)]
        presentation = [c for c in tagged if is_presentation(c)]
        rating = compute_levelled_rating(paper, results_by_criterion_id)
        basis = (
            rating_basis(paper, results_by_criterion_id, decision_recorded=decision_recorded)
            if rating is not None
            else None
        )
        rows.append(
            SoRollupRowOut(
                so_set_id=tag.so_set_id,
                so_set_title=tag.so_set_title,
                outcome_id=outcome_id,
                code=tag.code,
                title=tag.title,
                achieved_points=rating.achieved_points if rating else None,
                max_points=rating.max_points if rating else None,
                rating_percent=rating.rating_percent if rating else None,
                rating_basis=basis,
                rating_basis_label=section_copy[f"basis_{basis}"] if basis else None,
                n_criteria=len(tagged),
                n_shared_criteria=sum(1 for c in tagged if c.id in shared_ids),
                n_decided=rating.n_decided if rating else 0,
                n_levelled=rating.n_levelled if rating else 0,
                contributing_rubrics=[
                    SoContributingRubricOut(position=p, title=rubrics[p].title)
                    for p in sorted(positions_by_outcome[outcome_id])
                ],
                pending_presentation_points=sum(
                    max_points(c) or 0.0 for c in presentation if is_levelled(c)
                ),
            )
        )
    note = so_rollup_copy()["shared_criteria_note"] if shared_ids and rows else None
    return SoRollup(rows=rows, untagged_criteria=untagged, note=note)


def rollup_notes(report: Any) -> list[str]:
    """Plain lines printed under the roll-up table: the untagged count and
    the note on criteria counting twice. Works on the instructor's and the
    public report; the caller escapes the text."""
    copy = so_rollup_copy()
    notes = []
    if report.so_untagged_criteria:
        key = "untagged_one" if report.so_untagged_criteria == 1 else "untagged_many"
        notes.append(copy[key].format(count=report.so_untagged_criteria))
    if report.so_rollup_note:
        notes.append(report.so_rollup_note)
    return notes
