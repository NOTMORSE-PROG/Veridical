// F8.10, screen4s: event producers establish origin; ownership does not.
// "shared": the instructor wrote these until the panel took over judging; now
// a panel member or the chair writes them too, so the entry's own actor
// fields say who, not the event name.
export type AuditEventOrigin = "instructor" | "automated" | "shared" | "unknown";

// Finding actions and the result record: an instructor's before the panel
// judged, a panel member's or the chair's since.
const SHARED_EVENTS: ReadonlySet<string> = new Set([
  "flag_overridden", "flag_annotated", "flag_finding_confirmed", "citation_source_confirmed",
  // A corrected statistic is typed by the person correcting it; when the
  // recheck reopens a finding it is still their correction that did it.
  "flag_values_corrected", "flag_reopened_by_correction", "flag_restored",
  "report_decided", "report_reopened",
]);
const INSTRUCTOR_EVENTS: ReadonlySet<string> = new Set([
  "escalation_resolved", "judgment_revised", "judgment_recorded",
  "manuscript_purged", "check_run_cancel_requested",
  "manuscript_ingestion_failure_dismissed", "library_entry_edited",
  "manuscript_group_selected", "rubric_issue_acknowledged",
  // Panel members are created, invited, revoked and deactivated only by
  // the instructor who owns them.
  "panelist_created", "panelist_deactivated", "panelist_reactivated",
  "panelist_invite_issued", "panelist_invite_revoked",
  // Student Outcome sets and tags change only through the instructor's own
  // edits, uploads or an explicit refresh of a check's copy of the tags.
  "so_set_created", "so_set_changed", "so_set_deleted", "so_tags_changed", "so_tag_snapshot_refreshed",
  // Who sits on a group's panel, and reopening a submitted sheet, are the
  // instructor's calls.
  "panel_assignment_changed", "panel_sheet_reopened", "panel_chair_changed",
  // Only the instructor renames their rubric or corrects a group's details.
  "rubric_renamed", "group_details_edited",
]);
const AUTOMATED_EVENTS: ReadonlySet<string> = new Set([
  "llm_call", "llm_cache_hit", "llm_call_failed", "llm_model_exhausted", "llm_transport_attempt",
  "criterion_routing", "rubric_parse_attempt", "verdict_computed", "check_run_cancelled",
  "manuscript_withdrawn_from_corpus", "internal_agreement_check_computed",
  "citation_integrity_check_computed", "statistical_forensics_check_computed",
  "originality_reuse_check_computed", "library_entry_added", "library_entry_failed",
  "library_entry_needs_decision", "internal_agreement_source_scope_recorded",
  "citation_integrity_source_scope_recorded", "statistical_forensics_source_scope_recorded",
  "originality_reuse_source_scope_recorded", "check_subject_recorded",
]);

export function auditEventOrigin(eventType: string): AuditEventOrigin {
  if (INSTRUCTOR_EVENTS.has(eventType)) return "instructor";
  if (SHARED_EVENTS.has(eventType)) return "shared";
  if (AUTOMATED_EVENTS.has(eventType)) return "automated";
  // Library removal has both instructor and maintenance producers. List
  // summaries carry no actor payload; unknown events are equally unproven.
  return "unknown";
}
