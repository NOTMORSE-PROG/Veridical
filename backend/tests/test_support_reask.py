"""F3 evidence review: criteria the batched reply leaves out are asked about
once more, together, in one bounded call. An answer that was given but failed
validation is never asked again."""

import json
from types import SimpleNamespace

import pytest

from app.checks.support import REASK_CAUSE, REASK_PHASE, check_support, check_support_available
from app.config import get_settings
from app.errors import ApiDownError, QuotaExhaustedError
from app.models.enums import ResultOutcome

SCALE = [
    {"name": "Limited", "level": 1, "points": 1, "descriptor": "The purpose is unclear."},
    {"name": "Clear", "level": 2, "points": 2, "descriptor": "The purpose is stated plainly."},
]
MISSING = "The evidence-support response was missing, ambiguous or incomplete."
BATCH = SimpleNamespace(label="manuscript_body", source_coverage=None)


def _criterion(identifier, text):
    return SimpleNamespace(id=identifier, text=text, evidence=None, levels=SCALE)


def _candidates():
    return [
        (
            _criterion(identifier, f"States the purpose of part {name}"),
            {
                "verdict": "Clear",
                "evidence": [{"quote": f"Part {name} aims to help.", "anchor": {"page": 1}}],
            },
        )
        for identifier, name in ((1, "A"), (2, "B"), (3, "C"))
    ]


def _task(prompt):
    return json.loads(prompt.split("--- TASK JSON ---\n", 1)[1])


def _item(item):
    return {
        "index": item["index"],
        "status": "supported",
        "reason": "The quoted passage states the purpose.",
        "requirements": [
            {
                "key": obligation["key"],
                "status": "supported",
                "evidence_quotes": item["candidate_quotes"],
            }
            for obligation in item["required_obligations"]
        ],
    }


class Reviewer:
    """Answers every item except those whose criterion text names a skipped
    part. `skip` lists, per call, the parts that call leaves out; `fail`
    gives an exception to raise on a call instead of answering; `mutate`
    gives, per call, a part and a change made to that part's item."""

    def __init__(self, skip=(), fail=None, mutate=None):
        self.skip = list(skip)
        self.fail = fail or {}
        self.mutate = mutate or {}
        self.calls = []

    async def complete(self, prompt_type, prompt, **context):
        call = len(self.calls)
        task = _task(prompt)
        self.calls.append((prompt_type, task, context))
        if call in self.fail:
            raise self.fail[call]("controlled failure")
        skipped = self.skip[call] if call < len(self.skip) else ()
        items = []
        for item in task["items"]:
            if any(item["criterion"].endswith(part) for part in skipped):
                continue
            answer = _item(item)
            part, change = self.mutate.get(call, (None, None))
            if part and item["criterion"].endswith(part):
                answer = change(answer)
                if answer is None:
                    continue
                if isinstance(answer, list):
                    items.extend(answer)
                    continue
            items.append(answer)
        return {"items": items}


def _settings(reask):
    return get_settings().model_copy(update={"semantic_support_reask_max_calls": reask})


async def _review(reviewer, reask=1):
    return await check_support(
        BATCH, _candidates(), reviewer, check_run_id=None, settings=_settings(reask)
    )


@pytest.mark.asyncio
async def test_a_skipped_criterion_is_asked_again_alone_and_merged():
    reviewer = Reviewer(skip=[("B",)])

    results = await _review(reviewer)

    assert len(reviewer.calls) == 2
    first, second = reviewer.calls
    assert [item["criterion"] for item in first[1]["items"]] == [
        "States the purpose of part A",
        "States the purpose of part B",
        "States the purpose of part C",
    ]
    # Only the unanswered criterion, indexed from 0, through the same prompt.
    assert [(item["index"], item["criterion"]) for item in second[1]["items"]] == [
        (0, "States the purpose of part B")
    ]
    assert second[0] == first[0] == "semantic_support"
    assert "recovery_phase" not in first[2]
    assert second[2]["recovery_phase"] == REASK_PHASE
    assert second[2]["reask_attempt"] == 0
    assert {key: result["status"] for key, result in results.items()} == {
        1: "supported",
        2: "supported",
        3: "supported",
    }
    assert results[2][REASK_PHASE] == "answered"
    assert results[2]["requirements"][0]["evidence_quotes"] == ["Part B aims to help."]
    assert REASK_PHASE not in results[1] and REASK_PHASE not in results[3]


@pytest.mark.asyncio
async def test_a_criterion_still_unanswered_stays_incomplete_after_one_call():
    reviewer = Reviewer(skip=[("B",), ("B",)])

    results = await _review(reviewer)

    assert len(reviewer.calls) == 2
    assert results[2]["status"] == "incomplete"
    assert results[2]["reason"] == MISSING
    assert results[2][REASK_PHASE] == "unusable"
    assert results[1]["status"] == results[3]["status"] == "supported"


