import { pendingCriterionSourceAction } from "./criterionSourceReturn";
import { WorkflowLink as Link } from "../routing/WorkflowLink";
import { reportAssessmentNotices } from "../domain/reportAssessmentContext";
import { ReportAssessmentContext } from "./ReportAssessmentContext";
import { ReviewDeskReturnLink } from "../routing/ReviewDeskReturnLink";
import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { ApiError } from "../api/client";
import { groupDisplayName, manuscriptIdentity } from "../domain/manuscriptLabel";
import { DECISION_LABEL, DECISION_TONE } from "../domain/decisionTone";
import { pendingRouteReturnElement, rememberRouteReturnFocus, useRouteFocus } from "../routing/useRouteFocus";
import { auditDestination, validAuditReviewOrigin } from "../routing/auditReturn";
import { AUDIT_RETURN } from "../config/signalRoutes";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { CoverageStatement } from "../ui/CoverageStatement";
import { ReadinessBand } from "../ui/ReadinessBand";
import { SignalCriteriaResults, SignalFlagsPanel } from "./SignalReviewSections";
import { DecisionRecord } from "./SignalDecisionPanel";
import { workspaceStepPath } from "./reviewStep";
import { SignalShareDialog } from "./SignalShareDialog";
import { coverageItems } from "./reportCoverage";
import { unconfirmedAutomaticRuleRows } from "../domain/ruleScope";
import { RuleScopeSummary } from "./RuleScopeNotice";
import { isOptionalComparisonLead } from "../domain/comparisonLeadIdentity";
import { useEscalatedItems, useFlags, useReport } from "./useReport";
import { useShareLink } from "./useShare";
import { FigureReadingsSummary } from "./FigureReadings";
import { ReportReadNotice } from "./ReportReadNotice";
import { usableReport } from "./reportReadState";
import { useReportPdfExportAction } from "./useReportPdfExportAction";
import { REPORT_SECTION_TARGETS } from "./reportSectionNavigation";
import { claimFocusContinuation, type FocusContinuation } from "../routing/focusContinuation";
import { reviewDeskDestination } from "../routing/reviewDeskReturn";
import { EmptyState } from "../ui/EmptyState";
import { uncountedHighLine } from "../domain/readinessExclusion";
import { needsReviewReason } from "../domain/readinessHeadline";
import { isUncountedRecencyNote } from "../domain/findingSummary";
import { isLegacyUndecided } from "../domain/undecidedPairs";
import { PageHeader } from "../ui/PageHeader";
import { Tabs } from "../ui/Tabs";
import { Panel } from "../ui/Panel";
import { ProcessStepper } from "../ui/ProcessStepper";
import { buildProcessSteps, panelProcessFacts } from "../domain/processSteps";
import { PanelScoresPanel } from "./PanelScoresPanel";
import { RubricPointsPanel, RubricSectionList } from "./RubricSections";
import { OutcomeRollup } from "./OutcomeRollup";
import { appliedRubricsText, rubricNameByCriterion } from "../rubric/rubricFacts";
import { Disclosure } from "../ui/Disclosure";
import { SeverityBand, StatusChip } from "../ui/StatusChip";
import { CriteriaProgressBar, PanelProgressBar, ReadinessBandLarge, ReportIcon, SummaryFact } from "./ReportVisuals";
import { criteriaProgress, openFindingSeverity, panelProgress } from "./reportVisualData";

type RecordTab = "grades" | "rubrics" | "outcomes" | "findings" | "images" | "limits";
const RECORD_TAB_PARAM = "section";
const RECORD_TABS: RecordTab[] = ["grades", "rubrics", "outcomes", "findings", "images", "limits"];

