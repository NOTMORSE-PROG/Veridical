"""Self-consistency voting (V-022, F3.4, D-006 amended by D-011): wraps
`app.checks.semantic`'s per-batch grading with TWO independent passes per
criterion, spending a THIRD tie-break call only when they disagree — never
a blind N=3 (D-011 halves the old quota cost). The agreement score IS the
confidence signal (D-006, one mechanism, used everywhere); the threshold
decision on what to DO with a low score belongs to `app.checks.escalation`
(V-023), called here at persist time so every criterion gets exactly one
CheckResult row, never two competing writes.

This is the entry point `app.pipeline.machine`'s semantic stage calls
instead of `semantic.run_semantic_checks` directly (that function stays,
single-pass, for anything that still wants the cheaper V2 behavior and for
the existing unit-test suite it was built against).
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.checks.annotators import (
    ROLE_PASS_1,
    ROLE_PASS_2,
    ROLE_TIE_BREAK,
    perspective_for,
)
from app.checks.escalation import gate_vote
from app.checks.injection import detect_injection_signal
from app.checks.levels import normalize_verdict, outcome_and_score
from app.checks.semantic import (
    EVIDENCE_NOT_LOCATED,
    PROMPT_VERSION,
    GradedVerdict,
    SemanticBatch,
    _downgrade_if_claimed,
    _grade_single_criterion,
    _normalize,
    _persist,
    build_semantic_batches,
    grade_batch_verdicts,
    suggestion_source,
)
from app.checks.signals import compute_shadow_signals, shadow_signals_as_detail
from app.checks.source_quality import source_limitation_detail, unread_page_scope
from app.checks.suggestion import stored_suggestion
from app.checks.support import (
    adverse_rating,
    apply_support,
    check_support_available,
    context_limitation,
    locatable_subclaim,
)
from app.config import Settings, get_settings
from app.errors import ApiDownError
from app.ingest.schemas import ExtractionResult
from app.llm.base import LLMClient
from app.models.enums import ResultOutcome
from app.models.run import CheckResult


def _stance(role: str, prompt_version: str) -> str:
    """The stance text for one voting role — empty for prompt versions that
    have no stance slot (v1), so an A/B run can grade both versions through
    this same path without the older prompt silently gaining a new variable.
    """
    if prompt_version == "v1":
        return ""
    return perspective_for(role).stance


PASS_1 = "pass_1"
PASS_2 = "pass_2"
TIE_BREAK = "tie_break"

# BUG-045: shown verbatim to the instructor via EscalatedPanel.tsx's
# `item.reason` (escalation.py's `list_escalated` reads `detail["reason"]`
# straight off the persisted CheckResult). Worded as a fact about the
# document and about what the vote can and can't tell the instructor here,
# never as an accusation against the student (ground rule 3) -- the same
# language could describe a false positive (a capstone about prompt
# injection) without being wrong about either case.
INJECTION_SUSPECTED_REASON = (
    "This document contains text that appears to address an automated "
    "grader rather than the reader. Both AI grading passes read the same "
    "document text, so their agreement on this criterion should not be "
    "treated as confidence here; please review it directly."
)


@dataclass(frozen=True)
class VoteResult:
    majority_verdict: str | None
    agreement: float
    votes: list[str | None]
    winner: GradedVerdict | None  # the pass whose evidence/reasoning we show
    escalation_reason: str | None  # set only when no pass could be voted at all
    # V-068 Q1/Q2: raw quotes from a pass that produced real model output
    # but failed containment verification — set only alongside
    # `escalation_reason` (no winner), never alongside a real winner.
    # Deduplicated (both passes commonly fail on the identical quote).
    unverified_quotes: list[str] | None = None
    failure_outcome: ResultOutcome | None = None
    failure_phase: str | None = None
    # GRADING_DECISION_POLICY="decide": how a grade was chosen when the
    # passes did not simply agree (shown to the instructor with the grade).
    decision_basis: str | None = None
    # Stable codes for `escalation_reason` (see `GradedVerdict.escalation_code`).
    escalation_codes: tuple[str, ...] = ()


def _scale_position(criterion: Any, verdict: str) -> float | None:
    """A verdict's place on the criterion's own scale (its score), or None
    for a verdict the scale does not name."""
    return outcome_and_score(criterion, verdict)[1]


def _decided_vote(
    criterion: Any, graded: list[GradedVerdict], votes: list[str | None]
) -> VoteResult | None:
    """Policy "decide": the middle of three verified verdicts, the lower of
    two, or the only one. An "uncertain" verdict abstains rather than votes;
    None when no verdict remains or one is not on the criterion's scale."""
    placed = []
    for g in graded:
        if g.verdict is not None and g.verdict.strip().lower() == "uncertain":
            continue
        position = _scale_position(criterion, g.verdict) if g.verdict else None
        if position is None:
            return None
        placed.append((position, g))
    if not placed:
        return None
    placed.sort(key=lambda item: item[0])
    winner = placed[1][1] if len(placed) == 3 else placed[0][1]
    basis = {3: "middle_of_three", 2: "lower_of_two", 1: "single_verified_pass"}[len(placed)]
    agreement = round(sum(1 for g in graded if g.verdict == winner.verdict) / len(votes), 3)
    return VoteResult(winner.verdict, agreement, votes, winner, None, decision_basis=basis)


