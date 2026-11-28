"""Explanation of each automatic level (V-102): why the manuscript sits at the
level it was given, what the next level asks for, and a few changes that
would close the gap.

It is its own model call, made after grading and voting are finished, one
call per batch of levelled criteria of one rubric. An earlier design asked for
the explanation inside the grading call; on real calls that made grading
answers fail to parse three times as often and grading cost about a third
more per check, so grading went back to its own prompt and this step was
split out.

The model is given, per criterion, the criterion, all its level descriptors,
the level being explained and the verified evidence quotes already stored for
it, never the manuscript. It cannot see anything else, so a sentence stating a
count or an absence is dropped (`suggestion.drop_assertions`), as is any
field that quotes or copies the quotes.

The explanation is optional. One retry on an unusable answer, then none is
stored and the reason is recorded. Nothing here changes a grade, an
escalation or the check's status, and the step is skipped when today's
remaining calls are below the configured reserve.
"""

import hashlib
import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.checks.levels import is_levelled, match_level
from app.checks.schemas import LevelExplanationEntry
from app.checks.suggestion import SuggestionSource, stored_suggestion
from app.config import Settings, get_settings
from app.errors import QuotaExhaustedError
from app.llm.base import LLMClient
from app.models.enums import CheckKind, CriterionScope, ResultOutcome
from app.models.run import CheckResult

PROMPT_TYPE = "level_explanation"
PROMPT_VERSION = "v1"
_PROMPT = Path(__file__).parent / "prompts" / f"{PROMPT_TYPE}_{PROMPT_VERSION}.txt"

# Where the explanation and the reason it is missing are kept on a result.
SUGGESTION_KEY = "ai_suggestion"
SKIPPED_KEY = "ai_suggestion_skipped"
SKIPPED_QUOTA = "quota"
SKIPPED_FAILED = "failed"

_logger = logging.getLogger(__name__)


class ExplanationResponseError(ValueError):
    """The answer did not have the documented shape."""


@dataclass(frozen=True)
class ExplanationItem:
    result: Any
    criterion: Any
    level_name: str
    evidence: list[dict[str, str]]
    input_hash: str


@dataclass(frozen=True)
class ExplanationOutcome:
    item: ExplanationItem
    suggestion: dict[str, Any] | None
    skipped: str | None
    # The cleaned fields before the storage rules (quotations, copying,
    # counts, absences, top level) were applied; kept for measurement.
    proposed: dict[str, Any] | None = None


def _evidence(detail: dict[str, Any]) -> list[dict[str, str]]:
    items = detail.get("evidence")
    if not isinstance(items, list):
        return []
    return [
        {"quote": item["quote"], "anchor": item["anchor"]}
        for item in items
        if isinstance(item, dict)
        and isinstance(item.get("quote"), str)
        and item["quote"].strip()
        and isinstance(item.get("anchor"), str)
    ]


def _levels(criterion: Any) -> list[dict[str, Any]]:
    return [
        {"level": int(lvl["level"]), "name": lvl["name"], "descriptor": lvl.get("descriptor")}
        for lvl in sorted(criterion.levels, key=lambda lvl: int(lvl["level"]))
    ]


