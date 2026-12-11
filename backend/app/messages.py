"""User-facing message templates — general system/ingest/parse errors that
don't belong to one specific check (BUG-079 correction: this is NOT the one
place all user-visible wording lives, despite what this docstring used to
claim — a real audit found ~18 more strings living as `*_WORDING` constants
in each check module, next to the logic that produces them, e.g.
`app/checks/citations/verify.py`'s `RETRACTED_WORDING`/
`UNVERIFIABLE_NOT_FOUND_WORDING`).

Charter rule 3: flags and errors describe possible problems and user-fixable
states, never accusations. The real, mechanically-enforced review surface
for that rule is `tools/check_dashes.py` (BUG-047, shipped) — an AST-parsed
pre-commit gate covering every string literal in `backend/app/**` and
`frontend/src/**`, docstrings/comments excluded, regardless of which file
it lives in. Physically consolidating every string into this one file was
the original (wrong) plan for achieving that; the gate makes location
irrelevant, so it was never finished and shouldn't be — see BUG-079's own
ticket for the full account of why this docstring was corrected instead.
"""

ROLE_FORBIDDEN = "This account does not have access to this page."

# Comments pinned to places on the manuscript (V-104).
COMMENT_NOT_FOUND = "This comment could not be found. It may have been deleted."
COMMENT_BODY_EMPTY = "Write a comment before saving."
COMMENT_BODY_TOO_LONG = "A comment can be up to {max_chars} characters. Shorten it and save again."
COMMENT_QUOTE_TOO_LONG = (
    "The selected text is longer than {max_chars} characters. Select a shorter passage."
)
COMMENT_CONTEXT_TOO_LONG = (
    "The text kept around the selection is longer than {max_chars} characters."
)
COMMENT_TOO_MANY_RECTS = (
    "The selected area has more than {max_rects} parts. Select a smaller passage."
)
COMMENT_PAGE_OUT_OF_RANGE = "Page {page} is not in this manuscript, which has {page_count} pages."
COMMENT_PARAGRAPH_NOT_FOUND = (
    "That paragraph is not in this manuscript. Reload the document and select it again."
)
COMMENT_PDF_ANCHOR_ON_DOCX = (
    "This manuscript is a Word file, which has no fixed pages. Pin the comment to a paragraph."
)
COMMENT_DOCX_ANCHOR_ON_PDF = "This manuscript is a PDF. Pin the comment to a place on a page."
COMMENT_SOURCE_PURGED = (
    "This manuscript's file was deleted, so new comments cannot be pinned to it. "
    "Existing comments are still shown."
)
COMMENT_LIMIT_REACHED = (
    "You already have {limit} comments on this check, the most allowed. "
    "Delete one you no longer need to add another."
)
COMMENT_NOTHING_TO_CHANGE = "Send a new comment text or a new place to change."
COMMENT_EDIT_NOT_AUTHOR = "Only the person who wrote a comment can change it."
COMMENT_DELETE_NOT_ALLOWED = (
    "Only the person who wrote a comment, or the instructor, can delete it."
)
INVITE_INVALID = "This link is no longer valid. Ask your instructor for a new one."
INVITE_RATE_LIMITED = "Too many attempts. Please try again in a few minutes."
ACCOUNT_EMAIL_IN_USE = (
    "Another account already uses this email address. Use a different address for this panelist."
)
PANELIST_NOT_FOUND = "This panelist could not be found."
PANELIST_NAME_INVALID = "Enter the panelist's name, up to {max_chars} characters."
PANELIST_EMAIL_INVALID = "Enter a full email address, such as name@school.edu."
PANELIST_DEACTIVATED_NO_INVITE = (
    "This panelist is deactivated. Reactivate the account before making a new link."
)

UNSUPPORTED_FILE_TYPE = "Unsupported file type '{suffix}'. Supported types: {supported}."

FILE_UNRECOGNIZED = (
    "VERIDICAL could not recognize this file as a supported document. "
    "Choose a document in one of these formats: {supported}."
)

EVALUATION_PLAN_UNAVAILABLE = (
    "This check's saved evaluation plan could not be read. Completed results are retained. "
    "Start a new check to evaluate the manuscript."
)

