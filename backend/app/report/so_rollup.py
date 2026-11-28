"""Points per Student Outcome across every rubric a check applied (V-101,
D-038, D-040).

Each outcome row sums the levels recorded for the applied criteria tagged
with it, using the same arithmetic as a rubric section
(`compute_levelled_rating`) and the same rule for whose grades they are
(`rating_basis`). Nothing here works out points on its own, so a roll-up
row can never disagree with the sections it is built from.

The tags come from the check's own copy (`check_run_outcome_tag`), never
from the outcome sets as they are today, so a finished report keeps the
labels it was graded with. There is no pass mark per outcome and no verdict
word: a row is the rubrics' own points regrouped, labelled with who stands
behind them.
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
from app.report.rubric_sections import count_confirmed_levels, rating_basis, rubric_section_copy
from app.report.schemas import SoContributingRubricOut, SoRollupRowOut


@dataclass(frozen=True)
class OutcomeTag:
    """One outcome a criterion is tagged with, as the check's copy names it.
    An outcome is identified by its set and code; `outcome_id` is None when
    that outcome has since been removed from its set."""

    so_set_id: int
    so_set_title: str
    outcome_id: int | None
    code: str
    title: str
    # Sort key: set order in this check, then the outcome's place in its set.
    order: tuple[int, int, str]

    @property
    def key(self) -> tuple[int, str]:
        return (self.so_set_id, self.code)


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
    reported_only: set[int] | None = None,
) -> SoRollup:
    """`rubrics` in applied order with criteria loaded, as given to
    `build_rubric_sections`; `reported_only` the rubric ids that do not count
    toward the readiness band in this check. A criterion tagged with two
    outcomes counts in both rows, and each row says how many of its
    criteria are shared."""
    copy = so_rollup_copy()
    section_copy = rubric_section_copy()
    reported_only = reported_only or set()
    criteria_by_outcome: dict[tuple[int, str], list[Any]] = {}
    positions_by_outcome: dict[tuple[int, str], set[int]] = {}
    outcomes: dict[tuple[int, str], OutcomeTag] = {}
    untagged = 0
    shared_ids: set[int] = set()
    for position, rubric in enumerate(rubrics):
        for criterion in rubric.criteria:
            tags = tags_by_criterion_id.get(criterion.id, [])
            if not tags:
                untagged += 1
                continue
            if len({tag.key for tag in tags}) > 1:
                shared_ids.add(criterion.id)
            for tag in tags:
                outcomes.setdefault(tag.key, tag)
                criteria_by_outcome.setdefault(tag.key, []).append(criterion)
                positions_by_outcome.setdefault(tag.key, set()).add(position)

    rows = []
    for key, tag in sorted(outcomes.items(), key=lambda item: item[1].order):
        tagged = criteria_by_outcome[key]
        paper = [c for c in tagged if not is_presentation(c)]
        presentation = [c for c in tagged if is_presentation(c)]
        rating = compute_levelled_rating(paper, results_by_criterion_id)
        basis = (
            rating_basis(paper, results_by_criterion_id, decision_recorded=decision_recorded)
            if rating is not None
            else None
        )
        contributing = [
            SoContributingRubricOut(
                position=p,
                title=rubrics[p].title,
                counts_toward_readiness=rubrics[p].id not in reported_only,
            )
            for p in sorted(positions_by_outcome[key])
        ]
        reported = [r.title for r in contributing if not r.counts_toward_readiness]
        rows.append(
            SoRollupRowOut(
                so_set_id=tag.so_set_id,
                so_set_title=tag.so_set_title,
                outcome_id=tag.outcome_id,
                code=tag.code,
                title=tag.title,
                achieved_points=rating.achieved_points if rating else None,
                max_points=rating.max_points if rating else None,
                rating_percent=rating.rating_percent if rating else None,
                rating_percent_label=copy["rating_percent_label"],
                rating_basis=basis,
                rating_basis_label=section_copy[f"basis_{basis}"] if basis else None,
                n_criteria=len(tagged),
                n_shared_criteria=sum(1 for c in tagged if c.id in shared_ids),
                n_decided=rating.n_decided if rating else 0,
                n_confirmed=count_confirmed_levels(
                    paper, results_by_criterion_id, decision_recorded=decision_recorded
                ),
                n_levelled=rating.n_levelled if rating else 0,
                contributing_rubrics=contributing,
                reported_only_note=(
                    copy["reported_only_note"].format(
                        code=tag.code, set_title=tag.so_set_title, titles="; ".join(reported)
                    )
                    if reported
                    else None
                ),
                pending_presentation_points=sum(
                    max_points(c) or 0.0 for c in presentation if is_levelled(c)
                ),
            )
        )
    note = copy["shared_criteria_note"] if shared_ids and rows else None
    return SoRollup(rows=rows, untagged_criteria=untagged, note=note)


def refreshed_note(refreshed_at: Any, decided_at: Any) -> str | None:
    """One plain line when the check's copy of the tags was replaced after
    its final decision was recorded, with the date; otherwise None."""
    if refreshed_at is None or decided_at is None or refreshed_at <= decided_at:
        return None
    return so_rollup_copy()["refreshed_after_decision"].format(date=f"{refreshed_at:%Y-%m-%d}")


def rollup_notes(report: Any) -> list[str]:
    """Plain lines printed under the roll-up table: a refresh after the
    decision, rows with reported-only points, the untagged count and the
    note on criteria counting twice. Works on the instructor's and the
    public report; the caller escapes the text."""
    copy = so_rollup_copy()
    notes = []
    if report.so_tags_refreshed_note:
        notes.append(report.so_tags_refreshed_note)
    notes.extend(row.reported_only_note for row in report.so_rollup if row.reported_only_note)
    if report.so_untagged_criteria:
        key = "untagged_one" if report.so_untagged_criteria == 1 else "untagged_many"
        notes.append(copy[key].format(count=report.so_untagged_criteria))
    if report.so_rollup_note:
        notes.append(report.so_rollup_note)
    return notes