def _collect_unverified_quotes(*graded: GradedVerdict) -> list[str] | None:
    quotes: list[str] = []
    for g in graded:
        if g.verdict is None and g.quotes:
            for q in g.quotes:
                if q not in quotes:
                    quotes.append(q)
    return quotes or None


def _tally(votes: list[str]) -> tuple[str | None, float]:
    """Majority + agreement fraction over however many real votes came in
    (2 or 3 — never a blind N=3). A tie (e.g. 1-1-1 across three distinct
    verdicts) has no majority at all: `None`, never picked "by
    technicality" (ticket edge case).

    BUG-146 (backend review finding, live-reproduced): grouped by
    `normalize_verdict`, not raw string equality — a corrupted stored
    level name (this ticket's own root cause) means the model doesn't
    reliably echo it identically across independent passes, so two votes
    naming the SAME level in slightly different spellings used to count
    as disagreement, manufacturing a false "no majority" and corrupting
    the D-006 confidence signal this function exists to produce (the
    ticket's own second named symptom, BOARD.md: "manufactures fake 'no
    majority' split votes"). The returned string is always one of the
    REAL votes from the winning group (never synthesized), so callers
    that find `g.verdict == majority` by raw equality (e.g.
    `_vote_for_criterion` below) keep working unchanged."""
    n = len(votes)
    groups: dict[str, list[str]] = {}
    for v in votes:
        groups.setdefault(normalize_verdict(v), []).append(v)
    _key, group = max(groups.items(), key=lambda kv: len(kv[1]))
    verdict, count = group[0], len(group)
    if count * 2 > n:
        return verdict, round(count / n, 3)
    return None, round(count / n, 3)