FILE_UNREADABLE = (
    "The file could not be read as a document. It may be corrupted or "
    "incomplete. Please re-export and upload it again."
)

MANUSCRIPT_SOURCE_MISSING = (
    "VERIDICAL could not find this manuscript's stored source file. "
    "It is not recorded as deliberately removed. Upload the manuscript "
    "again to create a new reviewable copy."
)

MANUSCRIPT_PREPARATION_FAILED = (
    "VERIDICAL could not finish preparing this manuscript. Try uploading it again."
)

UPLOAD_ACTOR_CONTEXT_CHANGED = (
    "Your signed-in account changed. Open the upload form again to continue."
)
DOCUMENT_PREPARATION_BUSY = (
    "VERIDICAL is busy preparing a document. This attempt did not add a document. Try again later."
)

DOCUMENT_PREPARATION_UNAVAILABLE = (
    "Document preparation is unavailable. This attempt did not add a document. Try again later."
)

FILE_ENCRYPTED = (
    "The file is password-protected, so its text cannot be read. Please upload an unlocked copy."
)

FILE_TOO_LARGE = (
    "The file is larger than the {limit_mb} MB upload limit. "
    "Please export a smaller copy (e.g. compress embedded images)."
)

DOCX_EXPANDS_TOO_LARGE = (
    "This document's internal content is much larger than its file size "
    "suggests and can't be safely processed. Please re-export a clean copy "
    "from Word."
)

PDF_TOO_MANY_PAGES = (
    "This PDF has {page_count} pages, more than the {limit} page limit. "
    "Please split it or upload a shorter version."
)

TOO_MANY_IMAGE_FRAGMENTS = (
    "This PDF contains {count:,} small image pieces, more than this server can prepare, "
    "so it cannot be checked as uploaded. A copy saved with its images flattened (for "
    "example, through Print to PDF) may work."
)

EXTRACTION_TIMED_OUT = (
    "This document took too long to process and could not be checked. "
    "Please try a shorter or simpler file."
)

UNEXPECTED_PIPELINE_ERROR = (
    "This check stopped because of an unexpected system error. Run it again. "
    "If the problem continues, contact the VERIDICAL team."
)

IMAGE_ONLY_NOTE = (
    "This document contains little or no selectable text (it may be a "
    "scanned copy). Checks that need the text will be limited."
)

# --- Library submissions (V-077, D-028) -------------------------------------

LIBRARY_ADDED = (
    "Added to the Library. Manuscripts checked from now on will be compared against "
    "it. Earlier reports are not updated."
)

LIBRARY_EXACT_DUPLICATE = "This exact file is already in your Library, so nothing new was added."

LIBRARY_EXACT_DUPLICATE_PROCESSING = (
    "This exact file is already being added to your Library, so nothing new was added."
)

LIBRARY_EXACT_DUPLICATE_WAITING = (
    "This exact file is already among your uploads waiting for a duplicate "
    "decision, so nothing new was added."
)

LIBRARY_EXACT_DUPLICATE_FAILED = (
    "VERIDICAL could not read this exact file before, so it was not stored again."
)

LIBRARY_REMOVED_WHILE_READING = (
    "This upload was removed before VERIDICAL finished reading it, so it was not added."
)

LIBRARY_STILL_READING = "VERIDICAL is still reading this file. Try again in a few minutes."

LIBRARY_STORAGE_FAILED = (
    "VERIDICAL could not store this file right now. Nothing was added. Try again."
)

LIBRARY_POSSIBLE_DUPLICATE = (
    "This file's text is very similar to a manuscript already in your Library "
    "(it may be the same manuscript in another file, or a revised version). It "
    "has not been added yet. Compare them, then choose Add anyway or Skip."
)

LIBRARY_NO_READABLE_TEXT = (
    "VERIDICAL could not find readable text in this file (it may be a scanned "
    "copy), so it cannot be compared against other manuscripts. It was not "
    "added to the Library."
)

LIBRARY_FILE_UNREADABLE = (
    "VERIDICAL could not read this file, so it was not added to the Library. "
    "Please re-export it and try again."
)

