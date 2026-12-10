"""The routes an instructor no longer uses to judge (D-043).

The panel judges and the chair records the result; the instructor sets the
work up and reads all of it. These routes stay in place, so a client still
on an old screen gets a plain answer instead of a missing page, and
everything they read from stays readable. The services behind them are kept:
the panel's own routes call them.

This is a dependency, so it answers before the request body is read: whoever
is signed in as an instructor is told so whatever they sent, and nothing is
changed. (Panelist accounts never reach these routes: the instructor guard
turns them away first.)
"""

from typing import Annotated

from fastapi import Depends

from app.auth.dependencies import get_current_instructor
from app.errors import ForbiddenError
from app.models.instructor import Instructor
from app.panel.wording import panel_wording


async def refuse_instructor_judgment(
    _instructor: Annotated[Instructor, Depends(get_current_instructor)],
) -> None:
    raise ForbiddenError(panel_wording()["instructor_judgment_refused"])
