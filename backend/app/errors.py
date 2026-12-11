"""Failure taxonomy (TESTING.md §5) as typed exceptions.

Services raise these; one handler (added with the first public router) maps
them to the HTTP error envelope. The five codes are distinct states and must
never be conflated with findings: an API being down is not an integrity
problem, N/A is not a pass, unverifiable is not fake.
"""

import os
import traceback
from typing import ClassVar


class VeridicalError(Exception):
    """Base class; `code` is the taxonomy code exposed to clients."""

    code: ClassVar[str] = "internal"


class ApiDownError(VeridicalError):
    """External service unreachable — retry later."""

    code = "api_down"


class QuotaExhaustedError(VeridicalError):
    """Daily/period quota spent — resume when it resets (D-001)."""

    code = "quota_exhausted"


class FileMalformedError(VeridicalError):
    """The uploaded file can't be read — user-fixable."""

    code = "file_malformed"


class NotApplicableError(VeridicalError):
    """Check doesn't apply to this document — reported as N/A, never as a pass."""

    code = "not_applicable"


class FileTooLargeError(VeridicalError):
    """Upload exceeds the configured limit — rejected early, user-fixable."""

    code = "too_large"


class UnverifiableError(VeridicalError):
    """Source can't be checked — manual review, NOT an accusation."""

    code = "unverifiable"


class UnauthenticatedError(VeridicalError):
    """No valid session (F9.1) — the route guard's one taxonomy code;
    the message is always generic (no user enumeration)."""

    code = "unauthenticated"


class ForbiddenError(VeridicalError):
    """Signed in, but this account's role may not use the route: a panelist
    asking for an instructor screen, or the reverse. Distinct from
    `unauthenticated` so the client does not send them to sign in again."""

    code = "forbidden"


class InviteInvalidError(VeridicalError):
    """An invite link that cannot be used. Unknown, spent, withdrawn and
    expired links all raise this with the same message, so the answer says
    nothing about which links exist."""

    code = "invite_invalid"


class NotFoundError(VeridicalError):
    """The requested resource (rubric, manuscript, ...) doesn't exist —
    user-fixable (bad id, stale link), never a generic 500."""

    code = "not_found"


class ConflictError(VeridicalError):
    """The action can't complete because of existing dependent state
    (e.g. deleting/editing a rubric version that has reports pinned to
    it) — history is immutable (F2.4); the fix is a new version, not a
    mutation."""

    code = "conflict"


class EmailInUseError(ConflictError):
    """Another account already signs in with this address."""

    code = "email_in_use"


class RubricLockedError(ConflictError):
    """A format version a check is pinned to, or one in its version history,
    cannot change; corrections go into a new version (F2.4)."""

    code = "rubric_locked"


class RubricSelectionError(VeridicalError):
    """The rubrics chosen for one check cannot be used together as sent: the
    same rubric twice, or more rubrics than one check may apply (V-099)."""

    code = "invalid_rubric_selection"

    def __init__(self, message: str, *, reason: str, rubric_ids: list[int]) -> None:
        super().__init__(message)
        self.details = {"reason": reason, "rubric_ids": rubric_ids}


class InvalidPassMarkError(VeridicalError):
    """A rubric pass mark that cannot be stored exactly as entered (V-099)."""

    code = "invalid_pass_mark"


class InvalidProgramSelectionError(VeridicalError):
    """More programs chosen for one format or set than a single item may carry."""

    code = "invalid_program_selection"


class RubricChangedError(ConflictError):
    """The format changed since the client loaded it (another tab saved)."""

    code = "rubric_changed"


class UnresolvedRubricIssuesError(ConflictError):
    """Activation waits until every parse issue is resolved or acknowledged
    by the instructor (BUG-566: escalate, never activate a guess)."""

    code = "unresolved_rubric_issues"

    def __init__(self, message: str, open_issue_ids: list[int], *, revision: int) -> None:
        super().__init__(message)
        self.details = {"open_issue_ids": open_issue_ids, "revision": revision}