LIBRARY_NOT_AWAITING_DECISION = "This manuscript is not waiting for a duplicate decision."

LIBRARY_SOURCE_MISSING = (
    "VERIDICAL could not find this manuscript's stored text, so it cannot be "
    "added. Remove it and add the file again."
)

LIBRARY_UNKNOWN_PROGRAM = "No program named {program}."

# V-078: a stored file is read by a check while it runs, so it is never
# deleted underneath one. Recoverable: wait, or stop the check.
STORED_FILE_CHECK_RUNNING = (
    "A check is still running on this manuscript. Wait for it to finish, "
    "or stop it from its progress page, then delete the stored file."
)
STORED_FILE_PREPARATION_RUNNING = (
    "This upload's preparation is still running. Wait for it to finish "
    "before deleting the stored file."
)

# --- criterion routing (F3.1, V-015) ----------------------------------------

STRUCTURAL_RULE_UNIMPLEMENTED = (
    "No implemented structural rule matches this criterion yet, so it will "
    "be graded semantically instead."
)

CRITERION_TYPE_UNRECOGNIZED = (
    "This criterion's type could not be recognized, so it could not be "
    "checked automatically. It needs manual review."
)

# BUG-092: a real, defense-day requirement (e.g. bringing bound copies,
# answering questions live) that no reading of the manuscript could ever
# settle -- distinct from CRITERION_TYPE_UNRECOGNIZED, which is a defect
# (an unroutable type). This one is a correct, honest routing decision.
CRITERION_NOT_ASSESSABLE_FROM_DOCUMENT = (
    "VERIDICAL cannot check this from the document. It describes something "
    "you observe directly, such as a defense-day behavior or a physical "
    "requirement, not a property of the manuscript itself."
)

REFERENCE_LIST_UNASSESSABLE = (
    "VERIDICAL could not reliably assess the reference count or citation style from "
    "the available reference-list entries. Review the reference list manually."
)

# V-101: Student Outcome sets and criterion tags.
SO_SET_NOT_FOUND = "This Student Outcome set could not be found."
SO_IMPORT_DEFAULT_TITLE = "Imported Student Outcomes"
SO_OUTCOMES_INVALID = (
    "Some outcomes could not be saved. Correct the rows listed and try again. Nothing was saved."
)
SO_IMPORT_UNSUPPORTED = (
    "Only CSV and JSON files can be imported. Save the list as a .csv file with the "
    "columns code, title, description, or as a .json list of objects with those keys."
)
SO_IMPORT_TOO_LARGE = (
    "This file is larger than {max_bytes} bytes, the most an outcome import accepts. "
    "An outcome list is usually much smaller; check that this is the right file."
)
SO_OUTCOME_IN_USE = (
    "Removing these outcomes also removes {tag_count} criterion tags (a tag links one "
    "criterion to one outcome). Confirm to remove them anyway."
)
SO_REFRESH_AFTER_DECISION = (
    "The panel chair has already recorded the result for this check. Refreshing its Student "
    "Outcome tags changes what its report shows, and the report will say so. "
    "Confirm to refresh anyway."
)
SO_PROGRAM_CONFLICT = (
    "Some criteria are tagged with outcomes from a set for a different program. "
    "Remove those tags, or change the set's program, then try again. Nothing was changed."
)
SO_TAGS_UNKNOWN = (
    "Some outcomes chosen for these criteria are not in your Student Outcome sets. "
    "Reload the page and choose again. Nothing was saved."
)
SO_TAGS_PROGRAM_MISMATCH = (
    "Some outcomes chosen belong to a set for a different program than this format. "
    "Choose outcomes from a set for this program, or from a set with no program. "
    "Nothing was saved."
)

# Correcting a saved group's name or title (F1).
GROUP_EDIT_UNGROUPED = (
    "This record holds manuscripts that have no group yet. It has no name or title to change."
)
GROUP_NAME_RESERVED = '"{name}" is kept for manuscripts with no group. Choose another name.'
GROUP_NAME_TAKEN = 'You already have a group named "{name}". Choose another name.'