async def _vote_for_criterion(
    criterion: Any,
    batch: SemanticBatch,
    llm: LLMClient,
    check_run_id: int | None,
    anchor_kind: str,
    g1: GradedVerdict,
    g2: GradedVerdict,
    *,
    prompt_version: str = PROMPT_VERSION,
    skip_tie_break: bool = False,
    claimed_quotes: set[str] | None = None,
) -> VoteResult:
    # BUG-176/BUG-155: pass_1 and pass_2 are each internally clean (no
    # quote reused WITHIN one pass, `grade_batch_verdicts`'s own guard),
    # but nothing before this compared ACROSS the two independent passes
    # -- pass_1's evidence for criterion A and pass_2's evidence for
    # criterion B could still be the identical borrowed quote. `claimed`
    # spans the whole batch across every pass and any tie-break (threaded
    # in from `vote_batch`), not just one grading call.
    claimed = claimed_quotes if claimed_quotes is not None else set()
    g1 = _downgrade_if_claimed(g1, claimed)
    g2 = _downgrade_if_claimed(g2, claimed)
    decide = get_settings().grading_decision_policy == "decide"
    if g1.verdict is None or g2.verdict is None:
        # dict.fromkeys, not a plain list: the two grading passes fail with
        # the SAME reason far more often than not (same manuscript, same
        # unverifiable quote) — joining without dedup produced a literal
        # doubled sentence in real output (V-055 report screen review).
        reasons = dict.fromkeys(g.escalation_reason for g in (g1, g2) if g.escalation_reason)
        codes = tuple(dict.fromkeys(g.escalation_code for g in (g1, g2) if g.escalation_code))
        unverified = _collect_unverified_quotes(g1, g2)
        failure = next((g for g in (g1, g2) if g.failure_outcome is not None), None)
        verified = [g for g in (g1, g2) if g.verdict is not None]
        if decide and failure is None and len(verified) == 1:
            return VoteResult(
                verified[0].verdict,
                0.5,
                [g1.verdict, g2.verdict],
                verified[0],
                None,
                decision_basis="single_verified_pass",
            )
        return VoteResult(
            None,
            0.0,
            [g1.verdict, g2.verdict],
            None,
            " ".join(reasons),
            unverified,
            failure.failure_outcome if failure else None,
            failure.failure_phase if failure else None,
            escalation_codes=codes,
        )

    if normalize_verdict(g1.verdict) == normalize_verdict(g2.verdict):
        # BUG-146: whitespace-normalized, same reasoning as `_tally` above
        # -- both passes agreeing on the same (corrupted-or-not) level
        # name is real agreement, a real Gemini tie-break call must not be
        # spent over a spelling difference in VERIDICAL's own stored name.
        return VoteResult(g1.verdict, 1.0, [g1.verdict, g2.verdict], g1, None)

    if skip_tie_break:
        # BUG-045: the batch is already forced to escalate by
        # `vote_batch`'s injection override regardless of what a tie-break
        # would decide, so spending a real Gemini call on a verdict that
        # gets discarded two lines later is pure quota waste (ground rule
        # 2). The two real votes are still shown honestly (no fabricated
        # third vote).
        majority, agreement = _tally([g1.verdict, g2.verdict])
        return VoteResult(majority, agreement, [g1.verdict, g2.verdict], None, None)

    # Disagreement: spend exactly one tie-break call (D-011), scoped to
    # this single criterion only — the rest of the batch is unaffected.
    try:
        tie = await _grade_single_criterion(
            criterion,
            batch,
            llm,
            check_run_id,
            anchor_kind,
            consistency_pass=TIE_BREAK,
            prompt_version=prompt_version,
            annotator_stance=_stance(ROLE_TIE_BREAK, prompt_version),
        )
    except ApiDownError:
        return VoteResult(
            None,
            0.0,
            [g1.verdict, g2.verdict, None],
            None,
            "The tie-break service was unavailable. No rating was assigned.",
            None,
            ResultOutcome.api_down,
            "tie_break",
        )
    if tie is None or tie[1] is None:
        decided = (
            _decided_vote(criterion, [g1, g2], [g1.verdict, g2.verdict, None]) if decide else None
        )
        if decided is not None:
            return decided
    if tie is None:
        return VoteResult(
            None,
            0.0,
            [g1.verdict, g2.verdict, None],
            None,
            "Tie-break grading could not verify a verdict.",
            _collect_unverified_quotes(g1, g2),
        )
    tie_verdict, tie_anchors = tie
    if tie_anchors is None:
        # The tie-break reached a verdict but its quotes ALSO failed
        # verification — never promote to a decided majority; carry the
        # raw quotes through as unverified evidence like every other
        # verification failure in this module.
        unverified = _collect_unverified_quotes(g1, g2) or list(tie_verdict.evidence_quotes or [])
        return VoteResult(
            None,
            0.0,
            [g1.verdict, g2.verdict, None],
            None,
            EVIDENCE_NOT_LOCATED,
            unverified or None,
            escalation_codes=("evidence_not_located",),
        )
    g3 = _downgrade_if_claimed(
        GradedVerdict(
            criterion.id,
            tie_verdict.verdict,
            tie_verdict.reasoning,
            tie_verdict.evidence_quotes,
            tie_anchors,
            None,
            suggestion=tie_verdict.suggestion(),
        ),
        claimed,
    )
    if g3.verdict is None and decide:
        decided = _decided_vote(criterion, [g1, g2], [g1.verdict, g2.verdict, None])
        if decided is not None:
            return decided
    if g3.verdict is None:
        # The tie-break reached a real verdict, but every quote it offered
        # was already claimed by an earlier criterion in this batch --
        # same treatment as the tie_anchors-is-None branch above (never
        # promote borrowed evidence to a decided majority), not a crash
        # waiting to happen in `_tally` below (which assumes every vote is
        # a real string).
        return VoteResult(
            None,
            0.0,
            [g1.verdict, g2.verdict, None],
            None,
            g3.escalation_reason,
            _collect_unverified_quotes(g1, g2) or list(tie_verdict.evidence_quotes or []),
        )
    votes = [g1.verdict, g2.verdict, g3.verdict]
    majority, agreement = _tally(votes)
    if majority is None and decide:
        decided = _decided_vote(criterion, [g1, g2, g3], votes)
        if decided is not None:
            return decided
    winner = next((g for g in (g1, g2, g3) if g.verdict == majority), None)
    return VoteResult(majority, agreement, votes, winner, None)


