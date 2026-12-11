"""SQLAlchemy models — DB shape only, no business logic (CODING.md §2).

Importing this package registers every table on Base.metadata; Alembic's
env.py relies on that for autogenerate diffs.
"""

from app.models.account_invite import AccountInvite
from app.models.audit import AuditLog
from app.models.base import Base
from app.models.citation import Citation
from app.models.citation_cache import CitationCache
from app.models.comment import ManuscriptComment
from app.models.group import Group, GroupMember, Program
from app.models.instructor import Instructor
from app.models.library import LibraryEntry
from app.models.llm import LLMQuotaCounter, LLMResponseCache
from app.models.manuscript import Manuscript, ManuscriptArchive, ManuscriptChapterArchive
from app.models.panel import PanelAssignment, PanelSheet, PanelSheetEntry
from app.models.rubric import Criterion, Rubric, rubric_program
from app.models.run import (
    CheckResult,
    CheckRun,
    CheckRunRubric,
    Flag,
    FlagStatCorrection,
    ReadinessReport,
)
from app.models.session import Session
from app.models.share import ShareLink
from app.models.student_outcome import (
    CheckRunOutcomeTag,
    SoSet,
    StudentOutcome,
    criterion_student_outcome,
    so_set_program,
)
from app.models.upload_attempt import UploadAttempt

__all__ = [
    "AccountInvite",
    "AuditLog",
    "Base",
    "Citation",
    "CitationCache",
    "CheckResult",
    "CheckRun",
    "CheckRunRubric",
    "Criterion",
    "Flag",
    "FlagStatCorrection",
    "Group",
    "GroupMember",
    "Instructor",
    "LibraryEntry",
    "LLMQuotaCounter",
    "LLMResponseCache",
    "Manuscript",
    "ManuscriptArchive",
    "ManuscriptChapterArchive",
    "ManuscriptComment",
    "PanelAssignment",
    "PanelSheet",
    "PanelSheetEntry",
    "Program",
    "ReadinessReport",
    "Rubric",
    "ShareLink",
    "CheckRunOutcomeTag",
    "SoSet",
    "StudentOutcome",
    "criterion_student_outcome",
    "rubric_program",
    "so_set_program",
    "Session",
    "UploadAttempt",
]
