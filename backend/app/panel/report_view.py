"""The panelist's copy of a report, cut from the share link's projection
(V-103). See the comment above `PanelistReportOut` in `sheet_schemas.py`
for what is withheld and when.

Every field is named here on purpose, so a field added to the share
payload later is not shown to panelists until someone chooses it.
"""

from app.panel.sheet_schemas import (
    PanelistCriterionOut,
    PanelistFlagOut,
    PanelistLevelledPointsOut,
    PanelistLevelOut,
    PanelistReportViewOut,
    PanelistSectionOut,
)
from app.report.schemas import FlagSummaryOut, PublicCriterionResultOut, PublicReportOut


def _for_panelist(record):
    """An instructor's earlier decision shows who, what and when, not the
    note the instructor wrote."""
    if record is not None and record.recorded_by_role == "instructor":
        return record.model_copy(update={"note": None})
    return record


def _row(row: PublicCriterionResultOut, submitted: bool) -> PanelistCriterionOut:
    recorded = {}
    if submitted:
        recorded = {
            "outcome": row.outcome,
            "level": PanelistLevelOut(**row.level.model_dump()) if row.level else None,
            "resolved": row.resolved,
            # Present only for a grade the instructor did not set, so before
            # submit their presence alone would tell which rows were re-graded.
            "decision_basis": row.decision_basis,
            "support_caution": row.support_caution,
            "support_caution_scope": row.support_caution_scope,
            "support_check_incomplete": row.support_check_incomplete,
            "later_note": row.later_note,
            "agreeing_passes": row.agreeing_passes,
            "grading_passes": row.grading_passes,
        }
    return PanelistCriterionOut(
        criterion_id=row.criterion_id,
        text=row.text,
        type=row.type,
        weight_importance=row.weight_importance,
        kind=row.kind,
        basis=row.basis,
        anchor=row.anchor,
        reasoning=row.reasoning,
        reason=row.reason,
        evidence=row.evidence,
        rule_facts=row.rule_facts,
        rule_scope_unconfirmed=row.rule_scope_unconfirmed,
        **recorded,
    )


def panelist_report_view(public: PublicReportOut, submitted: bool) -> PanelistReportViewOut:
    sections = []
    for section in public.rubric_sections:
        recorded = {}
        if submitted:
            recorded = {
                "achieved_points": section.achieved_points,
                "suggested_points": section.suggested_points,
                "suggestion_label": section.suggestion_label,
                "rating_basis": section.rating_basis,
                "rating_basis_label": section.rating_basis_label,
                "panel_points": section.panel_points,
                "panel_max_points": section.panel_max_points,
                "panel_sheets": section.panel_sheets,
                "panel_assigned": section.panel_assigned,
                "panel_state": section.panel_state,
                "meets_pass_mark": section.meets_pass_mark,
                "n_decided": section.n_decided,
            }
        sections.append(
            PanelistSectionOut(
                title=section.title,
                kind=section.kind,
                position=section.position,
                counts_toward_readiness=section.counts_toward_readiness,
                max_points=section.max_points,
                pass_mark=section.pass_mark,
                n_levelled=section.n_levelled,
                pending_presentation_points=section.pending_presentation_points,
                n_presentation_criteria=section.n_presentation_criteria,
                is_current=section.is_current,
                needs_review=section.needs_review,
                criteria=[_row(row, submitted) for row in section.criteria],
                **recorded,
            )
        )
    recorded = {}
    if submitted:
        rating = public.levelled_rating
        recorded = {
            "status": public.status,
            "reason": public.reason,
            "unresolved_high_flag_count": public.unresolved_high_flag_count,
            "result": _for_panelist(public.result_record),
            "panel_assigned": public.panel_assigned,
            "panel_submitted": public.panel_submitted,
            "system_reading_note": public.system_reading_note,
            "levelled_rating": PanelistLevelledPointsOut(
                achieved_points=rating.achieved_points,
                max_points=rating.max_points,
                n_decided=rating.n_decided,
                n_levelled=rating.n_levelled,
            )
            if rating is not None
            else None,
        }
    return PanelistReportViewOut(
        check_run_id=public.check_run_id,
        assessment_revision=public.assessment_revision,
        subject=public.subject,
        integrity_modules=public.integrity_modules,
        manuscript_group_label=public.manuscript_group_label,
        manuscript_original_filename=public.manuscript_original_filename,
        rubric_title=public.rubric_title,
        llm_mode=public.llm_mode,
        rubric_is_current=public.rubric_is_current,
        rubric_needs_review=public.rubric_needs_review,
        rubric_parse_issues=public.rubric_parse_issues,
        readiness_basis=public.readiness_basis,
        originality_scope=public.originality_scope,
        statistical_check_scope=public.statistical_check_scope,
        assessment_incomplete=public.assessment_incomplete,
        integrity_coverage=public.integrity_coverage,
        historical_citation_title_unverified=public.historical_citation_title_unverified,
        historical_native_math_unverified=public.historical_native_math_unverified,
        semantic_support_unverified=public.semantic_support_unverified,
        results=[_row(row, submitted) for row in public.results],
        rubric_sections=sections,
        **recorded,
    )


def panelist_flag(flag: FlagSummaryOut, submitted: bool) -> PanelistFlagOut:
    recorded = {}
    if submitted:
        recorded = {
            "affects_readiness": flag.affects_readiness,
            "readiness_exclusion_reason": flag.readiness_exclusion_reason,
        }
    return PanelistFlagOut(
        id=flag.id,
        check_kind=flag.check_kind,
        severity=flag.severity,
        criterion_text=flag.criterion_text,
        evidence_excerpt=flag.evidence_excerpt,
        page_anchor=flag.page_anchor,
        is_passage_level=flag.is_passage_level,
        first_upload_context=flag.first_upload_context,
        problem_kind=flag.problem_kind,
        cited_text=flag.cited_text,
        cited_authors=flag.cited_authors,
        cited_year=flag.cited_year,
        citation_metadata_review_warning=flag.citation_metadata_review_warning,
        matched_ref=flag.matched_ref,
        matched_refs=flag.matched_refs,
        # The finding's shared state is the panel's own, so it is shown from
        # the start (D-043).
        overridden=flag.overridden,
        finding_confirmed=flag.finding_confirmed,
        confirmed_citation_source=flag.confirmed_citation_source,
        **recorded,
    )
