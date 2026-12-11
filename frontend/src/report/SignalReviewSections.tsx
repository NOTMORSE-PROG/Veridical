import { automaticGradeCaution, automaticGradeChip, automaticGradeLines, automaticGradePasses } from "../domain/automaticGrade";
import { AiSuggestionDisclosure } from "./AiSuggestion";
import { RecordedEvidencePage } from "./RecordedEvidencePage";
import { sharedFindingsIntro } from "./sharedModuleStatus";
import { IntegrityModuleNavigation, selectedIntegrityModule, type IntegrityKind } from "./IntegrityModules";
import { criterionAssessmentDetails } from "../domain/criterionAssessment";
import { GRADE_EVIDENCE_COPY, gradeEvidenceValue } from "../domain/gradeEvidence";
import { CriterionSourceCoverage } from "./CriterionSourceCoverage";
import { RuleFactsDetails } from "./RuleFactsDetails";
import { RuleScopeNotice } from "./RuleScopeNotice";
import { workspaceStepPath } from "./reviewStep";
import { recoverableReadError } from "./reportReadState";
import { reviewDeskDestination } from "../routing/reviewDeskReturn";
import { useContext, useEffect, useId, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { CITATION_HISTORY_TITLE } from "../domain/citationHistory";
import type {
  CriterionResultOut,
  FlagSummaryOut,
  OriginalityScope as OriginalityScopeValue,
  ResultRowCommon,
  StatisticalCheckScopeOut,
} from "../api/types";
import { useMe } from "../auth/useAuth";
import {
  FLAG_LIST_BATCH_COUNT,
  FLAG_LIST_INITIAL_COUNT,
} from "../config/ui";
import { isManuscriptQuote } from "../domain/evidenceDisplay";
import { CRITERION_EXCLUSION_COPY, recordedInstructorComment } from "../domain/criterionReview";
import { isOptionalComparisonLead } from "../domain/comparisonLeadIdentity";
import { useViewedFlagIds } from "../domain/flagViewed";
import { problemLabel } from "../domain/problemLabel";
import { instructorAnchor } from "../domain/sourceAnchor";
import { RECORDED_GRADE_BASIS } from "../domain/semanticSupport";
import { systemFindingCopy } from "../domain/systemFindingCopy";
import { rememberRouteReturnFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { OriginalityScope } from "./OriginalityScope";
import { StatisticalCheckScope } from "./StatisticalCheckScope";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { clusterFlagFindings, type FlagFindingCluster } from "./flagClusters";
import { useFlags } from "./useReport";
import { ReviewContext } from "./criterionReviewContext";
import { SavedCriterionDestination } from "./SavedJudgmentAccess";
import { recordedGradeLabel, criterionRecordId, atLeastSavedJudgment, SAVED_CRITERION_PARAM } from "./savedJudgment";
import { Disclosure } from "../ui/Disclosure";
import { ImportanceBand, SeverityBand } from "../ui/StatusChip";
import { PanelLevelsLine } from "./PanelLevelsLine";
import { CriterionStateChip, EvidenceCount, LevelChip, RubricNameChip } from "./ReportVisuals";
import { criterionState, levelPointSteps, type CriterionState } from "./reportVisualData";

import { EmptyState } from "../ui/EmptyState";
import { isLegacyUndecided } from "../domain/undecidedPairs";
import { UndeterminedPairs } from "./UndeterminedPairs";
import { MODULE_EMPTY_STATE, moduleEmptyState } from "./moduleEmptyState";
import { ComparisonLeadList } from "./ComparisonLeadList";
import { comparisonLeadCollection } from "./comparisonLeadCollection";
import { resultDisplay } from "../domain/resultDisplay";
import { useEvidenceManifest } from "./useEvidenceSource";
import { RelatedFindings } from "./RelatedFindings";
import { readinessExclusionLine } from "../domain/readinessExclusion";
import { OriginalityCoverageNotice } from "./OriginalityCoverageNotice";
import { originalityCoverageNote } from "./originalityCoverage";
import { CitationRecencySummary } from "./CitationRecencySummary";
import { AgreementCheckScope } from "./AgreementCheckScope";
import { AGREEMENT_SCOPE_COPY, countInconsistencies, isInterrupted } from "../domain/agreementScope";
import { isRecencyNote, isUncountedRecencyNote, notCountedLabel, sourceAgeNotesLabel } from "../domain/findingSummary";

const GRADE_LIST_COPY = {
  waiting: "No system level",
} as const;

const RECORD_KEY_STATES: readonly CriterionState[] = ["confirmed", "proposed", "waiting", "not_assessed"];

const OUTCOME_COPY: Record<ResultRowCommon["outcome"], { label: string; tone: string }> = {
  passed: { label: "Meets criterion", tone: "meets" },
  failed: { label: "Does not meet", tone: "does-not-meet" },
  escalated: { label: "Needs review", tone: "review" },
  not_applicable: { label: "Not applicable", tone: "neutral" },
  unverifiable: { label: "Unverifiable", tone: "neutral" },
  api_down: { label: "Not assessed: service unavailable", tone: "warning" },
  quota_exhausted: { label: "Not assessed: capacity reached", tone: "warning" },
};

type FlagView = "open" | "high" | "med" | "low" | "resolved" | "all";

// BUG-167: a module-level constant so the default prop value doesn't
// allocate a new Set every render for the common case (SignalPublicFlags,
// which never tracks viewed state at all).
const EMPTY_VIEWED: ReadonlySet<number> = new Set();

const FLAG_VIEWS: ReadonlyArray<{ id: FlagView; label: string }> = [
  { id: "open", label: "Open" },
  { id: "high", label: "High" },
  { id: "med", label: "Medium" },
  { id: "low", label: "Low" },
  { id: "resolved", label: "Resolved" },
  { id: "all", label: "All" },
];

// Open means neither dismissed nor confirmed: confirming a finding as a real
// issue resolves it, though it keeps counting for readiness.
function isOpenFinding(flag: FlagSummaryOut): boolean {
  return !flag.overridden && !flag.finding_confirmed;
}

function flagMatchesView(flag: FlagSummaryOut, view: FlagView): boolean {
  if (view === "all") return true;
  if (view === "resolved") return !isOpenFinding(flag);
  if (view === "open") return isOpenFinding(flag);
  return !flag.overridden && flag.severity === view;
}

const CLUSTERS_OPEN_PARAM = "flags_clusters_open";
const FLAG_VIEW_PARAM = "flags_view";
// BUG-167: "Show N more" used to be plain component state, so returning
// from a flag's own detail page (either via browser Back or an in-app
// link) always reset it -- silently discarding however many times the
// instructor had already expanded the list, on top of whatever scroll/
// focus problem also applied. Persisted the same way `view`/
// `openClusters` already are, so a genuine remount (this IS one: leaving
// `/report/:id` for `/flags/:id` unmounts this whole list) restores it.
const VISIBLE_COUNT_PARAM = "flags_visible";

function readFlagView(searchParams: URLSearchParams, fallback: FlagView): FlagView {
  const candidate = searchParams.get(FLAG_VIEW_PARAM);
  return FLAG_VIEWS.some((item) => item.id === candidate) ? candidate as FlagView : fallback;
}

function clustersForView(
  clusters: FlagFindingCluster[],
  view: FlagView,
): FlagFindingCluster[] {
  return clusters.flatMap((cluster) => {
    const matching = cluster.flags.filter((flag) => flagMatchesView(flag, view));
    return matching.length ? [{ key: cluster.key, flags: matching }] : [];
  });
}

function worstSeverity(flags: FlagSummaryOut[]): FlagSummaryOut["severity"] {
  const rank: Record<FlagSummaryOut["severity"], number> = { high: 3, med: 2, low: 1 };
  return flags.reduce(
    (worst, flag) => rank[flag.severity] > rank[worst] ? flag.severity : worst,
    flags[0].severity,
  );
}

// BUG-167: the list's DECLARATION order stays fixed check-kind-first
// (BUG-033's own deliberate "flags never jump around" precedent) -- what
// changes is which FILTER is selected by default, so what forces the
// verdict doesn't require 11+ screens of scrolling past lower-severity
// findings to reach. Keyed off `unresolvedHighFlagCount` (the same
// aggregate `report/scoring.py`'s `high_flag_count > 0 => not_ready` gate
// itself used), not recomputed from the raw flags array here -- that
// backend value is authoritative for "does an unresolved high exist,"
// and `FlagSummaryOut` doesn't expose the same has_verdict filter the
// scoring engine applies, so recomputing client-side could silently
// disagree with it in an edge case.
function defaultFlagView(unresolvedHighFlagCount: number, flags: FlagSummaryOut[]): FlagView {
  if (unresolvedHighFlagCount > 0) return "high";
  if (flags.some((flag) => !flag.overridden && flag.severity === "med")) return "med";
  return "open";
}

function readOpenClusters(searchParams: URLSearchParams): Set<string> {
  const raw = searchParams.get(CLUSTERS_OPEN_PARAM);
  return raw ? new Set(raw.split(",")) : new Set();
}

function readVisibleCount(searchParams: URLSearchParams, fallback: number): number {
  const raw = searchParams.get(VISIBLE_COUNT_PARAM);
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// BUG-167: a bespoke inline SVG, matching `SeverityTag.tsx`'s existing
// convention for this codebase's small status icons.
function ViewedIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14">
      <path
        d="M4 12.5 L10 18 L20 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// BUG-167: only ever compares against UNRESOLVED locations -- an
// overridden flag already shows "Resolved by instructor"/"Source
// confirmed", which strictly supersedes "was this looked at" (a flag
// cannot be overridden without having been opened first), so Viewed and
// the resolution-state pills are mutually exclusive by construction,
// never competing for attention on the same row.
function viewedSummary(flags: FlagSummaryOut[], viewedIds: ReadonlySet<number>): string | null {
  const unresolved = flags.filter(isOpenFinding);
  const viewed = unresolved.filter((flag) => viewedIds.has(flag.id));
  if (unresolved.length === 0 || viewed.length === 0) return null;
  if (unresolved.length === 1) return "Opened this location";
  if (viewed.length === unresolved.length) return `Opened all ${unresolved.length} open locations`;
  return `Opened ${viewed.length} of ${unresolved.length} open locations`;
}

// V-092: source-age notes a format does not count, listed beside the
// findings with the same cards but outside the findings' counts and bulk
// actions.
function SourceAgeNotes({ flags, viewedIds = EMPTY_VIEWED, showActions = true }: { flags: FlagSummaryOut[]; viewedIds?: ReadonlySet<number>; showActions?: boolean }) {
  const clusters = clusterFlagFindings(flags);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const headingId = useId();
  return <section className="signal-source-age-notes" aria-labelledby={headingId}>
    <h3 id={headingId}>{SOURCE_AGE_NOTES_HEADING} ({clusters.length})</h3>
    <p className="signal-field-hint">{SOURCE_AGE_NOTES_HINT}</p>
    <ul className="signal-flag-list">
      {clusters.map((cluster) => <SignalFindingCard key={cluster.key} cluster={cluster} expanded={open.has(cluster.key)} showActions={showActions}
        showResolutionSummary viewedIds={viewedIds}
        onToggle={() => setOpen((current) => { const next = new Set(current); if (next.has(cluster.key)) next.delete(cluster.key); else next.add(cluster.key); return next; })} />)}
    </ul>
  </section>;
}

const SOURCE_AGE_NOTES_HEADING = "Source-age notes";
const SOURCE_AGE_NOTES_HINT = "Notes on references older than this rubric's recency window. They do not count toward readiness and are not findings.";

function SignalFindingCard({
  cluster,
  expanded,
  showActions,
  showResolutionSummary,
  viewedIds,
  onToggle,
}: {
  cluster: FlagFindingCluster;
  expanded: boolean;
  showActions: boolean;
  showResolutionSummary: boolean;
  viewedIds: ReadonlySet<number>;
  onToggle: () => void;
}) {
  const { flags } = cluster;
  // BUG-167: `location.search` (not just `.pathname`) is part of the
  // return path -- this list's own filter/expanded/pagination state lives
  // in query params, and `FlagDetail.tsx`'s breadcrumb navigates back to
  // this EXACT string, so returning by breadcrumb click restores the same
  // view an instructor left, not a bare, stripped-down `/report/:id`.
  const location = useLocation();
  const first = flags[0];
  const severity = worstSeverity(flags);
  const resolvedCount = flags.filter((flag) => flag.overridden).length;
  const confirmedCount = flags.filter((flag) => flag.confirmed_citation_source).length;
  const allResolved = resolvedCount === flags.length;
  const headingId = `signal-flag-finding-${cluster.key}`;
  const locationsId = `signal-flag-locations-${cluster.key}`;
  const excerptsMatch = new Set(flags.map((flag) => flag.evidence_excerpt.trim())).size === 1;
  const mixedSeverity = new Set(flags.map((flag) => flag.severity)).size > 1;

  if (flags.length === 1) {
    return (
      <li className={first.overridden ? "signal-flag-row signal-flag-row--resolved" : "signal-flag-row"}>
        <div className="signal-flag-row__summary">
          {first.affects_readiness === false
            ? <span className="signal-severity signal-severity--low">{notCountedLabel(first)}</span>
            : <SeverityBand severity={first.severity} />}
          {!first.overridden && viewedIds.has(first.id) && (
            <span className="signal-viewed-state"><ViewedIcon />Opened</span>
          )}
          {first.overridden && <span className="signal-resolution-state">Dismissed</span>}
          {!first.overridden && first.finding_confirmed && <span className="signal-resolution-state">Confirmed</span>}
          {first.confirmed_citation_source && <span className="signal-resolution-state">Source confirmed</span>}
        </div>
        <h3 id={headingId} tabIndex={-1}>{first.title ?? problemLabel(first.problem_kind) ?? first.criterion_text ?? "Possible inconsistency"}</h3>
        {readinessExclusionLine(first) && <p className="signal-field-hint">{readinessExclusionLine(first)}</p>}
      {flags.some((flag) => flag.citation_metadata_review_warning) && <p className="signal-field-hint"><strong>{CITATION_HISTORY_TITLE}</strong></p>}
        {/* BUG-170: a whole-document/chapter/resubmission reuse flag's
            evidence_excerpt is a system-authored template sentence, never
            manuscript text -- <blockquote> claims a quotation that isn't
            one. No separate "reasoning" field exists at this summary
            level, so the same text still renders, just not quote-styled. */}
        {isManuscriptQuote(first)
          ? <blockquote>“{systemFindingCopy(first.evidence_excerpt, first.problem_kind, "evidence")}”</blockquote>
          : <p className="signal-flag-finding-context">{systemFindingCopy(first.evidence_excerpt, first.problem_kind, "evidence")}</p>}
        <p>{instructorAnchor(first.page_anchor)}</p>
        {first.first_upload_context && <p className="signal-field-hint">First-upload context: the comparison archive was limited when this signal was created.</p>}
        {showActions && (
          <ActionLink
            id={`signal-flag-review-${first.id}`}
            to={`/flags/${first.id}`}
            variant="secondary"
            state={{ routeReturnFocus: { returnPath: location.pathname + location.search, elementId: `signal-flag-review-${first.id}` } }}
          >
            Review evidence
          </ActionLink>
        )}
      </li>
    );
  }

  return (
    <li className={allResolved ? "signal-flag-row signal-flag-row--resolved" : "signal-flag-row"}>
      <div className="signal-flag-row__summary">
        {first.affects_readiness === false
          ? <span className="signal-severity signal-severity--low">{notCountedLabel(first)}</span>
          : <SeverityBand severity={severity} />}
        {viewedSummary(flags, viewedIds) && (
          <span className="signal-viewed-state"><ViewedIcon />{viewedSummary(flags, viewedIds)}</span>
        )}
        {showResolutionSummary && resolvedCount > 0 && (
          <span className="signal-resolution-state">
            {allResolved
              ? `All ${flags.length} locations dismissed`
              : `${resolvedCount} of ${flags.length} locations dismissed`}
          </span>
        )}
        {confirmedCount > 0 && <span className="signal-resolution-state">{confirmedCount} source-confirmed location{confirmedCount === 1 ? "" : "s"}</span>}
      </div>
      <h3 id={headingId} tabIndex={-1}>{first.title ?? problemLabel(first.problem_kind) ?? first.criterion_text ?? "Possible inconsistency"}</h3>
      {readinessExclusionLine(first) && <p className="signal-field-hint">{readinessExclusionLine(first)}</p>}
      {flags.some((flag) => flag.citation_metadata_review_warning) && <p className="signal-field-hint"><strong>{CITATION_HISTORY_TITLE}</strong></p>}
      {first.check_kind === "originality_reuse" && first.matched_ref != null && (
        <p className="signal-flag-finding-context">Possible match with archived manuscript #{first.matched_ref}</p>
      )}
      {excerptsMatch
        ? isManuscriptQuote(first)
          ? <blockquote>“{systemFindingCopy(first.evidence_excerpt, first.problem_kind, "evidence")}”</blockquote>
          : <p className="signal-flag-finding-context">{systemFindingCopy(first.evidence_excerpt, first.problem_kind, "evidence")}</p>
        : <p className="signal-flag-finding-context">{isRecencyNote(first) ? `${flags.length} references are older than the recency window. Each one is listed below with its year.` : `${flags.length} manuscript locations point to this possible finding, each with its own excerpt. Review one location below, or open all ${flags.length} to compare them.`}</p>}
      {first.first_upload_context && <p className="signal-field-hint">First-upload context: the comparison archive was limited when this signal was created.</p>}
      <div className="signal-flag-row__actions">
        {/* BUG-169: a multi-location cluster used to hide EVERY evidence
            link behind the disclosure below -- fixed for all severities,
            not just high, since the asymmetry is a location-count problem,
            not a severity one. "-summary-" in the id avoids colliding with
            flags[0]'s own per-location link once this cluster expands.
            Deliberately says "one of N", never "first" -- `first` is just
            array-position `flags[0]`, and the API re-sorts unresolved
            before overridden, so which flag sits at index 0 can change
            after a sibling gets resolved (UX review, live-reproduced:
            reversing a 2-flag cluster's array order moved this link's
            target and anchor text with it). Claiming a stable ordinal an
            instructor could reasonably rely on ("I already checked the
            first one") when the underlying order isn't stable would be
            exactly the false precision ground rule 8 forbids for numbers,
            applied to a word instead. */}
        {showActions && (
          <ActionLink
            id={`signal-flag-review-summary-${first.id}`}
            to={`/flags/${first.id}`}
            variant="secondary"
            // Deliberately NOT the same template the per-location links
            // use ("Review evidence at {anchor}, location {i} of {N}") --
            // once this cluster expands, flags[0]'s own per-location link
            // gets exactly that string, and two links pointing at the
            // same flag with the IDENTICAL accessible name is real,
            // avoidable ambiguity for anyone navigating by link name.
            aria-label={`Review evidence at ${instructorAnchor(first.page_anchor)} (one of ${flags.length} locations)`}
            state={{
              routeReturnFocus: {
                returnPath: location.pathname + location.search,
                elementId: `signal-flag-review-summary-${first.id}`,
              },
            }}
          >
            Review evidence
          </ActionLink>
        )}
        <Button
          variant="quiet"
          aria-expanded={expanded}
          aria-controls={locationsId}
          onClick={onToggle}
        >
          {expanded ? "Hide" : "Show"} {flags.length} locations
        </Button>
      </div>
      {expanded && (
        <ol id={locationsId} className="signal-flag-location-list">
          {flags.map((flag, locationIndex) => (
            <li key={flag.id} className={flag.overridden ? "signal-flag-location signal-flag-location--resolved" : "signal-flag-location"}>
              {/* When every location quotes the same passage, the card above
                  already shows it; repeating it per location only adds length. */}
              {!excerptsMatch && (isManuscriptQuote(flag)
                ? <blockquote>“{systemFindingCopy(flag.evidence_excerpt, flag.problem_kind, "evidence")}”</blockquote>
                : <p className="signal-flag-finding-context">{systemFindingCopy(flag.evidence_excerpt, flag.problem_kind, "evidence")}</p>)}
              <div className="signal-flag-location__meta">
                <strong>Location {locationIndex + 1}</strong>
                {flag.cited_text && <span>Citation: {flag.cited_text}</span>}
                <span>{instructorAnchor(flag.page_anchor)}</span>
                {mixedSeverity && <SeverityBand severity={flag.severity} />}
                {!flag.overridden && viewedIds.has(flag.id) && (
                  <span className="signal-viewed-state"><ViewedIcon />Opened</span>
                )}
                {flag.overridden && <span className="signal-resolution-state">Dismissed</span>}
                {flag.confirmed_citation_source && <span className="signal-resolution-state">Source confirmed</span>}
              </div>
              {showActions && (
                <ActionLink
                  id={`signal-flag-review-${flag.id}`}
                  to={`/flags/${flag.id}`}
                  variant="secondary"
                  aria-label={`Review evidence at ${instructorAnchor(flag.page_anchor)}, location ${locationIndex + 1} of ${flags.length}`}
                  state={{ routeReturnFocus: { returnPath: location.pathname + location.search, elementId: `signal-flag-review-${flag.id}` } }}
                >
                  Review evidence
                </ActionLink>
              )}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function SignalFlagList({
  flags,
  showActions,
  initialView,
  trackViewed = false,
  viewedIds = EMPTY_VIEWED,
}: {
  flags: FlagSummaryOut[];
  showActions: boolean;
  initialView: FlagView;
  // BUG-167: both optional, both default to the no-op/off state, so
  // `SignalPublicFlags` (the adviser/share view) needs zero changes --
  // "opened" tracking is an instructor-only convenience, never shown to
  // an external reader.
  trackViewed?: boolean;
  viewedIds?: ReadonlySet<number>;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  // BUG-167 (design review finding, live-reproduced before it could break
  // the hero-KPI link below): a `useState` mirror initialized ONCE from
  // `searchParams` goes stale the moment the URL changes any other way
  // (e.g. the hero KPI link setting `flags_view=high` directly) -- the
  // pressed filter button kept showing the PREVIOUS view while the URL
  // already said otherwise. `openClusters` two lines down never had this
  // bug because it was already derived fresh from `searchParams` on every
  // render, no local-state mirror -- `view`/`visibleCount` now match it.
  const view = readFlagView(searchParams, initialView);
  const visibleCount = readVisibleCount(searchParams, FLAG_LIST_INITIAL_COUNT);
  const [focusClusterKey, setFocusClusterKey] = useState<string>();
  const canonicalClusters = clusterFlagFindings(flags);
  const filtered = clustersForView(canonicalClusters, view);
  const visible = filtered.slice(0, visibleCount);
  const remaining = Math.max(0, filtered.length - visible.length);
  const locationCount = filtered.reduce((total, cluster) => total + cluster.flags.length, 0);
  const openClusters = readOpenClusters(searchParams);
  const viewLabel = FLAG_VIEWS.find((item) => item.id === view)?.label.toLocaleLowerCase() ?? "selected";

  useEffect(() => {
    if (!focusClusterKey) return;
    document.getElementById(`signal-flag-finding-${focusClusterKey}`)?.focus();
    setFocusClusterKey(undefined);
  }, [focusClusterKey, visibleCount]);

  function selectView(next: FlagView) {
    const nextParams = new URLSearchParams(searchParams);
    if (next === initialView) nextParams.delete(FLAG_VIEW_PARAM);
    else nextParams.set(FLAG_VIEW_PARAM, next);
    nextParams.delete(VISIBLE_COUNT_PARAM);
    setSearchParams(nextParams, { replace: true });
  }

  function toggleCluster(key: string) {
    const nextOpen = readOpenClusters(searchParams);
    if (nextOpen.has(key)) nextOpen.delete(key);
    else nextOpen.add(key);
    const next = new URLSearchParams(searchParams);
    if (nextOpen.size) next.set(CLUSTERS_OPEN_PARAM, [...nextOpen].join(","));
    else next.delete(CLUSTERS_OPEN_PARAM);
    setSearchParams(next, { replace: true });
  }

  function showMore() {
    const firstNew = filtered[visibleCount];
    const nextCount = visibleCount + FLAG_LIST_BATCH_COUNT;
    setFocusClusterKey(firstNew?.key);
    const nextParams = new URLSearchParams(searchParams);
    if (nextCount === FLAG_LIST_INITIAL_COUNT) nextParams.delete(VISIBLE_COUNT_PARAM);
    else nextParams.set(VISIBLE_COUNT_PARAM, String(nextCount));
    setSearchParams(nextParams, { replace: true });
  }

  return (
    <>
      <div className="signal-flag-tools">
        <div role="group" aria-label="Filter integrity signals" className="signal-flag-filters">
          {FLAG_VIEWS.map((item) => {
            const count = clustersForView(canonicalClusters, item.id).length;
            return (
              <button
                key={item.id}
                type="button"
                aria-label={`${item.label}: ${count} finding${count === 1 ? "" : "s"}`}
                aria-pressed={view === item.id}
                onClick={() => selectView(item.id)}
              >
                <span>{item.label}</span>
                <small>{count}</small>
              </button>
            );
          })}
        </div>
        <p role="status" aria-live="polite">
          Showing {visible.length} of {filtered.length} {viewLabel} finding{filtered.length === 1 ? "" : "s"} across {locationCount} location{locationCount === 1 ? "" : "s"}.
        </p>
        {trackViewed && filtered.length > 0 && (() => {
          const openClustersAll = clusterFlagFindings(flags.filter(isOpenFinding));
          const openTotal = openClustersAll.length;
          // Opened means every location was opened, as the bulk dialog counts it.
          const openViewed = openClustersAll.filter((cluster) =>
            cluster.flags.every((flag) => viewedIds.has(flag.id))
          ).length;
          return openTotal > 0 ? (
            // UX review finding (BUG-167 review): another tab marking a
            // flag viewed updates this count via `useViewedFlagIds`'s own
            // cross-tab `storage` listener with nothing announced to a
            // screen reader in THIS tab -- same `role`/`aria-live` as its
            // sibling status line above.
            <p className="signal-field-hint" role="status" aria-live="polite">
              You have opened {openViewed} of {openTotal} open findings.
            </p>
          ) : null;
        })()}
        <Disclosure summary="How these filters count" className="signal-rv-inline-info">
          <div className="signal-copy-flow">
            {view === initialView && (initialView === "high" || initialView === "med") && (
              <p className="signal-field-hint">
                {initialView === "high" ? "High" : "Medium"} severity is shown first. Filters use recorded severity, including review leads that do not change readiness. The readiness band also reflects criterion results and incomplete checks. Select Open or All to see every signal.
              </p>
            )}
            <p className="signal-field-hint">
              One finding can contain both open and resolved locations, so those two filter counts may overlap. All counts each finding once.
            </p>
          </div>
        </Disclosure>
      </div>

      {visible.length ? (
        <ul className="signal-flag-list">
          {visible.map((cluster) => (
            <SignalFindingCard
              key={cluster.key}
              cluster={cluster}
              expanded={openClusters.has(cluster.key)}
              showActions={showActions}
              showResolutionSummary={view === "all"}
              viewedIds={viewedIds}
              onToggle={() => toggleCluster(cluster.key)}
            />
          ))}
        </ul>
      ) : (
        <Alert title={`No ${viewLabel} signals`} tone="info">Choose another filter to review the remaining integrity record.</Alert>
      )}

      {remaining > 0 && (
        <div className="signal-flag-more">
          <Button variant="secondary" onClick={showMore}>
            Show {Math.min(FLAG_LIST_BATCH_COUNT, remaining)} more
          </Button>
        </div>
      )}
    </>
  );
}

export type CriterionSourceTarget = (anchor: string, actionId: string) => string;
export type CriterionSourceOpen = (anchor: string, actionId: string) => void;

export function SignalFlagsPanel({
  checkRunId,
  unresolvedHighFlagCount,
  originalityScope,
  statisticalScope,
}: {
  checkRunId: number;
  unresolvedHighFlagCount: number;
  originalityScope?: OriginalityScopeValue | null;
  statisticalScope?: StatisticalCheckScopeOut | null;
}) {
  const review = useContext(ReviewContext);
  const [moduleParams, setModuleParams] = useSearchParams();
  const flagsQuery = useFlags(checkRunId);
  const flags = recoverableReadError(flagsQuery.error) ? flagsQuery.data : undefined;
  // Without a chosen check, open the first one that has findings rather than
  // an empty one, so the tab's count matches what is shown.
  const selectedModule = selectedIntegrityModule(moduleParams.get("module")
    ?? flags?.find((flag) => !isOptionalComparisonLead(flag))?.check_kind ?? null);
  const moduleState = review?.assessment?.integrity_modules?.find(module => module.check_kind === selectedModule)?.state ?? "not_recorded";
  const emptyState = review?.assessment ? moduleEmptyState(review.assessment, selectedModule)
    : MODULE_EMPTY_STATE[moduleState as keyof typeof MODULE_EMPTY_STATE] ?? MODULE_EMPTY_STATE.not_recorded;
  const originalityNote = originalityCoverageNote(review?.assessment);
  const { data: me } = useMe();
  const viewedIds = useViewedFlagIds(me?.id);
  // Saved "could not determine" agreement rows make no claim; they are listed
  // once with the pairs the check could not decide, never as findings.
  const allOtherFlags = flags?.filter((flag) => !isOptionalComparisonLead(flag) && !isUncountedRecencyNote(flag) && !isLegacyUndecided(flag));
  const otherFlags = allOtherFlags?.filter(flag => flag.check_kind === selectedModule);
  const undecidedLegacy = flags?.filter(isLegacyUndecided) ?? [];
  const agreementModule = review?.assessment?.integrity_modules?.find(module => module.check_kind === "internal_agreement");
  const undecidedCount = (agreementModule?.undetermined?.count ?? 0) + undecidedLegacy.length;
  const showUndecided = selectedModule === "internal_agreement" && undecidedCount > 0;
  // BUG-617: say what the agreement check covered, so no findings never
  // reads as a check that did not run.
  const agreementScope = selectedModule === "internal_agreement" ? agreementModule?.agreement_scope ?? null : null;
  const agreementStatus = review?.assessment?.integrity_check_status?.find(status => status.check_kind === "internal_agreement");
  // V-092: source-age notes the format does not count are listed apart from
  // findings, so no finding count, filter or selection includes them.
  const sourceAgeNoteFlags = flags?.filter((flag) => flag.check_kind === selectedModule && isUncountedRecencyNote(flag)) ?? [];
  const optional = comparisonLeadCollection(checkRunId, flagsQuery);
  const flagsLastLoaded = flags !== undefined && (flagsQuery.fetchStatus !== "idle" || flagsQuery.isError);
  const usableFlags = flags !== undefined && (flags.length > 0 || optional.state === "success");
  const hasOptional = selectedModule === "originality_reuse" && Boolean(optional.snapshot?.total);
  const onlyOptional = optional.state === "success" && hasOptional && otherFlags?.length === 0;
  const openFindingCount = clusterFlagFindings(otherFlags?.filter(isOpenFinding) ?? []).length;
  const openSourceAgeNotes = clusterFlagFindings(sourceAgeNoteFlags.filter(isOpenFinding)).length;
  // BUG-167: defaults the FILTER to the worst unresolved severity present,
  // not the declaration order -- see `defaultFlagView`'s own comment for
  // why this is a filter-default decision, not a reorder.
  const initialView = otherFlags ? defaultFlagView(Math.min(unresolvedHighFlagCount,
    otherFlags.filter(flag => !flag.overridden && flag.severity === "high" && flag.affects_readiness !== false).length), otherFlags) : "open";

  return (
    <section id="integrity-signals" tabIndex={-1} className="signal-review-section" aria-labelledby="flags-heading">
      <div className="signal-review-section__heading"><div><p className="signal-section-kicker">Integrity record</p><h2 id="flags-heading" tabIndex={-1}>Integrity signals</h2></div>{usableFlags && !onlyOptional && <span>{flagsLastLoaded ? "Last loaded: " : ""}{openFindingCount} {hasOptional ? "other open" : "open"} finding{openFindingCount === 1 ? "" : "s"}{openSourceAgeNotes > 0 && ` · ${sourceAgeNotesLabel(openSourceAgeNotes)}`}</span>}</div>
      {!onlyOptional && <p className="signal-review-section__intro">These are possible inconsistencies, not accusations. Open a signal to read its excerpt, source anchor, and what the panel has done with it.</p>}
      <div className="signal-integrity-review-body">
      <IntegrityModuleNavigation selected={selectedModule} controls={`signal-selected-module-${checkRunId}`}
        modules={review?.assessment?.integrity_modules}
        stateLabels={originalityNote ? { originality_reuse: originalityNote.tag } : undefined}
        counts={new Map(["internal_agreement", "citation_integrity", "statistical_forensics", "originality_reuse"].map(kind => [kind, flags?.filter(flag => flag.check_kind === kind && !isUncountedRecencyNote(flag) && !isLegacyUndecided(flag)).length ?? 0]))}
        onSelect={kind => { const next = new URLSearchParams(moduleParams); next.set("module", kind); next.set("review_step", "findings"); [FLAG_VIEW_PARAM, CLUSTERS_OPEN_PARAM, VISIBLE_COUNT_PARAM].forEach(key => next.delete(key)); setModuleParams(next, { replace: true }); }} />
      <div id={`signal-selected-module-${checkRunId}`}>

      {selectedModule === "statistical_forensics" && <StatisticalCheckScope scope={statisticalScope} />}
      {selectedModule === "citation_integrity" && <CitationRecencySummary recency={review?.assessment?.citation_recency} />}
      {selectedModule === "originality_reuse" && <OriginalityScope scope={originalityScope} showAddAction />}
      {selectedModule === "originality_reuse" && <OriginalityCoverageNotice report={review?.assessment} />}
      {agreementScope && <AgreementCheckScope checkRunId={checkRunId} scope={agreementScope}
        findings={optional.state === "success" ? countInconsistencies(otherFlags ?? []) : null}
        undecided={undecidedCount} compared={agreementModule?.undetermined?.compared_count ?? null}
        interrupted={isInterrupted(agreementScope, agreementModule?.state) || Boolean(agreementStatus && (agreementStatus.n_skipped_quota || agreementStatus.n_skipped_api_down || agreementStatus.n_skipped_parse_failure))}
        limitsLink={Boolean(emptyState.limits)} />}
      {otherFlags && otherFlags.length > 0
        ? (
          <SignalFlagList
            flags={otherFlags}
            showActions
            initialView={initialView}
            trackViewed
            viewedIds={viewedIds}
          />
        )
        : onlyOptional || (selectedModule === "originality_reuse" && originalityNote) || agreementScope ? null : optional.state === "success" ? <EmptyState className="signal-integrity-empty" id={`signal-module-empty-${checkRunId}`} title={emptyState.title}
          action={emptyState.limits ? <ActionLink to={`/report/${checkRunId}?section=limits`} variant="secondary">Open assessment limits</ActionLink> : undefined}><p>{emptyState.description}</p>
          {selectedModule === "internal_agreement" && agreementStatus?.coverage_reason === "statement_roles_unverified" && <p>{AGREEMENT_SCOPE_COPY.olderNoScope}</p>}</EmptyState>
          : <p>{optional.state === "error" ? "Other findings could not be loaded." : optional.state === "paused" ? "Waiting to load other findings." : optional.state === "fetching" ? "Loading other findings." : "Other findings are not available."}</p>}
      {showUndecided && <UndeterminedPairs checkRunId={checkRunId} undetermined={agreementModule?.undetermined} legacy={undecidedLegacy}
        incomplete={agreementModule?.state === "incomplete"} />}
      {sourceAgeNoteFlags.length > 0 && <SourceAgeNotes flags={sourceAgeNoteFlags} viewedIds={viewedIds} />}
      {selectedModule === "originality_reuse" && <ComparisonLeadList collection={optional} showActions viewedIds={viewedIds} onRetry={() => { void flagsQuery.refetch(); }} />}
      </div>
      <details className="signal-integrity-review-notes"><summary>How findings affect readiness</summary><p>Across all modules, {unresolvedHighFlagCount} open high-severity findings count for readiness. Saved records and check status are separate; an empty list does not establish that the manuscript passed.</p></details>
      </div>
    </section>
  );
}

export function SignalPublicFlags({
  flags,
  originalityScope,
  checkRunId,
  statisticalScope,
  selectedModule,
  selectedRecordId,
  framingOnly = false,
  detailSnapshot,
}: {
  detailSnapshot?: "current" | "stale" | "not_recorded";
  /** The page shows one finding as its own item: give only the honest
   * framing and the check's scope, no list or filters. */
  framingOnly?: boolean;
  flags: FlagSummaryOut[];
  originalityScope?: OriginalityScopeValue | null;
  checkRunId: number;
  statisticalScope?: StatisticalCheckScopeOut | null;
  selectedModule?: IntegrityKind;
  selectedRecordId?: number;
}) {
  const otherFlags = flags.filter((flag) => !isOptionalComparisonLead(flag) && !isUncountedRecencyNote(flag));
  const sharedNoteFlags = flags.filter(isUncountedRecencyNote);
  const optional = comparisonLeadCollection(checkRunId, { data: flags, fetchStatus: "idle", isSuccess: true, isError: false });
  const findingCount = clusterFlagFindings(otherFlags).length;
  const sourceAgeNotes = clusterFlagFindings(sharedNoteFlags).length;
  const visibleOtherFlags = selectedRecordId === undefined ? otherFlags : otherFlags.filter(flag => flag.id === selectedRecordId);
  const selectedOptional = selectedRecordId === undefined || optional.snapshot?.ordinalById.has(selectedRecordId);
  const hasOptional = Boolean(optional.snapshot?.total);
  const onlyOptional = hasOptional && otherFlags.length === 0;
  return (
    <section id="integrity-signals" tabIndex={-1} className={framingOnly ? "signal-shared-scope" : "signal-review-section"} aria-labelledby="flags-heading">
      <div className="signal-review-section__heading"><div><p className="signal-section-kicker">Integrity record</p><h2 id="flags-heading">Possible inconsistencies</h2></div>{!onlyOptional && <span>{findingCount} {hasOptional ? "other " : ""}finding{findingCount === 1 ? "" : "s"}{sourceAgeNotes > 0 && ` · ${sourceAgeNotesLabel(sourceAgeNotes)}`}</span>}</div>
      {!onlyOptional && !framingOnly && <p className="signal-review-section__intro">{sharedFindingsIntro(detailSnapshot)}</p>}
      {(!selectedModule || selectedModule === "statistical_forensics") && <StatisticalCheckScope scope={statisticalScope} />}
      {(!selectedModule || selectedModule === "originality_reuse") && <OriginalityScope scope={originalityScope} />}
      {framingOnly ? null : visibleOtherFlags.length
        ? <SignalFlagList flags={visibleOtherFlags} showActions={false} initialView="all" />
        : onlyOptional || selectedRecordId !== undefined ? null : <p>{selectedModule ? "No shared integrity signals are shown in this module." : "This run produced no shared integrity signals."}</p>}
      {(!selectedModule || selectedModule === "citation_integrity") && selectedRecordId === undefined && sharedNoteFlags.length > 0 && <SourceAgeNotes flags={sharedNoteFlags} showActions={false} />}
      {!framingOnly && (!selectedModule || selectedModule === "originality_reuse") && selectedOptional && <ComparisonLeadList collection={optional} showActions={false} selectedRecordId={selectedRecordId} />}
    </section>
  );
}

// `readOnly` is the readiness report's record view: grades are shown but
// changed only in manuscript review, beside the manuscript.
/** The criterion whose assessment details are open in a dialog. */
// "AI assessment details: some pages not read, image content not assessed"
// splits into the button's label and a note shown above it.
const detailsLabel = (summary: string) => summary.split(": ")[0];
const detailsNote = (summary: string) => {
  const note = summary.split(": ").slice(1).join(": ").trim();
  return note ? `${note.charAt(0).toUpperCase()}${note.slice(1)}.` : null;
};
const DETAILS_PARAM = "criterion_details";

export function SignalCriteriaResults({ results, checkRunId, publicView = false, readOnly = false, sourceTarget, onOpenSource, renderEvidence, publicSelection, detailsInDialog = false, rubricNames }: {
  results: ResultRowCommon[];
  checkRunId: number;
  publicView?: boolean;
  readOnly?: boolean;
  sourceTarget?: CriterionSourceTarget;
  onOpenSource?: CriterionSourceOpen;
  renderEvidence?: (row: ResultRowCommon) => ReactNode;
  /** One criterion at a time (adviser view): its position and the
   * Previous/Next controls, shown in the item's own header. */
  publicSelection?: { position: number; total: number; nav?: ReactNode };
  /** Open a card's assessment details in a dialog, so the cards in a grid
   * keep one height and opening one never moves the others. */
  detailsInDialog?: boolean;
  /** Each criterion's rubric, when the check applied several (V-108). */
  rubricNames?: ReadonlyMap<number, string>;
}) {
  const AssessmentBody = "details";
  const rubricLine = (criterionId: number) => rubricNames?.get(criterionId)
    ? <p className="signal-rv-card-rubric"><RubricNameChip name={rubricNames.get(criterionId)!} /></p> : null;
  const location = useLocation();
  // The open dialog lives in the address, so a return from a source opened
  // inside it finds the dialog, and the control it left from, again.
  const [detailsParams, setDetailsParams] = useSearchParams();
  const openDetails = Number(detailsParams.get(DETAILS_PARAM)) || null;
  useEffect(() => {
    // Arriving with the address naming a control inside the open dialog
    // (a return from a source opened there) puts focus back on it; this
    // runs after the dialog's own first focus.
    if (!openDetails || !location.hash) return;
    let target: HTMLElement | null = null;
    try { target = document.getElementById(decodeURIComponent(location.hash.slice(1))); } catch { return; }
    if (target?.closest("[role=dialog]")) target.focus();
  }, [openDetails, location.hash]);
  const setOpenDetails = (criterionId: number | null) => {
    const next = new URLSearchParams(detailsParams);
    if (criterionId === null) next.delete(DETAILS_PARAM); else next.set(DETAILS_PARAM, String(criterionId));
    setDetailsParams(next, { replace: true, state: location.state, preventScrollReset: true });
  };
  const navigate = useNavigate();
  const review = useContext(ReviewContext);
  const privateScope = !publicView && review?.checkRunId === checkRunId;
  const sourceManifest = useEvidenceManifest(checkRunId, review?.assessment?.assessment_revision, Boolean(privateScope));
  const currentManifest = privateScope && review.assessmentCurrent?.() && sourceManifest.isSuccess
    && !sourceManifest.isError && sourceManifest.fetchStatus === "idle" ? sourceManifest.data : undefined;
  const flagsQuery = useFlags(checkRunId, { enabled: !publicView });
  const findingsTo = location.pathname === `/report/${checkRunId}` ? `/report/${checkRunId}?section=findings` : workspaceStepPath(checkRunId, "findings");
  const rows = results.filter((row) => {
    const confirmed = privateScope ? review.confirmed.get(row.criterion_id) : undefined;
    return !confirmed || atLeastSavedJudgment(row, confirmed);
  });
  const updating = rows.length !== results.length || (privateScope
    && [...review.confirmed.values()].some((saved) => !rows.some((row) => atLeastSavedJudgment(row, saved))));
  // A recorded decision confirms the automatic grades left unchanged.
  const decided = Boolean(review?.checkRunId === checkRunId && review.decision);
  return (
    <section className={publicSelection ? "signal-review-section signal-review-section--embedded" : "signal-review-section"} aria-labelledby="criteria-results-heading">
      <div className={publicSelection ? "signal-visually-hidden" : "signal-review-section__heading"}><div><p className="signal-section-kicker">Criterion record</p><h2 id="criteria-results-heading" tabIndex={-1}>Criterion records</h2></div><span>{publicSelection ? `Criterion ${publicSelection.position} of ${publicSelection.total}` : updating ? "Recorded results updating" : `${rows.length} ${rows.length === 1 ? "record" : "records"}`}</span></div>
      {publicView || publicSelection
        ? <p className={publicSelection ? "signal-visually-hidden" : "signal-review-section__intro"}>{publicSelection ? "The selected criterion's recorded assessment and saved evidence are shown below." : "Each row shows the recorded status and any available evidence."} A criterion marked Not assessed has no assessment result. Importance is shown as Low, Medium or High.</p>
        // The key shows each state once, as the chip the cards carry; the
        // sentences that explain them are one click away.
        : <div className="signal-review-section__intro signal-rv-record-key">
          <ul className="signal-rv-record-key__chips" aria-label="How each criterion is marked">
            {RECORD_KEY_STATES.map((state) => <li key={state}><CriterionStateChip state={state} /></li>)}
          </ul>
          <Disclosure summary="How to read these records">
            <div className="signal-copy-flow">
              <p>Each row shows the recorded status and any available evidence. A criterion marked Not assessed has no assessment result. Importance is shown as Low, Medium or High.</p>
              <p>Confirmed is a grade a person recorded. Proposed is a grade the system suggested that nobody has confirmed. The panel's score sheets decide the points.</p>
              {readOnly && rows.length > 0 && <p className="signal-record-edit">This is the record. You read it here; the panel members grade on their score sheets.</p>}
            </div>
          </Disclosure>
        </div>}
      {privateScope && <SavedCriterionDestination checkRunId={checkRunId} results={rows} />}
      {rows.length ? <ol className="signal-result-list">{rows.map((row, index) => {
        if (privateScope && review.revisions.records.get(row.criterion_id)?.unavailable) {
          return <li key={row.criterion_id} className="signal-result-card"><div className="signal-result-card__top" />
            <h3 id={criterionRecordId(checkRunId, row.criterion_id)} tabIndex={-1}>Recorded criterion unavailable</h3>
            <p>This criterion could not be accessed. Its last loaded private details have been cleared.</p>
            <Button variant="secondary" onClick={() => review.revisions.open(row.criterion_id, "current")}>Retry recorded criterion</Button></li>;
        }
        // A criterion still waiting keeps its place in the list, so the count
        // and numbering match the rubric; the panel grades it on its sheets.
        if (row.outcome === "escalated" && !publicView) {
          return <li key={row.criterion_id} className="signal-result-card signal-result-card--waiting"><div className="signal-result-card__top"><span className="signal-result-card__number">{index + 1}</span><CriterionStateChip state="waiting">{GRADE_LIST_COPY.waiting}</CriterionStateChip><ImportanceBand importance={row.weight_importance} /></div>
            {rubricLine(row.criterion_id)}
            <h3 id={criterionRecordId(checkRunId, row.criterion_id)} tabIndex={-1}>{row.text}</h3>
            <div className="signal-rv-card-facts"><EvidenceCount count={row.evidence.length} /></div>
            <PanelLevelsLine levels={(row as CriterionResultOut).panel_levels} />
            <AiSuggestionDisclosure suggestion={(row as CriterionResultOut).ai_suggestion} skippedReason={(row as CriterionResultOut).ai_suggestion_skipped_reason} level={row.level} criterionText={row.text} />
          </li>;
        }
        const display = resultDisplay(row);
        const assessment = criterionAssessmentDetails(row, publicView);
        // The adviser view shows how an automatic grade was chosen as well; its rows
        // carry these fields only for grades the instructor did not set.
        const automaticRow = publicView || !row.resolution;
        const gradeCaution = automaticRow ? automaticGradeCaution(row as CriterionResultOut) : null;
        // An automatic grade nobody changed: the card says where its evidence is and how it was chosen.
        const automaticShown = automaticRow && automaticGradeLines(row as CriterionResultOut).length > 0;
        const outcome = !publicView && row.resolution?.type === "mark_level" && !row.level?.name?.trim()
          ? { label: "Recorded grade unavailable", tone: "neutral" }
          : row.level ? { label: `Level: ${display.label}`, tone: "neutral" }
          : display.tone === "caution" ? { label: "Partly meets criterion", tone: "warning" }
          : OUTCOME_COPY[row.outcome];
        const evidenceSummaryId = `signal-criterion-evidence-${checkRunId}-${row.criterion_id}`;
        const unresolvedAi = assessment.source === "ai" && !assessment.instructorRecorded && row.outcome === "escalated";
        const excerptAnchors = new Set(row.evidence.map((item) => item.anchor).filter((anchor) => anchor?.trim()));
        const seenAnchors = new Set<string>();
        const sourceAction = (anchor: string, stableSlot?: number) => {
          const sourceIndex = row.evidence.findIndex((entry) => entry.anchor === anchor);
          const actionId = `signal-saved-source-${checkRunId}-${row.criterion_id}-${stableSlot ?? (sourceIndex < 0 ? row.evidence.length : sourceIndex)}`;
          const destination = sourceTarget?.(anchor, actionId) ?? reviewDeskDestination(`/report/${checkRunId}/document?anchor=${encodeURIComponent(anchor)}`, location);
          const fullReport = location.pathname === `/report/${checkRunId}`;
          const originParams = new URLSearchParams(location.search);
          if (fullReport) originParams.set(SAVED_CRITERION_PARAM, String(row.criterion_id));
          const returnPath = fullReport ? `${location.pathname}?${originParams}` : location.pathname + location.search;
          const sourceState = { ...location.state, criterionRecordReturn: { returnPath, elementId: actionId } };
          return <ActionLink
            id={actionId}
            to={destination}
            state={!onOpenSource ? sourceState : undefined}
            variant="secondary"
            aria-label={`Open in manuscript: ${instructorAnchor(anchor)}. Criterion ${index + 1}: ${row.text}`}
            onClick={(event) => {
              if (onOpenSource && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                event.preventDefault(); onOpenSource(anchor, actionId);
              } else if (!onOpenSource && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                if (fullReport) {
                  event.preventDefault();
                  // Keep the browser's previous entry bound to this criterion,
                  // so Back and reload retain the source's actual origin too.
                  void navigate(`${returnPath}#${actionId}`, { replace: true, state: location.state });
                }
                rememberRouteReturnFocus(returnPath, destination, actionId,
                  { fallbackElementId: criterionRecordId(checkRunId, row.criterion_id) });
                if (fullReport) void navigate(destination, { state: sourceState });
              }
            }}
          >Open in manuscript: {instructorAnchor(anchor)}</ActionLink>;
        };
        const coverage = assessment.sourceCoverage && <CriterionSourceCoverage value={assessment.sourceCoverage} sourceAction={sourceAction} firstSlot={row.evidence.length + 1} criterionText={row.text} />;
        const excerpts = renderEvidence ? renderEvidence(row) : row.evidence.length ? row.evidence.map((item, evidenceIndex) => {
                  const hasAnchor = Boolean(item.anchor?.trim());
                  const showAction = hasAnchor && !seenAnchors.has(item.anchor);
                  if (hasAnchor) seenAnchors.add(item.anchor);
                  const recorded = currentManifest?.references.find(ref => ref.criterion_id === row.criterion_id
                    && ref.role === "criterion_evidence" && ref.index === evidenceIndex && ref.quote === item.quote && ref.anchor === item.anchor);
                  return <div className="signal-attached-flow" key={`${item.anchor}-${item.quote}-${evidenceIndex}`}>
                  <blockquote><span>“{item.quote}”</span><cite>{instructorAnchor(item.anchor)}</cite></blockquote>
                    {!hasAnchor && <p>No manuscript location was recorded for this excerpt.</p>}
                    {!publicView && showAction && sourceAction(item.anchor)}
                    {recorded && currentManifest && <RecordedEvidencePage checkRunId={checkRunId} snapshot={currentManifest.snapshot_id} reference={recorded} context={{
                      title: row.text, explanation: row.reasoning, explanationLabel: assessment.explanationLabel ?? "Recorded explanation:",
                      recordedNote: row.reason, references: currentManifest.references.filter(ref => ref.criterion_id === row.criterion_id && ref.role === "criterion_evidence"),
                    }} />}

                  </div>;
                }) : !assessment.ruleFacts && <p>{unresolvedAi ? RECORDED_GRADE_BASIS.missingExcerpt : "No excerpt is available in this assessment record."}</p>;
        const criterionLocation = !publicView && row.anchor?.trim() && !excerptAnchors.has(row.anchor) && <div className="signal-attached-flow"><p>Recorded criterion location: {row.anchor}</p>{sourceAction(row.anchor)}</div>;
        const evidenceBody = <div className="signal-result-card__evidence">
                {assessment.relationship && <p>{assessment.relationship}</p>}
                {coverage}
                {unresolvedAi && <><p><strong>No grade accepted</strong></p><p>{RECORDED_GRADE_BASIS.review}</p><p>{RECORDED_GRADE_BASIS.qualification}</p></>}
                {!assessment.hasDetails ? <p>No assessment details are available in this record.</p> : <>
                {assessment.ruleFacts && <RuleFactsDetails facts={assessment.ruleFacts} earlier={assessment.instructorRecorded} />}
                {row.reasoning?.trim() ? <p><strong>{assessment.explanationLabel}</strong> {row.reasoning}</p> : !assessment.ruleFacts && (unresolvedAi || !row.reason?.trim()) && <p>{unresolvedAi ? RECORDED_GRADE_BASIS.missingExplanation : assessment.missingExplanation}</p>}
                {row.reason?.trim() && <p><strong>Recorded system note:</strong> {row.reason}</p>}
                {!publicSelection && row.evidence.length > 0 && <h4>Recorded manuscript excerpts</h4>}
                {!unresolvedAi && assessment.hasLocations && <p>{RECORDED_GRADE_BASIS.qualification}</p>}
                {excerpts}
                {criterionLocation}

                </>}
              </div>;
        // In the dialog the same record reads in sections: why, the quoted
        // evidence, then what this assessment could not take into account.
        const SectionTitle = publicSelection ? "h4" : "h3";
        const evidenceSection = <section className="signal-item-section signal-criterion-quoted"><SectionTitle className="signal-item-section__title">Quoted evidence</SectionTitle>
          {!unresolvedAi && assessment.hasLocations && <p className="signal-field-hint">{RECORDED_GRADE_BASIS.qualification}</p>}
          {excerpts}
          {criterionLocation}
        </section>;
        const dialogBody = <div className="signal-result-card__evidence signal-criterion-details">
          {assessment.relationship && <p>{assessment.relationship}</p>}
          {unresolvedAi && <section className="signal-item-section"><SectionTitle className="signal-item-section__title">{publicView ? "Not graded yet" : "No grade accepted"}</SectionTitle><p>{publicView ? RECORDED_GRADE_BASIS.reviewShared : RECORDED_GRADE_BASIS.review}</p>{assessment.hasLocations && <p>{RECORDED_GRADE_BASIS.qualification}</p>}</section>}
          {!assessment.hasDetails ? <p>No assessment details are available in this record.</p> : <>
            <section className="signal-item-section"><SectionTitle className="signal-item-section__title">Why this grade</SectionTitle>
              {assessment.ruleFacts && <RuleFactsDetails facts={assessment.ruleFacts} earlier={assessment.instructorRecorded} />}
              {row.reasoning?.trim() ? <><p className="signal-field-hint">{(assessment.explanationLabel ?? "Recorded explanation:").replace(/:$/, "")}</p><p>{row.reasoning}</p></>
                : !assessment.ruleFacts && (unresolvedAi || !row.reason?.trim()) && <p>{unresolvedAi ? RECORDED_GRADE_BASIS.missingExplanation : assessment.missingExplanation}</p>}
              {row.reason?.trim() && <p><strong>Recorded system note:</strong> {row.reason}</p>}
            </section>
            {!publicSelection && evidenceSection}
          </>}
          {coverage && <section className="signal-item-section signal-item-section--limits signal-criterion-details__limits"><SectionTitle className="signal-item-section__title">Limits of this assessment</SectionTitle>{coverage}</section>}
        </div>;
        return <li key={row.criterion_id} className={publicSelection ? "signal-result-card signal-review-item" : "signal-result-card"}>{publicSelection ? <><div className="signal-item-head"><div className="signal-item-head__bar"><span className="signal-section-kicker">Criterion {publicSelection.position} of {publicSelection.total}</span>{publicSelection.nav}</div><h3 id={criterionRecordId(checkRunId, row.criterion_id)} tabIndex={-1} className="signal-item-head__title">{row.text}</h3><div className="signal-item-head__chips"><span className={`signal-outcome signal-outcome--${assessment.ruleScopeUnconfirmed && !assessment.instructorRecorded ? "neutral" : gradeCaution ? "warning" : outcome.tone}`}>{assessment.ruleScopeUnconfirmed && !assessment.instructorRecorded ? "Previously recorded: " : ""}{outcome.label}{gradeCaution && <> · {automaticGradeChip(row as CriterionResultOut)}</>}</span><span className={`signal-importance signal-importance--${row.weight_importance === "med" ? "medium" : row.weight_importance}`}>{row.weight_importance === "med" ? "Medium" : `${row.weight_importance.slice(0, 1).toUpperCase()}${row.weight_importance.slice(1)}`} importance</span></div></div>{assessment.hasDetails && <div className="signal-criterion-quoted-aside">{evidenceSection}</div>}</> : <><div className="signal-result-card__top"><span className="signal-result-card__number">{index + 1}</span>{!publicView && <CriterionStateChip state={criterionState(row, decided)}>{(row as CriterionResultOut).panel_levels?.n_scored ? "Panel scored" : undefined}</CriterionStateChip>}<span className={`signal-outcome signal-outcome--${assessment.ruleScopeUnconfirmed && !assessment.instructorRecorded ? "neutral" : gradeCaution ? "warning" : outcome.tone}`}>{assessment.ruleScopeUnconfirmed && !assessment.instructorRecorded ? "Previously recorded: " : ""}{outcome.label}{gradeCaution && <> · {automaticGradeChip(row as CriterionResultOut)}</>}</span><ImportanceBand importance={row.weight_importance} /></div>{rubricLine(row.criterion_id)}<h3 id={criterionRecordId(checkRunId, row.criterion_id)} tabIndex={-1}>{row.text}</h3>
              {/* The level as one chip, and how much was quoted for it. */}
              <div className="signal-rv-card-facts">{levelPointSteps(row.level) && <LevelChip model={levelPointSteps(row.level)} />}{!automaticShown && <EvidenceCount count={row.evidence.length} />}</div>{!publicView && <PanelLevelsLine levels={(row as CriterionResultOut).panel_levels} />}</>}{automaticRow && automaticGradeLines(row as CriterionResultOut).length > 0 && <p className="signal-grade-evidence"><strong>{GRADE_EVIDENCE_COPY.label}</strong> {gradeEvidenceValue(row.evidence)}</p>}{gradeCaution && <p className="signal-grade-caution"><span aria-hidden="true">{"⚠"}</span>{gradeCaution}</p>}{automaticShown && publicView && automaticGradeLines(row as CriterionResultOut).map((line) => <p key={line} className="signal-resolution-note">{line}</p>)}{/* The chip and the hatched steps already say the grade is proposed; how it was chosen is one click away. */}
              {automaticShown && !publicView && <Disclosure summary="How this grade was chosen" summaryLabel={`How this grade was chosen: ${row.text}`} className="signal-rv-inline-info"><div className="signal-copy-flow">{automaticGradeLines(row as CriterionResultOut).map((line) => <p key={line} className="signal-resolution-note">{line}</p>)}{!row.resolution && automaticGradePasses(row as CriterionResultOut) && <p className="signal-resolution-note">{automaticGradePasses(row as CriterionResultOut)}</p>}</div></Disclosure>}{!publicView && !row.resolution && flagsQuery.data && automaticGradeLines(row as CriterionResultOut).length > 0 && <RelatedFindings evidence={row.evidence} flags={flagsQuery.data} findingsTo={findingsTo} criterionText={row.text} />}{assessment.ruleScopeUnconfirmed && !assessment.instructorRecorded && <RuleScopeNotice />}{!publicView && row.resolution && <p className="signal-resolution-note"><strong>Recorded earlier by the instructor</strong></p>}{!publicView && row.resolution?.type === "needs_document" && <p className="signal-resolution-note">{CRITERION_EXCLUSION_COPY.recorded}. {CRITERION_EXCLUSION_COPY.noGrade}</p>}{!publicView && row.resolution && <>{row.resolution.type !== "needs_document" && <p className="signal-resolution-note"><strong>Recorded grade:</strong> {recordedGradeLabel(row)}</p>}<p className="signal-resolution-note"><strong>Instructor reason:</strong> {recordedInstructorComment(row.resolution.type, row.resolution.reason) ?? "No instructor reason is available in this record."}</p></>}{/* BUG-065: this summary repeats verbatim once per row -- a screen-reader
                links/buttons list can't tell them apart without a per-criterion
                accessible name, same fix already applied to the flag "Review
                evidence" links and the escalation resolve-button groups. */}
              {assessment.ruleScopeUnconfirmed && assessment.instructorRecorded && <RuleScopeNotice earlier />}
              {/* V-108: the automatic grading's explanation, closed and apart from evidence. Instructor rows only. */}
              {!publicView && <AiSuggestionDisclosure suggestion={(row as CriterionResultOut).ai_suggestion} skippedReason={(row as CriterionResultOut).ai_suggestion_skipped_reason} level={row.level} criterionText={row.text} />}
              {detailsInDialog && !publicSelection ? <>
                {detailsNote(assessment.summary) && <p className="signal-field-hint signal-result-card__details-note">{detailsNote(assessment.summary)}</p>}
                <Button id={evidenceSummaryId} variant="secondary" className="signal-result-card__details" aria-haspopup="dialog"
                  aria-label={`${detailsLabel(assessment.summary)}, ${row.text}`} onClick={() => setOpenDetails(row.criterion_id)}>{detailsLabel(assessment.summary)}</Button>
                {openDetails === row.criterion_id && <Dialog size="lg" className="signal-criterion-details-dialog" title={<>{detailsLabel(assessment.summary)}<span className="signal-dialog__subtitle">{row.text}</span></>}
                  returnFocusTarget={() => document.getElementById(evidenceSummaryId)}
                  onClose={() => setOpenDetails(null)}>{dialogBody}</Dialog>}
              </> : publicSelection ? dialogBody : <AssessmentBody><summary id={evidenceSummaryId} aria-label={`${assessment.summary}: ${row.text}`}>{assessment.summary}</summary>{evidenceBody}</AssessmentBody>}</li>;
      })}</ol> : updating ? <p>Recorded results are updating.</p> : <div className="signal-desk-empty"><h3>No criterion records in this section</h3><p>No criterion records are shown here. Review the other report sections for unresolved criteria and assessment limits.</p></div>}
    </section>
  );
}
