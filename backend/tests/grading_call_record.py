"""Records every model call the grading pipeline makes for one fixed batch in
fake mode: prompt type, prompt version, context and a hash of the prompt.

The grading pipeline must make exactly the calls it made before V-102 (prompt
v6, byte for byte), so the v6 response cache keeps answering. The baseline in
tests/fixtures/grading_calls_pre_v102.json was written by running this file
against the code before V-102 (commit 8ec33267a):

    git archive 8ec33267a backend/app | tar -x -C <dir>
    uv run python -c "import sys, runpy; sys.path.insert(0, '<dir>/backend');
        sys.argv = ['x', '<out.json>'];
        runpy.run_path('tests/grading_call_record.py', run_name='__main__')"

(the older `app` must come first on the path, ahead of the installed one).

It imports only modules that exist on both sides, so the same file records
either version. test_level_explanation.py compares today's calls to it.
"""

import asyncio
import hashlib
import json
import sys
from dataclasses import dataclass
from typing import Any

from app.checks.consistency import vote_batch
from app.checks.semantic import build_semantic_batches
from app.config import get_settings
from app.ingest.schemas import ExtractionResult, SectionTree, TextBlock
from app.llm.fake import FakeLLMClient

LEVELS = [
    {"name": "Beginner", "level": 1, "points": 1.0, "descriptor": "The topic is not stated."},
    {"name": "Proficient", "level": 2, "points": 2.0, "descriptor": "The topic is stated."},
    {
        "name": "Exemplary",
        "level": 3,
        "points": 3.0,
        "descriptor": "The topic is stated and the structure is previewed.",
    },
]


@dataclass
class Criterion:
    id: int
    text: str
    evidence: str | None = None
    levels: list[dict] | None = None


class Recorder:
    def __init__(self) -> None:
        self._inner = FakeLLMClient()
        self.calls: list[dict[str, Any]] = []

    async def complete(self, prompt_type: str, prompt: str, **context: Any) -> Any:
        self.calls.append(
            {
                "prompt_type": prompt_type,
                "prompt_sha256": hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
                "context": {k: v for k, v in sorted(context.items()) if k != "check_run_id"},
            }
        )
        return await self._inner.complete(prompt_type, prompt, **context)


def _extraction() -> ExtractionResult:
    lines = [
        f"Distinct source sentence number {n} with enough words to quote it." for n in range(5)
    ]
    blocks = [TextBlock(page=1, text=line, max_font_size=11, bold_ratio=0.0) for line in lines]
    return ExtractionResult(
        page_count=1,
        anchor_kind="page",
        image_only=False,
        text_chars=sum(len(b.text) for b in blocks),
        section_tree=SectionTree(source="heuristics", nodes=[]),
        blocks=blocks,
        images=[],
    )


async def record() -> dict[str, Any]:
    """Two batches: pass/fail criteria (the whole call list, responses
    included, is the same on both sides), and levelled criteria (only the
    first two grading prompts are compared, because fake mode answers
    levelled criteria differently since V-102)."""
    settings = get_settings()
    out: dict[str, Any] = {}
    for name, criteria in (
        (
            "pass_fail",
            [Criterion(i, f"Criterion {i} requires whole-document coherence") for i in (1, 2, 3)],
        ),
        (
            "levelled",
            [Criterion(i, f"Criterion {i} is levelled", levels=LEVELS) for i in (4, 5)],
        ),
    ):
        batches, _ = build_semantic_batches(criteria, _extraction(), settings=settings)
        recorder = Recorder()
        for batch, batch_criteria in batches:
            await vote_batch(batch, batch_criteria, recorder, settings, "page")
        out[name] = recorder.calls
    return out


if __name__ == "__main__":
    data = asyncio.run(record())
    with open(sys.argv[1], "w", encoding="utf-8", newline="\n") as handle:
        json.dump(data, handle, indent=1, sort_keys=True)
        handle.write("\n")
