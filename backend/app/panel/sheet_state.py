"""What state a score sheet is in, as everyone but its owner reads it.

Opening a sheet creates its row (so the suggestions can be shown pre-filled
and two tabs make one sheet), but a panelist who only looked at it has not
started: nothing they did is saved yet. That sheet reads as not started in the
Panel page, the home list and the progress counts, the same as one that was
never opened. Every saved change bumps the revision, so a draft at revision 0
is an opened-only sheet.
"""

from app.models.enums import PanelSheetStatus

NOT_STARTED = "not_started"


def sheet_state(status: PanelSheetStatus | None, revision: int | None) -> str:
    if status is None:
        return NOT_STARTED
    if status == PanelSheetStatus.draft and not revision:
        return NOT_STARTED
    return status.value


def has_started(sheet) -> bool:
    """True when the sheet exists and the panelist saved something on it (or
    it was submitted or reopened)."""
    return sheet is not None and sheet_state(sheet.status, sheet.revision) != NOT_STARTED