@pytest.mark.asyncio
async def test_the_re_ask_holds_every_unanswered_criterion_in_one_call():
    reviewer = Reviewer(skip=[("A", "C")])

    results = await _review(reviewer)

    assert len(reviewer.calls) == 2
    assert [item["criterion"] for item in reviewer.calls[1][1]["items"]] == [
        "States the purpose of part A",
        "States the purpose of part C",
    ]
    assert all(result["status"] == "supported" for result in results.values())


@pytest.mark.asyncio
async def test_an_unreadable_reply_is_asked_again_for_every_criterion():
    class Unreadable(Reviewer):
        async def complete(self, prompt_type, prompt, **context):
            response = await super().complete(prompt_type, prompt, **context)
            return [] if len(self.calls) == 1 else response

    reviewer = Unreadable()

    results = await _review(reviewer)

    assert len(reviewer.calls) == 2
    assert len(reviewer.calls[1][1]["items"]) == 3
    assert all(result[REASK_PHASE] == "answered" for result in results.values())


@pytest.mark.asyncio
async def test_no_re_ask_when_the_setting_is_zero():
    reviewer = Reviewer(skip=[("B",)])

    results = await _review(reviewer, reask=0)

    assert len(reviewer.calls) == 1
    assert results[2] == {"status": "incomplete", "reason": MISSING, "prompt_version": "v3"}


@pytest.mark.asyncio
async def test_no_re_ask_when_every_criterion_was_answered():
    reviewer = Reviewer()

    await _review(reviewer)

    assert len(reviewer.calls) == 1


@pytest.mark.asyncio
async def test_the_setting_bounds_the_number_of_re_asks():
    reviewer = Reviewer(skip=[("B",), ("B",), ("B",), ("B",)])

    results = await _review(reviewer, reask=2)

    assert len(reviewer.calls) == 3
    assert [call[2]["reask_attempt"] for call in reviewer.calls[1:]] == [0, 1]
    assert results[2]["status"] == "incomplete"


@pytest.mark.asyncio
async def test_an_outage_on_the_first_call_is_not_re_asked():
    reviewer = Reviewer(fail={0: ApiDownError})

    results = await check_support_available(
        BATCH, _candidates(), reviewer, check_run_id=None, settings=_settings(1)
    )

    assert len(reviewer.calls) == 1
    assert all(
        result["failure_outcome"] == ResultOutcome.api_down.value for result in results.values()
    )
    assert all(REASK_PHASE not in result for result in results.values())


@pytest.mark.asyncio
async def test_a_quota_refusal_on_the_first_call_still_reaches_the_pipeline():
    reviewer = Reviewer(fail={0: QuotaExhaustedError})

    with pytest.raises(QuotaExhaustedError):
        await check_support_available(
            BATCH, _candidates(), reviewer, check_run_id=None, settings=_settings(1)
        )
    assert len(reviewer.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [QuotaExhaustedError, ApiDownError])
async def test_a_refused_re_ask_keeps_the_first_answers(error):
    reviewer = Reviewer(skip=[("B",)], fail={1: error})

    results = await check_support_available(
        BATCH, _candidates(), reviewer, check_run_id=None, settings=_settings(1)
    )

    assert len(reviewer.calls) == 2
    assert results[1]["status"] == results[3]["status"] == "supported"
    assert results[2]["status"] == "incomplete"
    assert results[2]["reason"] == MISSING
    # Still the "no usable answer" state, not an outage of the whole review.
    assert "failure_outcome" not in results[2]
    assert results[2][REASK_PHASE] == "unavailable"
    # Why it was unavailable stays in the audit trail.
    assert results[2][REASK_CAUSE] == error.code


def _unsupported_with_a_quote_never_submitted(item):
    return {
        **item,
        "status": "unsupported",
        "reason": "The passage does not state the purpose.",
        "requirements": [
            {**part, "status": "unsupported", "evidence_quotes": ["A sentence not in the list."]}
            for part in item["requirements"]
        ],
    }


def _supported_with_an_uncertain_requirement(item):
    first, *rest = item["requirements"]
    return {**item, "requirements": [{**first, "status": "uncertain"}, *rest]}


def _given_twice(item):
    return [item, item]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        _unsupported_with_a_quote_never_submitted,
        _supported_with_an_uncertain_requirement,
        _given_twice,
    ],
)
async def test_an_answer_given_but_rejected_is_never_asked_again(change):
    reviewer = Reviewer(mutate={0: ("B", change)})

    results = await _review(reviewer, reask=2)

    assert len(reviewer.calls) == 1
    assert results[2] == {"status": "incomplete", "reason": MISSING, "prompt_version": "v3"}
    assert results[1]["status"] == results[3]["status"] == "supported"