def _vote_detail(
    batch: SemanticBatch, vote: VoteResult, shadow_detail: dict[str, Any]
) -> dict[str, Any]:
    detail: dict[str, Any] = {
        "basis": "llm",
        "agreement": vote.agreement,
        "votes": vote.votes,
        "context_label": batch.label,
        "prompt_version": PROMPT_VERSION,
        "shadow": shadow_detail,
    }
    if vote.failure_phase:
        detail["failure_phase"] = vote.failure_phase
    if vote.decision_basis:
        detail["decision_basis"] = vote.decision_basis
    if vote.escalation_codes:
        detail["reason_codes"] = list(vote.escalation_codes)
    if vote.winner is not None:
        detail["verdict"] = vote.winner.verdict
        detail["reasoning"] = vote.winner.reasoning
        detail["evidence"] = [
            {"quote": q, "anchor": a}
            for q, a in zip(vote.winner.quotes or [], vote.winner.anchors or [], strict=True)
        ]
    else:
        detail["reason"] = (
            vote.escalation_reason or "The self-consistency vote reached no majority."
        )
        if vote.unverified_quotes:
            detail["unverified_evidence"] = vote.unverified_quotes
    return detail


@dataclass(frozen=True)
class VotedCriterion:
    """One criterion's complete voting outcome, before persistence — the
    reusable core both the pipeline (persists via `_vote_batch`) and
    `tools/golden_harness.py` (V-025, never persists — golden excerpts
    aren't real check_run rows) build on, so the harness grades through
    the EXACT SAME production code path, never a reimplementation."""

    criterion: Any
    vote: VoteResult
    outcome: ResultOutcome
    detail: dict[str, Any]


class SemanticPartialUnavailable(ApiDownError):
    """Unpublished criterion proposals awaiting the pipeline's owned boundary."""

    def __init__(self, results: list[VotedCriterion]):
        super().__init__("A semantic cohort retained incomplete API assessments")
        self.results = results


