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