// The record below the summary is split into tabs. A section hash (Audit
// returns, the findings count, the limits link) or an older review_step
// address still opens the tab that holds its target.
function recordTab(search: string, hash: string): RecordTab {
  const target = hash.replace(/^#/, "");
  if (/^(?:criteria-results-heading|criterion-record-|judgment-revision-|signal-saved-source-)/.test(target)) return "grades";
  if (/^(?:integrity-signals|flags-heading|comparison-lead-)/.test(target)) return "findings";
  if (target === "coverage-statement-heading") return "limits";
  const params = new URLSearchParams(search);
  const named = params.get(RECORD_TAB_PARAM);
  if (named && (RECORD_TABS as string[]).includes(named)) return named as RecordTab;
  return params.get("review_step") === "findings" ? "findings" : "grades";
}


export function SignalReportPage() {
  const { checkRunId } = useParams<{ checkRunId: string }>();
  const id = Number(checkRunId);
  const location = useLocation();
  const navigate = useNavigate();
  const tab = recordTab(location.search, location.hash);
  function selectTab(next: RecordTab) {
    const params = new URLSearchParams(location.search);
    params.delete("review_step");
    params.set(RECORD_TAB_PARAM, next);
    // Switching tabs must not move the page; keep the instructor where they are.
    const scrollY = window.scrollY;
    void navigate({ pathname: location.pathname, search: params.toString(), hash: "" }, { replace: true, state: location.state, preventScrollReset: true });
    requestAnimationFrame(() => { window.scrollTo({ top: scrollY }); document.getElementById(`record-tab-${next}`)?.focus({ preventScroll: true }); });
  }
  const pendingJump = useRef<{ destination: string; target: string; scroll: boolean; focus: FocusContinuation } | undefined>(undefined);
  useEffect(() => () => pendingJump.current?.focus.dispose(), []);
  useLayoutEffect(() => {
    const intent = pendingJump.current;
    if (!intent || intent.destination !== location.pathname + location.search + location.hash) return;
    const target = document.getElementById(intent.target);
    if (!target || target.closest("[hidden]")) return;
    pendingJump.current = undefined;
    if (intent.focus.focus(target, { preventScroll: true }) && intent.scroll) target.scrollIntoView({ block: "start" });
  });
  function focusReportJumpTarget(event: MouseEvent<HTMLAnchorElement>, { scrollIntoView = true }: { scrollIntoView?: boolean } = {}) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.currentTarget;
    pendingJump.current?.focus.dispose();
    pendingJump.current = { destination: link.pathname + link.search + link.hash,
      target: decodeURIComponent(link.hash.slice(1)), scroll: scrollIntoView,
      focus: claimFocusContinuation(link) };
  }

  const { data, isPending, error, refetch, fetchStatus } = useReport(id);
  const report = usableReport(data, id, error);
  const readFailed = Boolean(report && error);
  const { data: shareLink } = useShareLink(id);
  const [shareOpen, setShareOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const exportErrorRef = useRef<HTMLDivElement>(null);
  const exportPdf = useReportPdfExportAction(id, exportErrorRef);
  const flagsQuery = useFlags(id);
  const pendingReviewQuery = useEscalatedItems(id);
  // Capture before route-focus consumes its registration on this navigation.
  const sourceReturnNavigation = useMemo(() => ({ key: location.key, action: pendingCriterionSourceAction(
    pendingRouteReturnElement(location.pathname + location.search), id) }), [id, location.pathname, location.search, location.key]);
  const pendingSourceReturn = sourceReturnNavigation.action;
  const pendingSourceSettled = Boolean(report && !error && fetchStatus === "idle"
    && pendingReviewQuery.isSuccess && !pendingReviewQuery.isError && pendingReviewQuery.fetchStatus === "idle");
  const [missingSourceAction, setMissingSourceAction] = useState(false);
  useEffect(() => {
    setMissingSourceAction(Boolean(pendingSourceReturn && pendingSourceSettled && !document.getElementById(pendingSourceReturn.elementId)));
  }, [pendingSourceReturn, pendingSourceSettled, pendingReviewQuery.data, report]);
  const auditOrigin = validAuditReviewOrigin(location.pathname + location.search + location.hash, id);
  const returningToAuditSection = Boolean(location.hash && auditOrigin
    && pendingRouteReturnElement(location.pathname + location.search) === auditOrigin.elementId);
  const sectionFocus = pendingRouteReturnElement(location.pathname + location.search);
  const returningToReportSection = REPORT_SECTION_TARGETS.some(target => target === sectionFocus);
  useRouteFocus("Readiness report - VERIDICAL", headingRef, undefined, pendingSourceReturn
    ? { prefix: pendingSourceReturn.elementId, pending: !pendingSourceSettled }
    : returningToAuditSection
    ? { prefix: auditOrigin!.elementId, pending: isPending || fetchStatus !== "idle" }
    : returningToReportSection ? { prefix: sectionFocus!, pending: isPending || fetchStatus !== "idle" }
    : { prefix: "comparison-lead-", pending: isPending || flagsQuery.isPending || flagsQuery.fetchStatus !== "idle" });

  const rubricNames = rubricNameByCriterion(report?.rubric_sections);
  const identity = report ? manuscriptIdentity(report.manuscript_group_label, report.manuscript_original_filename) : undefined;
  const limits = report ? coverageItems(report) : [];
  const scopeUnconfirmed = report ? unconfirmedAutomaticRuleRows(report.results).length > 0 : false;
  const findingsCurrent = flagsQuery.isSuccess && !flagsQuery.isError && flagsQuery.fetchStatus === "idle";
  const hasOpenFindings = findingsCurrent && flagsQuery.data?.some(flag => !isOptionalComparisonLead(flag) && !flag.overridden);
  const openFindingCount = findingsCurrent ? flagsQuery.data?.filter(flag => !isOptionalComparisonLead(flag) && !flag.overridden).length : undefined;
  const jumpTo = (hash: string) => {
    const params = new URLSearchParams(location.search);
    params.delete("review_step");
    return { pathname: location.pathname, search: params.toString(), hash };
  };
  // The report is the record; all review work happens in manuscript review,
  // which opens on the first step that still needs the instructor.
  const workRemains = Boolean(report && (report.pending_review_count > 0 || hasOpenFindings || !findingsCurrent || !report.decision));
  const reviewPath = reviewDeskDestination(`/report/${id}/document`, location);
  const criteria = report ? criteriaProgress(report) : undefined;
  const severity = flagsQuery.data ? openFindingSeverity(flagsQuery.data) : undefined;
  const highFindingsSearch = new URLSearchParams(location.search);
  highFindingsSearch.set("flags_view", "high");
  highFindingsSearch.delete("review_step");
  // BUG-516: a high-severity lead that readiness leaves out says why, beside the count.
  const uncountedHigh = flagsQuery.data?.filter(flag => !flag.overridden && flag.severity === "high" && flag.affects_readiness === false) ?? [];
  const highModule = flagsQuery.data?.find(flag => !flag.overridden && flag.severity === "high" && flag.affects_readiness !== false)?.check_kind;
  if (highModule) highFindingsSearch.set("module", highModule);

  return (
    <div className="signal-route signal-page-flow signal-report">
      <PageHeader
        title="Readiness report"
        headingRef={headingRef}
        headingId="readiness-report-heading"
        breadcrumb={[
          <ReviewDeskReturnLink key="parent">Manuscripts</ReviewDeskReturnLink>,
          report?.manuscript_group_label ? groupDisplayName(report.manuscript_group_label) : "Readiness report",
        ]}
        meta={report ? <>
          <span><strong>{report.subject?.basis === "confirmed_assignment_at_check" ? report.subject.title ?? report.manuscript_original_filename ?? identity?.primary : report.manuscript_original_filename ?? identity?.primary}</strong> · checked against {appliedRubricsText((report.rubric_sections ?? []).map((section) => section.title), report.rubric_title)}</span>
          {readFailed && <span>Last loaded result</span>}
        </> : undefined}
        actions={report ? (workRemains
          ? <ActionLink to={reviewPath} variant="brand">Continue review</ActionLink>
          : <ActionLink to={reviewPath} variant="secondary">Open review</ActionLink>) : undefined}
        purpose={report ? <>
          {report.subject?.basis !== "confirmed_assignment_at_check" && report.manuscript_group_label && <p className="signal-field-hint">Group: {groupDisplayName(report.manuscript_group_label)}</p>}
          {report.subject?.basis === "confirmed_assignment_at_check" && <p className="signal-field-hint">Group members: {report.subject.member_names.join(", ") || "Not recorded"}. Recorded when this check began.</p>}
          {/* The title follows the group's saved record; the one recorded at check time stays visible. */}
          {report.subject?.basis === "confirmed_assignment_at_check" && report.subject.title_at_check && <p className="signal-field-hint">Title when this check began: {report.subject.title_at_check}</p>}
        </> : undefined}
      />

      {report && <Panel label="Where this manuscript stands" flow="none">
        <ProcessStepper density="full" steps={buildProcessSteps({
          rubric: { confirmed: true, href: "/rubric" },
          manuscript: { state: "ready", href: "/dashboard" },
          check: { status: "done", href: `/checks/${id}` },
          // Open findings are counted only once their list has loaded.
          review: { pendingCriteria: report.pending_review_count, openFindings: openFindingCount, href: `/report/${id}/document` },
          panel: panelProcessFacts(report.panel_summary, id),
          result: { decision: report.decision, href: report.decision ? `/report/${id}` : workspaceStepPath(id, "decision") },
        })} />
      </Panel>}

      {isPending && !report ? (
        <div role="status" aria-live="polite" aria-busy="true" className="signal-desk-loading"><span>Loading the readiness report…</span><i /><i /></div>
      ) : !report ? (
        error instanceof ApiError && error.code === "conflict"
          ? <Alert title="This report is not ready yet" tone="info" role="alert"><ActionLink to={`/checks/${id}`} variant="secondary">View check progress</ActionLink></Alert>
          : error instanceof ApiError && error.status === 404
            // Trying again cannot bring back a report that was never there.
            ? <Alert title="This report does not exist" tone="error" role="alert"><p>No report is recorded at this address, or it belongs to another account.</p><ReviewDeskReturnLink variant="secondary" direction="back">Back to Manuscripts</ReviewDeskReturnLink></Alert>
            : <Alert title="Could not load this report" tone="error" role="alert"><p>{error instanceof ApiError ? error.message : "Try again."}</p><Button variant="secondary" onClick={() => refetch()}>Try again</Button></Alert>
      ) : (
        <>
          {readFailed && <ReportReadNotice retrying={fetchStatus === "fetching"} onRetry={() => { void refetch(); }} />}
          <p role="status" aria-live="polite" className={missingSourceAction ? undefined : "signal-visually-hidden"}>{missingSourceAction ? "The original source action is no longer available. Review the current report below." : ""}</p>
          {/* The summary: the band, then each fact that feeds a decision drawn
              once, so the page can be read before it is read through. */}
          <section className="signal-rv-summary" aria-labelledby="readiness-band-heading" aria-describedby={readFailed ? "report-read-failure" : undefined}>
            <div className="signal-rv-summary__band">
              <p className="signal-section-kicker">{readFailed ? "Last loaded readiness band" : scopeUnconfirmed ? "Saved readiness band" : "VERIDICAL readiness band"}</p>
              <h2 id="readiness-band-heading"><ReadinessBandLarge status={report.status} /></h2>
              <p className="signal-rv-summary__reason">{report.reason ?? "This band is derived from the recorded criterion outcomes and integrity signals. Review the evidence below before deciding."}</p>
              <RuleScopeSummary rows={report.results} checkRunId={id} />
              <div className="signal-control-cluster signal-report-task-actions">
                {limits.length > 0 && <Link className="signal-rv-limit-link" to={jumpTo("coverage-statement-heading")} onClick={focusReportJumpTarget}>
                  <ReportIcon name="limits" size={16} />{limits.length} assessment {limits.length === 1 ? "limit" : "limits"}</Link>}
              </div>
              {(needsReviewReason(report) || report.readiness_basis) && <Disclosure summary="What this band is based on">
                <div className="signal-copy-flow">
                  {needsReviewReason(report) && <p className="signal-report-hero__reason-line"><strong>{needsReviewReason(report)}</strong></p>}
                  {report.readiness_basis && <p className="signal-report-hero__basis">{report.readiness_basis}</p>}
                </div>
              </Disclosure>}
            </div>
            <dl className="signal-rv-summary__facts">
              <SummaryFact label="Criteria">
                <CriteriaProgressBar model={criteria!} />
                <p className="signal-rv-fact__figure"><strong>{report.pending_review_count}</strong> waiting for you</p>
              </SummaryFact>
              <SummaryFact label="Open findings">
                {/* Counted the way the Findings filters count them, once the list has loaded. */}
                {severity ? <span className="signal-rv-severity-row">
                  <SeverityBand severity="high" count={severity.high} />
                  <SeverityBand severity="med" count={severity.med} />
                  <SeverityBand severity="low" count={severity.low} />
                </span> : <span className="signal-field-hint">Loading findings</span>}
                <p className="signal-rv-fact__figure">
                  {report.unresolved_high_flag_count > 0 ? (
                    <Link
                      to={{ pathname: location.pathname, search: highFindingsSearch.toString(), hash: "integrity-signals" }}
                      onClick={(event) => focusReportJumpTarget(event, { scrollIntoView: true })}
                      className="signal-report-hero__kpi-link"
                      aria-label={`Open high-severity findings counted for readiness: ${report.unresolved_high_flag_count}. Show the High severity filter, including review leads that are not scored.`}
                    >
                      {report.unresolved_high_flag_count}
                      <span aria-hidden="true"> →</span>
                    </Link>
                  ) : <strong>{report.unresolved_high_flag_count}</strong>} High counted for readiness
                </p>
                {uncountedHigh.length > 0 && <p className="signal-field-hint signal-report-hero__kpi-note">{uncountedHighLine(uncountedHigh)}</p>}
              </SummaryFact>
              {report.panel_summary && <SummaryFact label="Panel score sheets">
                <PanelProgressBar model={panelProgress(report.panel_summary)} />
              </SummaryFact>}
              <SummaryFact label="Instructor decision">
                {report.decision
                  ? <StatusChip tone={DECISION_TONE[report.decision]}>{DECISION_LABEL[report.decision]}</StatusChip>
                  : <StatusChip icon="clock">Not recorded</StatusChip>}
              </SummaryFact>
            </dl>
          </section>
          {/* A rubric's own points sit in their own panel, never in the band's (D-038). */}
          <RubricPointsPanel sections={report.rubric_sections ?? []} />
          {/* The panel's scores: apart from the band and from the instructor's points. */}
          <PanelScoresPanel summary={report.panel_summary} checkRunId={id} />

            <div className="signal-attached-flow signal-report-tools">
              <div className="signal-report-actions signal-control-cluster">
                <ActionLink id={`${AUDIT_RETURN.actionPrefix}${id}`} to={auditDestination(id, location)} variant="secondary" onClick={event => {
                  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  const origin = validAuditReviewOrigin(location.pathname + location.search + location.hash, id);
                  if (origin) rememberRouteReturnFocus(origin.focusPath, auditDestination(id, location), origin.elementId, { fallbackElementId: origin.fallbackElementId, scrollBlock: origin.scrollBlock });
                }}>View history</ActionLink>
                <Button variant="secondary" aria-describedby="report-export-accessibility-note" aria-busy={exportPdf.isPending || undefined} aria-disabled={exportPdf.isPending || undefined} onClick={event => exportPdf.start(event.currentTarget)}>{exportPdf.isPending ? "Preparing PDF" : "Export PDF"}</Button>
                <Button variant="secondary" onClick={() => setShareOpen(true)}>{shareLink ? "Manage active share link" : "Share report"}</Button>
              </div>
              <p id="report-export-accessibility-note" className="signal-field-hint">Downloaded PDFs are not optimized for screen readers. Use this on-screen report for accessible review.</p>
              <p role="status" aria-live="polite" className="signal-visually-hidden">{exportPdf.isPending ? "Preparing PDF." : exportPdf.isReady ? "PDF is ready." : ""}</p>
              {exportPdf.isError && <div ref={exportErrorRef} tabIndex={-1}><Alert title="Could not export this report" tone="error" role="alert">{exportPdf.error instanceof ApiError ? exportPdf.error.message : "Try again."}</Alert></div>}
            </div>
          <ReportAssessmentContext notices={reportAssessmentNotices(report, "report")} />
          <div className="signal-report-summary-row">
          <section id="review-criteria" tabIndex={-1} className={report.pending_review_count > 0 ? "signal-review-section signal-review-section--attention" : "signal-review-section"} aria-labelledby="report-pending-heading">
            <div className="signal-review-section__heading"><div><p className="signal-section-kicker">{report.pending_review_count > 0 ? "Waiting for you" : "Criteria"}</p><h2 id="report-pending-heading">Criteria needing your judgment</h2></div><span>{report.pending_review_count} {report.pending_review_count === 1 ? "criterion" : "criteria"}</span></div>
            <div className="signal-review-section__body">
              {report.pending_review_count > 0 ? <>
                <p className="signal-field-hint">No accepted grade yet: grade these in the review, beside the manuscript.</p>
                {pendingReviewQuery.data && pendingReviewQuery.data.length > 0 && <ul className="signal-chip-list">{pendingReviewQuery.data.map(item => <li key={item.check_result_id}>{rubricNames.has(item.criterion_id) ? `${rubricNames.get(item.criterion_id)}: ` : ""}{item.criterion_text}</li>)}</ul>}
              </> : <EmptyState title="Nothing waiting for you"><p>Every criterion has a recorded grade or assessment limit.</p></EmptyState>}
            </div>
          </section>
          <DecisionRecord report={report} />
          </div>
          <section className="signal-report-record" aria-label="Report record">
            <Tabs
              label="Report record sections"
              idPrefix="record"
              activation="automatic"
              value={tab}
              onChange={selectTab}
              tabs={[
                { id: "grades", label: "Criterion records", count: report.results.length },
                ...(report.rubric_sections?.length ? [{ id: "rubrics" as const, label: "Rubric points", count: report.rubric_sections.length }] : []),
                ...(report.rubric_sections?.length ? [{ id: "outcomes" as const, label: "Student Outcomes", count: report.so_rollup?.length ?? 0 }] : []),
                { id: "findings", label: "Integrity findings", count: flagsQuery.data ? flagsQuery.data.filter(flag => !isOptionalComparisonLead(flag) && !isUncountedRecencyNote(flag) && !isLegacyUndecided(flag)).length : undefined },
                { id: "images", label: `Image descriptions (${report.figure_readings?.filter((item) => item.status === "available").length ?? 0} of ${report.figure_readings?.length ?? 0})` },
                { id: "limits", label: "Assessment limits", count: limits.length },
              ]}
            />
            <div role="tabpanel" id="record-panel-grades" aria-labelledby="record-tab-grades" hidden={tab !== "grades"}>
              <SignalCriteriaResults results={report.results} checkRunId={report.check_run_id} detailsInDialog readOnly rubricNames={rubricNames} />
            </div>
            {report.rubric_sections?.length ? <>
              <div role="tabpanel" id="record-panel-rubrics" aria-labelledby="record-tab-rubrics" hidden={tab !== "rubrics"}>
                <RubricSectionList sections={report.rubric_sections} checkRunId={report.check_run_id} readinessBasis={report.readiness_basis} />
              </div>
              <div role="tabpanel" id="record-panel-outcomes" aria-labelledby="record-tab-outcomes" hidden={tab !== "outcomes"}>
                <OutcomeRollup report={report} />
              </div>
            </> : null}
            <div role="tabpanel" id="record-panel-findings" aria-labelledby="record-tab-findings" hidden={tab !== "findings"}>
              <SignalFlagsPanel checkRunId={report.check_run_id} unresolvedHighFlagCount={report.unresolved_high_flag_count} originalityScope={report.originality_scope} statisticalScope={report.statistical_check_scope} active={tab === "findings"} />
            </div>
            <div role="tabpanel" id="record-panel-images" aria-labelledby="record-tab-images" hidden={tab !== "images"}>
              {report.figure_readings?.length ? <FigureReadingsSummary readings={report.figure_readings} checkRunId={report.check_run_id} />
                : <EmptyState title="No image descriptions"><p>This check saved no image descriptions. Images without a description are not treated as passed.</p></EmptyState>}
            </div>
            <div role="tabpanel" id="record-panel-limits" aria-labelledby="record-tab-limits" hidden={tab !== "limits"} className="signal-group-flow signal-report-notices">
              {report.previous_status && <section className="signal-report-history" aria-label="Previous check comparison"><span>Previous run</span><ReadinessBand status={report.previous_status} /><span aria-hidden="true">→</span><span>Current run</span><ReadinessBand status={report.status} /><p>Bands come from separate historical runs. Open History for the underlying reproducible values.</p></section>}
              {limits.length > 0 ? <CoverageStatement
                state="partial"
                headingId="coverage-statement-heading"
                heading="Assessment limits"
                intro="Unchecked content is not treated as passed: check these parts in the manuscript yourself before you decide."
                items={limits}
              /> : <EmptyState title="No assessment limits recorded"><p>The checks that ran did not record a coverage limit for this report.</p></EmptyState>}
            </div>
          </section>
        </>
      )}

      {shareOpen && report && <SignalShareDialog checkRunId={report.check_run_id} manuscriptLabel={identity?.primary ?? report.manuscript_group_label} onClose={() => setShareOpen(false)} />}
    </div>
  );
}