class AcknowledgementNoteRequiredError(VeridicalError):
    """Keeping a wording that could not be traced to the document needs the
    instructor's reason in a note; `details.issue_ids` names the issues."""

    code = "acknowledgement_note_required"

    def __init__(self, message: str, issue_ids: list[int]) -> None:
        super().__init__(message)
        self.details = {"issue_ids": issue_ids}


class AcknowledgementReasonMismatchError(VeridicalError):
    """A keep reason that does not fit the item it was given for, such as
    "compared_whole_format" on a level; `details.issue_ids` names them."""

    code = "acknowledgement_reason_mismatch"

    def __init__(self, message: str, issue_ids: list[int]) -> None:
        super().__init__(message)
        self.details = {"issue_ids": issue_ids}


class GoneError(VeridicalError):
    """A known resource that once existed is no longer available, such as
    a revoked/expired share link or a purged/missing stored source. Distinct
    from `not_found`, which means the requested resource does not exist or
    the caller is not authorized to know whether it exists."""

    code = "gone"


class SavedGroupChangedError(ConflictError):
    """The selected saved record changed; its displayed facts need fresh review."""

    code = "saved_group_changed"


class GroupAssignmentChangedError(ConflictError):
    """The manuscript now has a different assignment; review that assignment."""

    code = "group_assignment_changed"


class InvalidApiKeyError(VeridicalError):
    """V-052: an instructor-pasted Gemini API key failed a real validation
    probe — user-fixable (wrong/revoked key, typo), never a generic 500."""

    code = "invalid_api_key"


class RuntimeApiKeyRejectedError(InvalidApiKeyError):
    """An AI request received the transport's classified authentication rejection.

    Save-time validation uses the base type for other probe failures as well.
    """


class RateLimitedError(VeridicalError):
    """Too many requests in the configured window (BUG-004/D-020) — resume
    once the window resets; distinct from `unauthenticated` because the
    caller IS who they say they are, just going too fast."""

    code = "rate_limited"


class DocumentPreparationBusyError(VeridicalError):
    """Preparation admission rejected this attempt before durable work."""

    code = "document_preparation_busy"


class FormatAIConfigurationError(VeridicalError):
    """Format client resolution refused this attempt before creation started."""

    code = "ai_not_configured"

    def __str__(self):
        return (
            "AI format parsing could not start because no usable AI configuration was available. "
            "No format draft was created by this attempt. Review your AI settings or contact "
            "the deployment administrator, then try again."
        )


class ActorContextChangedError(VeridicalError):
    code = "actor_context_changed"


class StatCorrectionInvalidError(VeridicalError):
    """A corrected statistic the instructor entered cannot be used (not a
    finite number, outside its range, or nothing changed); `details.fields`
    names each rejected value and why. Nothing was saved."""

    code = "stat_correction_invalid"

    def __init__(self, message: str, fields: list[dict[str, str]]) -> None:
        super().__init__(message)
        self.details = {"fields": fields}


class StatCorrectionUnavailableError(ConflictError):
    """This finding has no values that can be corrected and rechecked."""

    code = "stat_correction_unavailable"


class ReportExportUnavailableError(VeridicalError):
    """Saved text cannot be rendered faithfully; the assessment is unaffected."""

    code = "report_export_unavailable"

    def __str__(self):
        return (
            "PDF export stopped because some characters could not be displayed. "
            "The report remains available in VERIDICAL."
        )


class CommentInvalidError(VeridicalError):
    """A comment that cannot be saved as sent: empty or too long, a place
    that is not in this manuscript, or an anchor of the wrong kind for its
    file. `details.field` names the part to fix. Nothing was saved."""

    code = "comment_invalid"

    def __init__(self, message: str, field: str) -> None:
        super().__init__(message)
        self.details = {"field": field}


class CommentLimitError(VeridicalError):
    """This account already has the most comments allowed on one check."""

    code = "comment_limit_reached"