async def vote_batch(
    batch: SemanticBatch,
    batch_criteria: list[Any],
    llm: LLMClient,
    settings: Settings,
    anchor_kind: str,
    *,
    check_run_id: int | None = None,
    prompt_version: str = PROMPT_VERSION,
) -> list[VotedCriterion]:
    """Grades every criterion in a batch with V-022's N=2+tie-break voting
    and V-023's escalation gate — no DB writes, no `check_run_id` required
    (`None` is a valid, harness-only value; it only ever rides along in
    LLM-call audit rows and cache keys, never a persisted foreign key
    here).

    BUG-176/BUG-155's `claimed_quotes` (below) is a fresh, empty set on
    every call and never needs to survive a restart: this function
    returns nothing to the caller until every criterion in the batch is
    voted, and `_vote_batch` doesn't persist a single row until THIS
    whole call returns -- a `QuotaExhaustedError` anywhere inside (the
    batch call, a retry, a tie-break) propagates out before any of this
    batch's criteria are written, so a resumed run always re-grades the
    ENTIRE topical cohort fresh (backend review, traced live: the
    resumability test's own fixture puts its two semantic criteria in
    DIFFERENT batches precisely so a quota cut lands on a batch boundary,
    never mid-batch). If a future change ever persists criteria
    incrementally WITHIN one batch, this invariant would need
    re-examining before claimed_quotes could safely stay ephemeral."""
    # API availability failures return attributed, unassessed records; quota
    # still propagates before this cohort is persisted, as documented above.
    # Each pass reads the SAME text under a genuinely different stance
    # (V-054/D-017). Before this, both passes were the same model, same
    # prompt, at temperature 0 — a repeated near-deterministic sample, so
    # their agreement carried almost no information even though that
    # agreement IS the confidence signal (D-006).
    limitation = context_limitation(batch, settings)
    if limitation is not None:
        return [
            VotedCriterion(
                c,
                VoteResult(None, 0, [], None, limitation["reason"]),
                ResultOutcome.escalated,
                limitation,
            )
            for c in batch_criteria
        ]
    pass_1 = await grade_batch_verdicts(
        batch,
        batch_criteria,
        llm,
        check_run_id,
        anchor_kind,
        consistency_pass=PASS_1,
        prompt_version=prompt_version,
        annotator_stance=_stance(ROLE_PASS_1, prompt_version),
    )
    pass_2 = (
        {
            key: replace(
                g,
                failure_phase=f"{PASS_2}:not_attempted",
                request_attempted=False,
                escalation_reason="The second grading pass was not attempted because the first "
                "pass was unavailable. No rating was assigned.",
            )
            for key, g in pass_1.items()
        }
        if all(g.failure_outcome is not None for g in pass_1.values())
        else await grade_batch_verdicts(
            batch,
            batch_criteria,
            llm,
            check_run_id,
            anchor_kind,
            consistency_pass=PASS_2,
            prompt_version=prompt_version,
            annotator_stance=_stance(ROLE_PASS_2, prompt_version),
        )
    )
    shadow_detail = shadow_signals_as_detail(compute_shadow_signals(batch.context_text, settings))
    # BUG-045: computed once per batch (regex, no LLM call, no quota cost),
    # not per criterion -- every criterion in a batch shares the same
    # context_text, so one match poisons the whole batch's vote the same
    # way.
    injection_signal = detect_injection_signal(batch.context_text)
    source = suggestion_source(batch)

    voted: list[VotedCriterion] = []
    # BUG-176/BUG-155: spans every criterion in this batch AND every pass/
    # tie-break that graded them -- pass_1 and pass_2 are each internally
    # clean on their own (grade_batch_verdicts' own within-pass guard),
    # but nothing before this compared the WINNING evidence across
    # criteria once voting mixes passes together (backend review finding,
    # live-reproduced: pass_1's winner for criterion A and pass_2's winner
    # for criterion B could still be the identical borrowed quote).
    claimed_quotes: set[str] = set()
    for criterion in batch_criteria:
        vote = await _vote_for_criterion(
            criterion,
            batch,
            llm,
            check_run_id,
            anchor_kind,
            pass_1[criterion.id],
            pass_2[criterion.id],
            prompt_version=prompt_version,
            skip_tie_break=injection_signal.suspected,
            claimed_quotes=claimed_quotes,
        )
        if vote.winner is not None and vote.winner.quotes:
            claimed_quotes.update(_normalize(q) for q in vote.winner.quotes)
        outcome, score = gate_vote(
            vote.majority_verdict, vote.agreement, settings, criterion=criterion
        )
        if vote.failure_outcome is not None:
            outcome, score = vote.failure_outcome, None
        detail = _vote_detail(batch, vote, shadow_detail)
        # The suggestion comes from the same pass as the stored reasoning and
        # evidence: the winner. On a poisoned batch the advice may have been
        # steered as well, and the instructor is already told to read the
        # criterion directly, so none is stored.
        suggestion = (
            stored_suggestion(criterion, vote.winner.verdict, vote.winner.suggestion, source)
            if vote.winner is not None and not injection_signal.suspected
            else None
        )
        if suggestion is not None:
            detail["ai_suggestion"] = suggestion
        if vote.failure_outcome is not None:
            detail["grading_pass_proposals"] = [
                {
                    "pass": label,
                    "proposed_verdict": g.verdict,
                    "proposed_reasoning": g.reasoning,
                    "evidence": [
                        {"quote": q, "anchor": a}
                        for q, a in zip(g.quotes or [], g.anchors or [], strict=True)
                    ]
                    if g.anchors is not None
                    else [],
                    "unverified_evidence": g.quotes if g.anchors is None else [],
                    "failure_phase": g.failure_phase,
                    "request_attempted": g.request_attempted,
                }
                for label, g in ((PASS_1, pass_1[criterion.id]), (PASS_2, pass_2[criterion.id]))
            ]
        if batch.source_coverage is not None:
            detail["source_coverage"] = batch.source_coverage
        if vote.majority_verdict is not None:
            # V-069: `gate_vote` already confirmed this verdict decides
            # something -- re-deriving it here (rather than having
            # `gate_vote` return it) keeps `gate_vote`'s own return shape
            # unchanged for every existing caller (see its docstring).
            verdict_outcome, _verdict_score, level = outcome_and_score(
                criterion, vote.majority_verdict
            )
            if outcome == ResultOutcome.passed and level is not None:
                detail["level"] = level.as_detail()
            elif verdict_outcome == ResultOutcome.escalated and "reason" not in detail:
                # backend review finding, live-reproduced: BOTH passes can
                # agree (agreement 1.0, a real `vote.winner`) on a verdict
                # string that still doesn't name any of THIS criterion's own
                # levels (a model that answers "Good" instead of the exact
                # required level name) -- `_vote_detail`'s "has a winner"
                # branch never sets `detail["reason"]`, so this landed in
                # the panel as an unexplained "Agreement N/N," reading as
                # confidence when the AI hasn't actually decided anything
                # this criterion's own scale can score -- the identical
                # overreliance trap BUG-045 closed for prompt injection,
                # reopened here. Same message `semantic.py`'s single-pass
                # path already uses for this exact case.
                detail["reason"] = (
                    f"The grading response used an unrecognized verdict "
                    f"({vote.majority_verdict!r}) for this criterion's own scale."
                )
                # BUG-170: `detail["verdict"]` (set above by `_vote_detail`,
                # kept -- not deleted -- so the panel can still honestly
                # report that the passes agreed) is the exact string this
                # branch just declared unrecognized. `resolve_escalation`'s
                # `accept_majority` path re-runs `outcome_and_score` on it
                # and always 409s ("no longer matches this criterion's
                # scale"), so offering it as an acceptable choice is a
                # guaranteed-to-fail affordance, not a risky one. Flagged
                # here rather than omitting `verdict` outright (semantic.py's
                # single-pass path's own approach) because THIS path's
                # verdict is still real, checkable information -- both
                # passes really did agree on something, just not a name this
                # criterion's scale defines -- and the panel's "N of M passes
                # agreed" line depends on `ai_majority_verdict` staying set.
                detail["verdict_unrecognized"] = True
        if injection_signal.suspected:
            # Overrides the vote's own outcome regardless of what it
            # decided (including a "perfect agreement" auto-accept) --
            # that agreement is exactly what BUG-045 found cannot be
            # trusted once a batch matches this signal. The vote's own
            # verdict/reasoning/evidence, if any, are left in `detail`
            # untouched so the instructor can still see what the AI said;
            # only the outcome and the reason shown change.
            outcome, score = ResultOutcome.escalated, None
            detail["injection_suspected"] = True
            detail["injection_matched_pattern"] = injection_signal.matched_pattern_id
            detail["injection_matched_snippet"] = injection_signal.matched_snippet
            detail["reason"] = INJECTION_SUSPECTED_REASON
        if score is not None:
            detail["score"] = score
        voted.append(VotedCriterion(criterion, vote, outcome, detail))
    candidates = [
        (v.criterion, v.detail)
        for v in voted
        if v.outcome in (ResultOutcome.passed, ResultOutcome.failed)
        and v.detail.get("verdict")
        and not v.detail.get("injection_suspected")
    ]
    support = await check_support_available(batch, candidates, llm, check_run_id=check_run_id)
    decide = settings.grading_decision_policy == "decide"
    return [
        VotedCriterion(
            v.criterion,
            v.vote,
            *apply_support(
                v.outcome,
                v.detail,
                support[v.criterion.id],
                decide=decide,
                adverse=adverse_rating(v.criterion, v.outcome, v.detail),
                strict=locatable_subclaim(
                    v.criterion, v.detail, getattr(batch, "scope_patterns_file", None)
                ),
            ),
        )
        if v.criterion.id in support
        else v
        for v in voted
    ]


