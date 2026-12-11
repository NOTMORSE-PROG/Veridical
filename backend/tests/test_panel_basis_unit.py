"""The recorded basis is read back exactly as it was stored (no database)."""

from decimal import Decimal
from fractions import Fraction
from types import SimpleNamespace

from app.panel.basis import basis_from_snapshot, rubric_panel_points


def _snapshot(max_points: str, pass_mark: str) -> dict:
    return {
        "assigned": 3,
        "submitted": 2,
        "submitted_by": ["A", "B"],
        "drafts": 1,
        "rubrics": {
            "7": {
                "points": "9",
                "max_points": max_points,
                "pass_mark": pass_mark,
                "sheets": 2,
                "totals": ["8", "10"],
            }
        },
    }


def test_the_stored_pass_mark_wins_over_the_one_passed_in():
    basis = basis_from_snapshot(_snapshot("12", "70"))
    points = rubric_panel_points(SimpleNamespace(id=7), basis, Decimal("95"))
    assert points.pass_mark == Decimal("70")
    assert points.mean == Fraction(9) and points.max_points == Decimal("12")
    assert points.state == "met"  # 9 of 12 is 75, at or above 70 (95 would say below)
    assert (basis.assigned, basis.submitted, basis.drafts) == (3, 2, 1)


def test_stored_zero_points_on_offer_is_not_replaced_by_the_live_rubric():
    basis = basis_from_snapshot(_snapshot("0", "80"))
    # A rubric object with no criteria would give 0 anyway; one that would give
    # something else must not be consulted.
    rubric = SimpleNamespace(id=7, criteria=[object()])
    points = rubric_panel_points(rubric, basis, Decimal("80"))
    assert points.max_points == Decimal("0") and not points.has_scale
    assert points.state == "waiting"