def input_hash(criterion: Any, level_name: str, evidence: list[dict[str, str]]) -> str:
    """Everything the explanation of one criterion depends on. A later check
    whose criterion has the same hash gets the stored explanation for free."""
    payload = {
        "prompt_type": PROMPT_TYPE,
        "prompt_version": PROMPT_VERSION,
        "criterion": criterion.text,
        "levels": _levels(criterion),
        "level": level_name,
        "evidence": evidence,
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()


def explanation_item(result: Any, criterion: Any) -> ExplanationItem | None:
    """The request for one result, or None when it gets no explanation: only
    a levelled paper criterion whose level the automatic grading decided,
    with verified quotes. Escalated, withheld, instructor-set, presentation
    and pass/fail results are left out, and so is a result already explained
    or already marked as skipped."""
    detail = result.detail if isinstance(result.detail, dict) else {}
    if (
        getattr(criterion, "scope", CriterionScope.paper) == CriterionScope.presentation
        or not is_levelled(criterion)
        or result.kind != CheckKind.semantic
        or result.outcome != ResultOutcome.passed
        or detail.get("basis") != "llm"
        or detail.get("resolution")
        or detail.get("support_withheld")
        or detail.get("injection_suspected")
        or SUGGESTION_KEY in detail
        or SKIPPED_KEY in detail
    ):
        return None
    level = detail.get("level")
    name = level.get("name") if isinstance(level, dict) else None
    match = match_level(criterion, name) if isinstance(name, str) else None
    evidence = _evidence(detail)
    if match is None or not evidence:
        return None
    return ExplanationItem(
        result, criterion, match.name, evidence, input_hash(criterion, match.name, evidence)
    )


def build_prompt(items: list[ExplanationItem]) -> str:
    task = {
        "items": [
            {
                "index": index,
                "criterion": item.criterion.text,
                "levels": _levels(item.criterion),
                "given_level": item.level_name,
                "evidence": [{"quote": e["quote"], "location": e["anchor"]} for e in item.evidence],
            }
            for index, item in enumerate(items)
        ]
    }
    template = _PROMPT.read_text(encoding="utf-8")
    return template.replace(
        "{max_raise_actions}", str(get_settings().semantic_suggestion_max_raise_actions)
    ).replace("{task_json}", json.dumps(task, ensure_ascii=False, indent=1))


def parse_response(response: Any, expected: int) -> dict[int, LevelExplanationEntry]:
    """Entries by index. The envelope and the indices must be right; a field
    the model got wrong only loses that field (`SuggestionFields`)."""
    if isinstance(response, list):
        response = {"explanations": response}
    entries = response.get("explanations") if isinstance(response, dict) else None
    if not isinstance(entries, list) or not entries:
        raise ExplanationResponseError("The answer had no explanation list.")
    parsed: dict[int, LevelExplanationEntry] = {}
    for entry in entries:
        if not isinstance(entry, dict) or type(entry.get("index")) is not int:
            raise ExplanationResponseError("An explanation had no usable index.")
        index = entry["index"]
        if index < 0 or index >= expected or index in parsed:
            raise ExplanationResponseError("An explanation index was out of range or repeated.")
        try:
            parsed[index] = LevelExplanationEntry.model_validate(entry)
        except ValidationError as exc:
            raise ExplanationResponseError("An explanation entry did not validate.") from exc
    return parsed


async def explain_batch(
    items: list[ExplanationItem],
    llm: LLMClient,
    *,
    check_run_id: int | None,
    settings: Settings | None = None,
) -> list[ExplanationOutcome]:
    """One explanation call (plus at most one retry) for these items. Never
    raises for a model problem: quota exhaustion marks the items "quota",
    anything else "failed"."""
    settings = settings or get_settings()
    prompt = build_prompt(items)
    parsed: dict[int, LevelExplanationEntry] | None = None
    for attempt in range(settings.level_explanation_validation_attempts):
        try:
            response = await llm.complete(
                PROMPT_TYPE,
                prompt,
                prompt_version=PROMPT_VERSION,
                check_run_id=check_run_id,
                validation_attempt=attempt,
            )
            parsed = parse_response(response, len(items))
            break
        except ExplanationResponseError:
            continue
        except QuotaExhaustedError:
            return [ExplanationOutcome(item, None, SKIPPED_QUOTA) for item in items]
        except Exception:
            # Outages, a rejected key, anything else: the grades are already
            # stored and stay exactly as they are.
            _logger.warning("A level explanation call failed.", exc_info=True)
            return [ExplanationOutcome(item, None, SKIPPED_FAILED) for item in items]
    if parsed is None:
        return [ExplanationOutcome(item, None, SKIPPED_FAILED) for item in items]
    source = SuggestionSource.from_texts(
        [e["quote"] for item in items for e in item.evidence],
        settings.semantic_suggestion_copied_words_min,
    )
    outcomes = []
    for index, item in enumerate(items):
        entry = parsed.get(index)
        if entry is None:
            outcomes.append(ExplanationOutcome(item, None, SKIPPED_FAILED))
            continue
        proposed = entry.suggestion()
        stored = stored_suggestion(item.criterion, item.level_name, proposed, source)
        if stored is not None:
            stored = {
                **stored,
                "source": PROMPT_TYPE,
                "prompt_version": PROMPT_VERSION,
                "input_hash": item.input_hash,
            }
        outcomes.append(ExplanationOutcome(item, stored, None, proposed))
    return outcomes


def _record(result: Any, outcome: ExplanationOutcome) -> None:
    detail = dict(result.detail or {})
    if outcome.suggestion is not None:
        detail[SUGGESTION_KEY] = outcome.suggestion
    elif outcome.skipped is not None:
        detail[SKIPPED_KEY] = outcome.skipped
    else:
        return
    result.detail = detail


async def _stored_by_hash(
    session: AsyncSession, items: list[ExplanationItem]
) -> dict[str, dict[str, Any]]:
    """Explanations stored on earlier results of the same criteria with the
    same input hash: the same request, already answered."""
    if not items:
        return {}
    hashes = {item.input_hash for item in items}
    rows = await session.scalars(
        select(CheckResult)
        .where(
            CheckResult.criterion_id.in_({item.criterion.id for item in items}),
            CheckResult.detail[SUGGESTION_KEY]["input_hash"].astext.in_(hashes),
        )
        .order_by(CheckResult.id.desc())
    )
    found: dict[str, dict[str, Any]] = {}
    for row in rows:
        stored = (row.detail or {}).get(SUGGESTION_KEY)
        if isinstance(stored, dict) and stored.get("input_hash") not in found:
            found[stored["input_hash"]] = stored
    return found


def _batches(items: list[ExplanationItem], size: int) -> list[list[ExplanationItem]]:
    """One rubric at a time, in the order given, then by the batch size."""
    groups: dict[Any, list[ExplanationItem]] = {}
    for item in items:
        groups.setdefault(getattr(item.criterion, "rubric_id", None), []).append(item)
    return [
        group[start : start + size]
        for group in groups.values()
        for start in range(0, len(group), size)
    ]


async def explain_check_run(
    session: AsyncSession,
    check_run_id: int,
    criteria_by_id: dict[int, Any],
    llm: LLMClient,
    settings: Settings | None = None,
    *,
    remaining_calls: Callable[[], Awaitable[int | None]] | None = None,
    before_call: Callable[[], Awaitable[None]] | None = None,
) -> dict[str, Any] | None:
    """Explains every eligible result of one check and stores each
    explanation, or the reason it is missing, on the result. Returns a summary
    for the check's stage record, or None when there was nothing to do.

    `remaining_calls` reads today's remaining model calls; below the reserve
    the remaining batches are skipped and marked "quota". `before_call` runs
    before each call (the pipeline's cancellation boundary)."""
    settings = settings or get_settings()
    if not settings.level_explanation_enabled:
        return None
    results = (
        await session.scalars(
            select(CheckResult)
            .where(
                CheckResult.check_run_id == check_run_id,
                CheckResult.kind == CheckKind.semantic,
                CheckResult.criterion_id.in_(list(criteria_by_id)),
            )
            .order_by(CheckResult.id)
        )
    ).all()
    order = {criterion_id: position for position, criterion_id in enumerate(criteria_by_id)}
    items = sorted(
        (
            item
            for result in results
            if (item := explanation_item(result, criteria_by_id[result.criterion_id]))
        ),
        key=lambda item: order[item.criterion.id],
    )
    if not items:
        return None
    summary = {"explained": 0, "reused": 0, "skipped_quota": 0, "failed": 0, "batches": 0}
    stored = await _stored_by_hash(session, items)
    pending = []
    for item in items:
        if item.input_hash in stored:
            _record(item.result, ExplanationOutcome(item, stored[item.input_hash], None))
            summary["reused"] += 1
        else:
            pending.append(item)
    batches = _batches(pending, settings.level_explanation_batch_max_criteria)
    for position, batch in enumerate(batches):
        if before_call is not None:
            await before_call()
        remaining = await remaining_calls() if remaining_calls is not None else None
        if remaining is not None and remaining < settings.level_explanation_quota_reserve:
            for later in batches[position:]:
                for item in later:
                    _record(item.result, ExplanationOutcome(item, None, SKIPPED_QUOTA))
                    summary["skipped_quota"] += 1
            break
        summary["batches"] += 1
        for outcome in await explain_batch(
            batch, llm, check_run_id=check_run_id, settings=settings
        ):
            _record(outcome.item.result, outcome)
            if outcome.skipped == SKIPPED_QUOTA:
                summary["skipped_quota"] += 1
            elif outcome.skipped == SKIPPED_FAILED:
                summary["failed"] += 1
            elif outcome.suggestion is not None:
                summary["explained"] += 1
        await session.commit()
    await session.commit()
    summary["code"] = (
        SKIPPED_QUOTA if summary["skipped_quota"] else SKIPPED_FAILED if summary["failed"] else None
    )
    return summary