class PanelAssignmentInvalidError(VeridicalError):
    """A panel list that cannot be saved as sent: a switched-off panelist
    being added, or more panelists than one group may have. Nothing was
    saved; `details.panelist_ids` names the accounts concerned."""

    code = "panel_assignment_invalid"

    def __init__(self, message: str, *, reason: str, panelist_ids: list[int]) -> None:
        super().__init__(message)
        self.details = {"reason": reason, "panelist_ids": panelist_ids}


class PanelEntryInvalidError(VeridicalError):
    """A score sheet row that cannot be saved as sent: a level the criterion
    does not have, or a changed level without a reason. `details.field`
    names the part to fix. Nothing was saved."""

    code = "panel_entry_invalid"

    def __init__(self, message: str, field: str) -> None:
        super().__init__(message)
        self.details = {"field": field}


class PanelSheetIncompleteError(VeridicalError):
    """Submitting waits until the panelist has confirmed every row.
    `details.criterion_ids` lists every row not confirmed yet, split into
    rows with no level (`empty_criterion_ids`) and pre-filled suggestions
    not confirmed yet (`unconfirmed_criterion_ids`)."""

    code = "panel_sheet_incomplete"

    def __init__(
        self,
        message: str,
        criterion_ids: list[int],
        *,
        empty_criterion_ids: list[int],
        unconfirmed_criterion_ids: list[int],
    ) -> None:
        super().__init__(message)
        self.details = {
            "criterion_ids": criterion_ids,
            "empty_criterion_ids": empty_criterion_ids,
            "unconfirmed_criterion_ids": unconfirmed_criterion_ids,
        }


class PanelSheetChangedError(ConflictError):
    """The sheet changed since the client loaded it (another tab, or the
    instructor reopened it). `details.revision` is the current one."""

    code = "panel_sheet_changed"

    def __init__(self, message: str, revision: int) -> None:
        super().__init__(message)
        self.details = {"revision": revision}


class PanelSheetSubmittedError(ConflictError):
    """A submitted sheet does not change until the instructor reopens it."""

    code = "panel_sheet_submitted"


class PanelResultRecordedError(ConflictError):
    """The chair has recorded this group's result for the check. Sheets and
    findings stay as they were until the chair reopens it."""

    code = "panel_result_recorded"


class PanelChairSheetRequiredError(ConflictError):
    """The chair records the result only after submitting their own sheet."""

    code = "panel_chair_sheet_required"


class SourceReadUnavailableError(VeridicalError):
    """An authorized local source read failed; no assessment was changed."""

    code = "source_read_unavailable"


class StudentOutcomesInvalidError(VeridicalError):
    """A Student Outcome list (typed in or imported) that cannot be saved as
    sent. `details.errors` lists every problem found, one object each with
    `row` (1-based; the file line for a CSV, the item for JSON; null for a
    problem with the whole file), `field` and `message`. Nothing was saved."""

    code = "invalid_student_outcomes"

    def __init__(self, message: str, errors: list[dict]) -> None:
        super().__init__(message)
        self.details = {"errors": errors}


class StudentOutcomeImportFormatError(VeridicalError):
    """An import that is neither CSV nor JSON. Nothing was read."""

    code = "unsupported_import_format"


class StudentOutcomeInUseError(ConflictError):
    """Removing these outcomes would remove criterion tags. Sent again with
    `force=true`, the tags are removed and the answer says how many.
    `details` names the outcomes and the number of tags."""

    code = "student_outcome_in_use"

    def __init__(self, message: str, *, outcome_ids: list[int], tag_count: int) -> None:
        super().__init__(message)
        self.details = {"outcome_ids": outcome_ids, "tag_count": tag_count}


class OutcomeTagsAfterDecisionError(ConflictError):
    """Replacing a check's copy of its Student Outcome tags after its final
    decision was recorded needs `confirm_after_decision`. Nothing changed."""

    code = "outcome_tags_after_decision"


