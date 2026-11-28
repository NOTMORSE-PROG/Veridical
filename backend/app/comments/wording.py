"""Reader-facing words for comments, kept as data (data/comment_wording.json)
so the labels can be reviewed and changed without touching code."""

import json
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def comment_wording() -> dict:
    return json.loads(
        (Path(__file__).parent / "data" / "comment_wording.json").read_text(encoding="utf-8")
    )
