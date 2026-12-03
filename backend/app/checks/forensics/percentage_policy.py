"""Loader for the data file that decides when a table's percentages are
parts of one whole (ENGINEERING.md section 8: cue words and tolerances are
data, never branches)."""

import json
from dataclasses import dataclass
from pathlib import Path

_DEFAULT_FILE = Path(__file__).parent / "data" / "percentage_sum_policy.json"


@dataclass(frozen=True)
class PercentageSumPolicy:
    version: str
    total_row_labels: frozenset[str]
    whole_header_cues: tuple[str, ...]
    independent_header_cues: tuple[str, ...]
    max_part_percent: float
    rounding_unit_fraction: float
    minimum_allowance_points: float
    maximum_allowance_points: float
    missing_row_labels: frozenset[str]


def load_percentage_policy(path: Path | None = None) -> PercentageSumPolicy:
    if path is None:
        from app.config import get_settings

        path = get_settings().forensics_percentage_policy_file
    raw = json.loads((path or _DEFAULT_FILE).read_text(encoding="utf-8"))
    return PercentageSumPolicy(
        version=raw["version"],
        total_row_labels=frozenset(label.casefold() for label in raw["total_row_labels"]),
        whole_header_cues=tuple(cue.casefold() for cue in raw["whole_header_cues"]),
        independent_header_cues=tuple(cue.casefold() for cue in raw["independent_header_cues"]),
        max_part_percent=float(raw["max_part_percent"]),
        # An override file written before these keys existed keeps working:
        # half a digit per share, the old 1-point floor, no valid-subtotal
        # comparison (no Missing labels), and the packaged ceiling.
        rounding_unit_fraction=float(raw.get("rounding_unit_fraction", 0.5)),
        minimum_allowance_points=float(raw.get("minimum_allowance_points", 1.0)),
        maximum_allowance_points=float(raw.get("maximum_allowance_points", 7.5)),
        missing_row_labels=frozenset(
            label.casefold() for label in raw.get("missing_row_labels", [])
        ),
    )