class OutcomeProgramConflictError(ConflictError):
    """A program change that would leave criteria tagged with outcomes from a
    set tied to another program. `details.conflicts` lists each tag as
    `{criterion_id, outcome_id, so_set_id}`. Nothing changed."""

    code = "outcome_program_conflict"

    def __init__(self, message: str, conflicts: list[dict]) -> None:
        super().__init__(message)
        self.details = {"conflicts": conflicts}


class InvalidOutcomeTagsError(VeridicalError):
    """Criterion tags that cannot be saved: an outcome that is not in one of
    the caller's sets (unknown and someone else's read the same), or one
    from a set tied to a different program than the format. Nothing was
    saved. `details` names the outcome ids and the reason."""

    code = "invalid_outcome_tags"

    def __init__(self, message: str, *, outcome_ids: list[int], reason: str) -> None:
        super().__init__(message)
        self.details = {"outcome_ids": outcome_ids, "reason": reason}


# HTTP mapping for the one exception handler (main.py). Codes absent here
# are result STATES (not_applicable, unverifiable) that must never be
# raised to HTTP; if one ever is, the handler still answers with the
# structured envelope (and 500 signals the programming error it is).
HTTP_STATUS: dict[str, int] = {
    "file_malformed": 422,
    "too_large": 413,
    "quota_exhausted": 429,
    "api_down": 502,
    "unauthenticated": 401,
    "forbidden": 403,
    "invite_invalid": 410,
    "email_in_use": 409,
    "not_found": 404,
    "conflict": 409,
    "rubric_locked": 409,
    "rubric_changed": 409,
    "invalid_rubric_selection": 422,
    "invalid_pass_mark": 422,
    "invalid_program_selection": 422,
    "unresolved_rubric_issues": 409,
    "acknowledgement_note_required": 422,
    "acknowledgement_reason_mismatch": 422,
    "saved_group_changed": 409,
    "group_assignment_changed": 409,
    "gone": 410,
    "rate_limited": 429,
    "document_preparation_busy": 503,
    "ai_not_configured": 503,
    "actor_context_changed": 409,
    "invalid_api_key": 422,
    "report_export_unavailable": 422,
    "stat_correction_invalid": 422,
    "stat_correction_unavailable": 409,
    "source_read_unavailable": 503,
    "comment_invalid": 422,
    "comment_limit_reached": 409,
    "invalid_student_outcomes": 422,
    "unsupported_import_format": 415,
    "student_outcome_in_use": 409,
    "outcome_tags_after_decision": 409,
    "outcome_program_conflict": 409,
    "invalid_outcome_tags": 422,
    "panel_assignment_invalid": 422,
    "panel_entry_invalid": 422,
    "panel_sheet_incomplete": 422,
    "panel_sheet_changed": 409,
    "panel_sheet_submitted": 409,
    "panel_result_recorded": 409,
    "panel_chair_sheet_required": 409,
    # A rubric-decomposition parse that failed schema validation (V-010) —
    # user-actionable (re-review/re-upload); V-011 wraps this in a retry
    # loop so it only ever reaches HTTP after repeated failure.
    "parse_failed": 422,
}


_APP_DIR = os.path.dirname(os.path.abspath(__file__))


def failure_summary(exc: BaseException) -> str:
    """Name a failure for the operator log without its message.

    A message can quote manuscript text, so this gives only the exception
    class and the innermost frame of our own code, in the form
    "InterfaceError at app/report/service.py:<line> (get_report_export_data)".
    """
    frames = traceback.StackSummary.extract(
        traceback.walk_tb(exc.__traceback__), lookup_lines=False
    )
    ours = [
        frame for frame in frames if os.path.abspath(frame.filename).startswith(_APP_DIR + os.sep)
    ]
    if not ours:
        return type(exc).__name__
    frame = ours[-1]
    path = os.path.relpath(os.path.abspath(frame.filename), os.path.dirname(_APP_DIR))
    return f"{type(exc).__name__} at {path.replace(os.sep, '/')}:{frame.lineno} ({frame.name})"