@pytest.mark.asyncio
async def test_only_the_skipped_criterion_is_re_asked_beside_a_rejected_one():
    reviewer = Reviewer(skip=[("C",)], mutate={0: ("B", _supported_with_an_uncertain_requirement)})

    results = await _review(reviewer)

    assert len(reviewer.calls) == 2
    assert [item["criterion"] for item in reviewer.calls[1][1]["items"]] == [
        "States the purpose of part C"
    ]
    assert results[2]["status"] == "incomplete" and REASK_PHASE not in results[2]
    assert results[3]["status"] == "supported" and results[3][REASK_PHASE] == "answered"


@pytest.mark.asyncio
async def test_a_re_ask_answer_that_fails_validation_stays_incomplete_and_ends_the_re_asks():
    reviewer = Reviewer(skip=[("B",)], mutate={1: ("B", _supported_with_an_uncertain_requirement)})

    results = await _review(reviewer, reask=2)

    assert len(reviewer.calls) == 2
    assert results[2]["status"] == "incomplete"
    assert results[2]["reason"] == MISSING
    assert results[2][REASK_PHASE] == "unusable"


def _uncertain(item):
    return {
        **item,
        "status": "uncertain",
        "reason": "The passage may not state the purpose.",
        "requirements": [{**part, "status": "uncertain"} for part in item["requirements"]],
    }


class Rewritten(Reviewer):
    """Replaces the first reply's items with `rewrite(items)`."""

    def __init__(self, rewrite, **kwargs):
        super().__init__(**kwargs)
        self.rewrite = rewrite

    async def complete(self, prompt_type, prompt, **context):
        response = await super().complete(prompt_type, prompt, **context)
        if len(self.calls) == 1:
            response["items"] = self.rewrite(response["items"])
        return response


def _all_incomplete_after_one_call(reviewer, results):
    assert len(reviewer.calls) == 1
    assert all(result["status"] == "incomplete" for result in results.values())
    assert all(REASK_PHASE not in result for result in results.values())


@pytest.mark.asyncio
@pytest.mark.parametrize("stray_index", [9, "1", -1, True])
async def test_a_stray_item_stops_any_re_ask(stray_index):
    # B answered "uncertain", C left out, one stray item besides.
    reviewer = Rewritten(
        lambda items: [*items, {**items[0], "index": stray_index}],
        skip=[("C",)],
        mutate={0: ("B", _uncertain)},
    )

    results = await _review(reviewer, reask=2)

    _all_incomplete_after_one_call(reviewer, results)


@pytest.mark.asyncio
async def test_a_doubt_inside_the_stray_item_stops_any_re_ask():
    # A answered, a doubt filed under the index "1", C answered; B has no
    # well-formed item.
    reviewer = Rewritten(lambda items: [items[0], {**_uncertain(items[1]), "index": "1"}, items[2]])

    results = await _review(reviewer)

    _all_incomplete_after_one_call(reviewer, results)


@pytest.mark.asyncio
async def test_a_reply_numbered_from_one_stops_any_re_ask():
    reviewer = Rewritten(
        lambda items: [
            {**(_uncertain(item) if position == 0 else item), "index": position + 1}
            for position, item in enumerate(items)
        ]
    )

    results = await _review(reviewer)

    _all_incomplete_after_one_call(reviewer, results)


@pytest.mark.asyncio
async def test_a_reply_with_only_text_indices_stops_any_re_ask():
    reviewer = Rewritten(
        lambda items: [
            {**(_uncertain(item) if position == 0 else item), "index": str(item["index"])}
            for position, item in enumerate(items)
        ]
    )

    results = await _review(reviewer)

    _all_incomplete_after_one_call(reviewer, results)


@pytest.mark.asyncio
async def test_a_stray_non_object_item_stops_any_re_ask():
    reviewer = Rewritten(lambda items: [*items, "not an item"], skip=[("C",)])

    results = await _review(reviewer)

    _all_incomplete_after_one_call(reviewer, results)


@pytest.mark.asyncio
@pytest.mark.parametrize("reply", [[], {"items": "none"}, {"answers": []}])
async def test_a_reply_with_no_item_list_is_asked_again_for_every_criterion(reply):
    class NoList(Reviewer):
        async def complete(self, prompt_type, prompt, **context):
            response = await super().complete(prompt_type, prompt, **context)
            return reply if len(self.calls) == 1 else response

    reviewer = NoList()

    results = await _review(reviewer)

    assert len(reviewer.calls) == 2
    assert len(reviewer.calls[1][1]["items"]) == 3
    assert all(result[REASK_PHASE] == "answered" for result in results.values())
