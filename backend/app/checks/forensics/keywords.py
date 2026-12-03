"""Loader for the forensics table-column-header data file (ENGINEERING.md
§8: a table's own header vocabulary is data, never a hardcoded branch)."""

import json
from dataclasses import dataclass
from pathlib import Path

_DEFAULT_FILE = Path(__file__).parent / "data" / "forensics_keywords.json"


@dataclass(frozen=True)
class ForensicsKeywords:
    n_headers: frozenset[str]
    mean_headers: frozenset[str]
    sd_headers: frozenset[str]
    percentage_headers: frozenset[str]
    total_labels: frozenset[str]
    max_title_rows_above_header: int = 0
    block_header_cues: frozenset[str] = frozenset()

    @property
    def header_cues(self) -> frozenset[str]:
        """Every cell text that reads as a column header rather than data."""
        return (
            self.n_headers
            | self.mean_headers
            | self.sd_headers
            | self.percentage_headers
            | self.block_header_cues
        )


def load_keywords(path: Path | None = None) -> ForensicsKeywords:
    if path is None:
        from app.config import get_settings

        path = get_settings().forensics_keywords_file
    raw = json.loads((path or _DEFAULT_FILE).read_text(encoding="utf-8"))
    return ForensicsKeywords(
        n_headers=frozenset(h.casefold() for h in raw["n_headers"]),
        mean_headers=frozenset(h.casefold() for h in raw["mean_headers"]),
        sd_headers=frozenset(h.casefold() for h in raw["sd_headers"]),
        percentage_headers=frozenset(h.casefold() for h in raw["percentage_headers"]),
        total_labels=frozenset(h.casefold() for h in raw["total_labels"]),
        max_title_rows_above_header=int(raw.get("max_title_rows_above_header", 0)),
        block_header_cues=frozenset(h.casefold() for h in raw.get("block_header_cues", [])),
    )