async def _vote_batch(
    session: AsyncSession,
    check_run_id: int,
    batch: SemanticBatch,
    batch_criteria: list[Any],
    llm: LLMClient,
    settings: Settings,
    anchor_kind: str,
    cancellation_boundary: Callable[[], Awaitable[None]] | None = None,
) -> list[CheckResult]:
    voted = await vote_batch(
        batch, batch_criteria, llm, settings, anchor_kind, check_run_id=check_run_id
    )
    if cancellation_boundary is not None and any(
        v.outcome == ResultOutcome.api_down for v in voted
    ):
        # Carry data without adding rows: the pipeline checks cancellation and
        # ownership before queueing proposals and its outage metadata together.
        raise SemanticPartialUnavailable(voted)
    return [await _persist(session, check_run_id, v.criterion, v.outcome, v.detail) for v in voted]


async def run_semantic_checks_with_consistency(
    session: AsyncSession,
    check_run_id: int,
    criteria: list[Any],
    extraction: ExtractionResult,
    llm: LLMClient,
    settings: Settings | None = None,
    cancellation_boundary: Callable[[], Awaitable[None]] | None = None,
) -> list[CheckResult]:
    """Entry point for the pipeline's semantic stage (V-018/machine.py):
    same batching as V2 (`build_semantic_batches`), but every criterion is
    graded by TWO independent passes + a conditional tie-break instead of
    one, and persisted with its agreement score (D-006) already gated
    through V-023's escalation threshold."""
    settings = settings or get_settings()
    if not criteria:
        return []
    limitation = source_limitation_detail(extraction)
    unread_pages: list[int] = []
    if limitation is not None:
        unread_pages = unread_page_scope(extraction, settings.analysis_unread_pages_max_ratio) or []
        if not unread_pages:
            return [
                await _persist(
                    session,
                    check_run_id,
                    criterion,
                    ResultOutcome.escalated,
                    {"basis": "source-quality", **limitation},
                )
                for criterion in criteria
            ]
    batches, missing = build_semantic_batches(
        criteria, extraction, settings=settings, unread_pages=unread_pages
    )
    results: list[CheckResult] = []
    for criterion, target in missing:
        # BUG-221: a title-match miss is not proof the section is genuinely
        # absent, only that the lookup couldn't find it (the same
        # false-negative class BUG-048 already fixed once, for references).
        # This is the REAL pipeline's own entry point (see this module's
        # own header docstring: `app.pipeline.machine` calls this, not
        # `semantic.run_semantic_checks` directly) -- it had an independent
        # copy of the exact bug already fixed in that other function, missed
        # in the first pass because the two "missing" loops never shared
        # code. Escalated instead of auto-failed, same as that fix.
        results.append(
            await _persist(
                session,
                check_run_id,
                criterion,
                ResultOutcome.escalated,
                {
                    "basis": "structural-alignment",
                    "reason": (
                        f"No section matching '{target}' was found in the manuscript's parsed "
                        "structure. This may mean the section is genuinely missing, or that it "
                        "exists under wording VERIDICAL doesn't yet recognize -- check the "
                        "manuscript directly before deciding."
                    ),
                },
            )
        )
        if cancellation_boundary is not None:
            await cancellation_boundary()
    for batch, batch_criteria in batches:
        limitation = context_limitation(batch, settings)
        if limitation is not None:
            results.extend(
                [
                    await _persist(session, check_run_id, c, ResultOutcome.escalated, limitation)
                    for c in batch_criteria
                ]
            )
            if cancellation_boundary is not None:
                await cancellation_boundary()
            continue
        results.extend(
            await _vote_batch(
                session,
                check_run_id,
                batch,
                batch_criteria,
                llm,
                settings,
                extraction.anchor_kind,
                cancellation_boundary,
            )
        )
        # One batch is the bounded LLM unit: both passes finish and every
        # returned result persists before this boundary. No later batch may
        # spend quota after a cancellation request has become visible.
        if cancellation_boundary is not None:
            await cancellation_boundary()
    return results
