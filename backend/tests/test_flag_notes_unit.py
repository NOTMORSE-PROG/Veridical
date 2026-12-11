"""Notes on a finding: blank ones are refused, and a share link never carries them."""

from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.flags.schemas import AnnotateFlagIn
from app.share.schemas import PublicFindingDetailOut
from app.share.service import public_detail_of


@pytest.mark.parametrize("text", ["", "   ", "\n\t "])
def test_a_blank_note_is_refused(text):
    with pytest.raises(ValidationError):
        AnnotateFlagIn(annotation=text)


def test_a_note_is_kept_as_typed():
    assert AnnotateFlagIn(annotation="Check page 3.").annotation == "Check page 3."


def test_a_share_link_detail_has_no_notes_or_authors():
    assert "notes" not in PublicFindingDetailOut.model_fields
    private = SimpleNamespace(
        id=1,
        ai_verdict_summary=None,
        ai_reasoning=None,
        agreement_pair=None,
        passage_pair=None,
        p_value_comparison=None,
        citation_metadata_comparison=None,
        citation_source_locator=None,
        citation_metadata_review_warning=None,
        notes=[SimpleNamespace(author_name="Ana Reyes", text="Check the table.")],
    )
    dumped = str(public_detail_of(private).model_dump())
    assert "Ana Reyes" not in dumped and "Check the table." not in dumped
