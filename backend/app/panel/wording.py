"""Words the panel screens' errors use, kept as data (data/panel_wording.json)
so they can be reviewed in one place and changed without touching code."""

import json
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def panel_wording() -> dict[str, str]:
    return json.loads(
        (Path(__file__).parent / "data" / "panel_wording.json").read_text(encoding="utf-8")
    )


def result_note_reason(decision: str, panel_state: str) -> str | None:
    """The wording asking for a note, when a result goes against the panel's
    own pass-mark reading: approving while the mean is below the pass mark, or
    not approving while it reaches it. None when they agree or there is no
    reading yet."""
    wording = panel_wording()
    if panel_state == "below" and decision == "approved":
        return wording["result_note_approved_below"]
    if panel_state == "met" and decision != "approved":
        return wording["result_note_not_approved_met"]
    return None
