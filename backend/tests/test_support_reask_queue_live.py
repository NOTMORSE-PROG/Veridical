"""The evidence review's re-ask goes through the same queue as every other
call: it spends from the daily budget, is written to the audit log, and an
identical repeat is served from the response cache at no cost."""

import os
from typing import Any

import pytest
from sqlalchemy import select

from app.checks.support import REASK_PHASE, check_support
from app.config import get_settings
from app.llm.client import GeminiLLMClient
from app.models.audit import AuditLog
from app.models.llm import LLMQuotaCounter
from tests.test_llm_queue import (  # noqa: F401  (fixtures)
    _clean_llm_tables,
    _make_queue,
    llm_scratch_url,
    session_factory,
)
from tests.test_support_reask import BATCH, _candidates, _item, _task

pytestmark = pytest.mark.skipif(
    "DATABASE_URL" not in os.environ,
    reason="integration: needs a live Postgres (CI service or local docker-compose)",
)


class SkippingTransport:
    """Leaves criterion B out of every first review and answers a re-ask."""

    def __init__(self):
        self.calls: list[dict[str, Any]] = []

    async def generate(self, *, model, prompt, temperature, **context):
        self.calls.append(context)
        items = _task(prompt)["items"]
        if context.get("recovery_phase") != REASK_PHASE:
            items = [item for item in items if not item["criterion"].endswith("B")]
        return {"items": [_item(item) for item in items]}


async def test_re_ask_is_metered_audited_and_cached(session_factory):  # noqa: F811
    transport = SkippingTransport()
    llm = GeminiLLMClient(_make_queue(session_factory, transport))
    settings = get_settings().model_copy(update={"semantic_support_reask_max_calls": 1})

    first = await check_support(BATCH, _candidates(), llm, check_run_id=None, settings=settings)
    again = await check_support(BATCH, _candidates(), llm, check_run_id=None, settings=settings)

    assert first == again
    assert first[2][REASK_PHASE] == "answered"
    # Two requests reached the model: the review and its re-ask. The repeat
    # asked the same two questions and both came from the cache.
    assert len(transport.calls) == 2
    async with session_factory() as session:
        events = (
            await session.scalars(
                select(AuditLog)
                .where(AuditLog.event_type.in_(("llm_call", "llm_cache_hit")))
                .order_by(AuditLog.id)
            )
        ).all()
        spent = await session.scalar(select(LLMQuotaCounter.call_count))
    phases = [(e.event_type, e.payload["context"].get("recovery_phase")) for e in events]
    assert phases == [
        ("llm_call", None),
        ("llm_call", REASK_PHASE),
        ("llm_cache_hit", None),
        ("llm_cache_hit", REASK_PHASE),
    ]
    assert all(event.payload["prompt_type"] == "semantic_support" for event in events)
    assert spent == 2
