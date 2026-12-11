// Screen 4l — public, read-only adviser view (F8.7). This is deliberately
// outside the authenticated workspace and exposes only the public contract.
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { ApiError } from "../api/client";
import { DECISION_LABEL } from "../domain/decisionTone";
import { reportResult, resultByline } from "../domain/panelStatus";
import { RubricPointsPanel } from "./RubricSections";
import type { RubricSection } from "../api/types";
import { UNGROUPED_LABEL, manuscriptIdentity } from "../domain/manuscriptLabel";
import { isUnresolvedSharedCriterion } from "../domain/sharedCriterionReview";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { ActionLink } from "../ui/ActionLink";
import { SignalMark, SignalWordmark } from "../ui/SignalMark";
import { SignalCriteriaResults, SignalPublicFlags } from "./SignalReviewSections";
import { useSharedReport } from "./useShare";
import { RuleScopeSummary } from "./RuleScopeNotice";
import { unconfirmedAutomaticRuleRows } from "../domain/ruleScope";
import { SharedAssessmentContext } from "./SharedAssessmentContext";
import { SharedEvidencePacket, useSharedEvidenceManifest } from "./SharedEvidencePacket";
import { INTEGRITY_MODULES, IntegrityModuleNavigation, IntegrityModuleSummary, selectedIntegrityModule } from "./IntegrityModules";
import { SharedLeftOut } from "./SharedLeftOut";
import { sharedCountLabel, sharedFindingsIntro, sharedModuleStatus, sharedModuleTone } from "./sharedModuleStatus";
import { AgreementScopeSummary } from "./AgreementCheckScope";
import { countInconsistencies, isInterrupted } from "../domain/agreementScope";
import { CitationSourceLinks } from "../flags/CitationSourceLinks";
import { CitationComparison } from "../flags/CitationComparison";
import { isLegacyUndecided } from "../domain/undecidedPairs";
import { UndeterminedPairs } from "./UndeterminedPairs";
import { selectedCriterionId } from "./criterionReviewNavigation";
import { criterionRecordId } from "./savedJudgment";
import { clusterFlagFindings } from "./flagClusters";
import { problemLabel } from "../domain/problemLabel";
import { COMPARISON_LEAD_COPY, isOptionalComparisonLead } from "../domain/comparisonLeadIdentity";
import { notCountedLabel } from "../domain/findingSummary";
import { readinessExclusionLine } from "../domain/readinessExclusion";
import { severityLabel } from "../domain/severity";
import { CITATION_HISTORY_TITLE } from "../domain/citationHistory";
import { instructorAnchor } from "../domain/sourceAnchor";
import { resultDisplay } from "../domain/resultDisplay";
import { claimFocusContinuation, type FocusContinuation } from "../routing/focusContinuation";
import { QUIET_ROUTE_CHANGE } from "../routing/RouteAnnouncer";
import { matchedRecords, recordList } from "../domain/matchedRecords";

function useNoindexMeta() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);
}

function SharedChrome({ children, reportAvailable = true }: { children: ReactNode; reportAvailable?: boolean }) {
  return (
    <div className="signal-theme signal-shared-shell">
      <a href="#main-content" className="signal-skip-link">Skip to main content</a>
      <header className="signal-shared-topbar"><Link to="/" className="signal-brand-link signal-on-dark" aria-label="VERIDICAL home"><SignalMark inverse /><SignalWordmark inverse /></Link><span>Faculty shared view</span></header>
      {reportAvailable && <p className="signal-shared-readonly"><strong>Read-only shared report.</strong> No account is required, and nothing on this page can be edited.</p>}
      <main id="main-content" tabIndex={-1} className="signal-shared-main">{children}</main>
      <footer className="signal-shared-footer"><div className="signal-shared-footer__inner"><p>VERIDICAL is a BSIT capstone project at the Technological Institute of the Philippines, Manila. It is not an official T.I.P. system.</p><p>The assessment shows the report's current state. Additional shared detail is shown only while its saved assessment revision matches. The link is not indexed by search engines; treat it as private to its recipients.</p></div></footer>
    </div>
  );
}

export function AdviserViewPage() {
  const { token } = useParams<{ token: string }>();
  const location = useLocation();
  const { data, isPending, isError, error } = useSharedReport(token ?? "");
  const evidence = useSharedEvidenceManifest(token ?? "", Boolean(data) && !isError);
  const [params, setParams] = useSearchParams();
  const selectedModule = selectedIntegrityModule(params.get("module"));
  const selectedSection = params.get("section") === "findings" ? "findings" : "grades";
  const requestedCriterion = selectedCriterionId(params.get("criterion"));
  const pendingFocus = useRef<{ target: string; claim: FocusContinuation } | undefined>(undefined);
  // BUG-680: choosing a check keeps focus on its button; this says what the
  // panel below now shows. Cleared first so pressing the same check again
  // is announced again.
  const [checkShown, setCheckShown] = useState<string | null>(null);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    const target = document.getElementById(pending.target);
    if (!target || target.closest("[hidden]")) return;
    pendingFocus.current = undefined;
    // Scroll only when the target is out of view, so choosing a criterion or a
    // finding does not jump the page.
    if (pending.claim.focus(target, { preventScroll: true })) target.scrollIntoView({ block: "nearest" });
  });
  useEffect(() => () => pendingFocus.current?.claim.dispose(), []);
  const follow = (trigger: HTMLElement, target: string) => {
    pendingFocus.current?.claim.dispose();
    pendingFocus.current = { target, claim: claimFocusContinuation(trigger) };
  };
  function focusSharedSection(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    follow(event.currentTarget, event.currentTarget.hash.slice(1));
  }
  const sectionSearch = (section: "grades" | "findings", criterion?: number) => {
    const next = new URLSearchParams(params);
    next.set("section", section);
    if (criterion !== undefined) next.set("criterion", String(criterion));
    return next;
  };
  const headingRef = useRef<HTMLHeadingElement>(null);
  const errorRef = useRef<HTMLHeadingElement>(null);
  useNoindexMeta();

  useEffect(() => {
    document.title = "Readiness report (shared) - VERIDICAL";
  }, []);
  useEffect(() => {
    if (isError) errorRef.current?.focus();
  }, [isError]);

  if (isPending) return <SharedChrome><div className="signal-shared-route signal-page-flow"><header className="signal-route-header"><div><p className="signal-eyebrow">Shared faculty review</p><h1 ref={headingRef} tabIndex={-1}>Readiness report</h1></div></header><div role="status" aria-live="polite" aria-busy="true" className="signal-desk-loading"><span>Loading shared report…</span><i /><i /></div></div></SharedChrome>;

  if (isError || !data) {
    const notFound = error instanceof ApiError && error.code === "not_found";
    const gone = error instanceof ApiError && error.code === "gone";
    const title = notFound ? "Link not found" : gone ? "Link no longer available" : "Could not load this report";
    const message = error instanceof ApiError && (notFound || gone) ? error.message : "This shared report could not be loaded right now.";
    return <SharedChrome reportAvailable={false}><div className="signal-shared-route signal-page-flow signal-shared-error"><header className="signal-route-header"><div><p className="signal-eyebrow">Shared faculty review</p><h1 ref={errorRef} tabIndex={-1}>{title}</h1></div></header><Alert title={message} tone="error" role="alert">{notFound || gone ? "Contact the instructor who sent this link if you believe it should still be available." : <Button variant="secondary" onClick={() => window.location.reload()}>Reload</Button>}</Alert></div></SharedChrome>;
  }

  const { report, flags: savedFlags } = data;
  // Undecided agreement pairs make no claim; they are counted apart from findings.
  const flags = savedFlags.filter(flag => !isLegacyUndecided(flag));
  const agreementModule = report.integrity_modules?.find(module => module.check_kind === "internal_agreement");
  const undecidedCount = (agreementModule?.undetermined?.count ?? 0)
    + savedFlags.filter(isLegacyUndecided).length;
  const manifest = !evidence.isError && evidence.fetchStatus === "idle"
    && evidence.data?.assessment_revision === report.assessment_revision
    && Number.isInteger(report.assessment_revision) ? evidence.data : undefined;
  const moduleFlags = flags.filter(flag => flag.check_kind === selectedModule);
  const findingGroups = clusterFlagFindings(moduleFlags);
  const selectedModuleRecord = report.integrity_modules?.find(saved => saved.check_kind === selectedModule);
  const leadCount = findingGroups.filter(group => isOptionalComparisonLead(group.flags[0])).length;
  const selectedCoverage = report.integrity_coverage?.find(item => item.check_kind === selectedModule);
  const leftOut = selectedModuleRecord?.state === "partial" || selectedModuleRecord?.state === "incomplete";
  const sharedStatus = sharedModuleStatus({ kind: selectedModule, state: selectedModuleRecord?.state ?? "not_recorded", findings: findingGroups.length - leadCount, leads: leadCount,
    coverageReason: selectedModuleRecord?.coverage_reason,
    coverageListed: Boolean(selectedCoverage) && leftOut,
    nothingCompared: Boolean(report.originality_scope?.not_compared_reason),
    coverageShownElsewhere: Boolean(selectedModuleRecord?.agreement_scope) || (selectedModule === "originality_reuse" && Boolean(report.originality_scope)) || (selectedModule === "statistical_forensics" && Boolean(report.statistical_check_scope)),
    detailSnapshot: data.detail_snapshot });
  const requestedFinding = selectedCriterionId(params.get("finding"));
  const requestedGroupIndex = findingGroups.findIndex(group => group.flags.some(flag => flag.id === requestedFinding));
  const selectedGroupIndex = Math.max(0, requestedGroupIndex);
  const selectedGroup = findingGroups[selectedGroupIndex];
  const selectedFlag = selectedGroup?.flags.find(flag => flag.id === requestedFinding) ?? selectedGroup?.flags[0];
  const selectedLocationIndex = selectedGroup?.flags.findIndex(flag => flag.id === selectedFlag?.id) ?? -1;
  // A location within the same finding keeps focus where it is.
  const selectLocation = (id: number) => {
    const next = new URLSearchParams(params);
    next.set("finding", String(id));
    setParams(next);
  };
  const selectFinding = (trigger: HTMLElement, id: number) => {
    follow(trigger, "shared-selected-finding-heading");
    const next = new URLSearchParams(params);
    next.set("finding", String(id));
    setParams(next);
  };
  const details = data.detail_snapshot === "current" ? data.finding_details ?? [] : [];
  const identity = manuscriptIdentity(report.manuscript_group_label, report.manuscript_original_filename);
  const pendingCount = report.results.filter(isUnresolvedSharedCriterion).length;
  const result = reportResult(report);
  const scopeUnconfirmed = unconfirmedAutomaticRuleRows(report.results, true).length > 0;
  const requestedIndex = report.results.findIndex(row => row.criterion_id === requestedCriterion);
  const selectedIndex = requestedIndex < 0 ? 0 : requestedIndex;
  const selectedCriterion = report.results[selectedIndex];
  const selectCriterion = (trigger: HTMLElement, index: number) => {
    const row = report.results[index];
    if (!row) return;
    follow(trigger, criterionRecordId(report.check_run_id, row.criterion_id));
    setParams(sectionSearch("grades", row.criterion_id));
  };

  return (
    <SharedChrome>
      <div className="signal-shared-route signal-page-flow">
        <header className="signal-route-header signal-shared-report-header"><div>
          <p className="signal-eyebrow">Shared readiness report</p>
          <h1 ref={headingRef} tabIndex={-1}>{report.subject?.basis === "confirmed_assignment_at_check" && report.subject.title ? report.subject.title : "Readiness report"}</h1>
          {/* Who and what the report is about, as labelled facts under the title. */}
          <dl className="signal-shared-report-facts">
            {report.subject?.basis === "confirmed_assignment_at_check"
              ? <div><dt>Group members</dt><dd>{report.subject.member_names.join(", ") || "Not recorded"} <span className="signal-field-hint">(recorded when this check began)</span></dd></div>
              : <div><dt>{report.manuscript_group_label === UNGROUPED_LABEL && report.manuscript_original_filename ? "Manuscript" : "Group"}</dt><dd>{identity.primary}</dd></div>}
            {report.subject?.basis === "confirmed_assignment_at_check" && report.subject.title_at_check && (
              <div><dt>Title when checked</dt><dd>{report.subject.title_at_check}</dd></div>
            )}
            <div><dt>Rubric</dt><dd>{report.rubric_title}</dd></div>
          </dl>
        </div></header>
        {data.detail_snapshot === "stale" && <Alert title="Additional shared detail needs a new link" tone="info">The assessment changed after these details were shared. Ask the instructor to regenerate the link for the current explanations and identity.</Alert>}

        <SharedAssessmentContext report={report} />

        <section className="signal-shared-verdict" aria-labelledby="shared-band-heading"><div><p className="signal-section-kicker">{scopeUnconfirmed ? "Saved readiness band" : "System's suggested band"}</p><h2 id="shared-band-heading">{report.status === "ready" ? "Ready" : report.status === "conditionally_ready" ? "Conditionally Ready" : report.status === "not_ready" ? "Not Ready" : "Needs Review"}</h2><p>{report.reason ?? "This band comes from the recorded criterion outcomes and integrity signals. It does not approve or block a defense."}</p><RuleScopeSummary rows={report.results} checkRunId={report.check_run_id} publicView linkToRecords={false} /></div><dl><div><dt>Without a system level</dt><dd>{pendingCount}</dd></div><div><dt>Recorded result</dt><dd>{result ? DECISION_LABEL[result.decision] : "Not recorded"}</dd></div></dl><div className="signal-control-cluster"><ActionLink to={{ pathname: location.pathname, search: sectionSearch("grades").toString(), hash: "criteria-results-heading" }} onClick={focusSharedSection} variant="secondary">Review criterion records</ActionLink><ActionLink to={{ pathname: location.pathname, search: location.search, hash: "shared-decision-heading" }} onClick={focusSharedSection} variant="quiet">Read final decision</ActionLink></div></section>
        <section className="signal-shared-decision" aria-labelledby="shared-decision-heading"><div><p className="signal-section-kicker">Panel authority</p><h2 id="shared-decision-heading" tabIndex={-1}>Final decision</h2></div>{result ? <><span className={`signal-decision signal-decision--${result.decision}`}>{DECISION_LABEL[result.decision]}</span><p>{resultByline(result)}. VERIDICAL did not make this decision.</p>{result.recorded_by_role === "panel_chair" && (result.missing_sheets ?? null) !== null || (result.missing_sheet_count ?? null) !== null ? <p><strong>Sheets not in when it was recorded:</strong> {(result.missing_sheets ?? []).length > 0 ? result.missing_sheets!.join(", ") : (result.missing_sheet_count ?? 0) > 0 ? String(result.missing_sheet_count) : "none, every sheet was in"}</p> : null}{result.note && <blockquote><strong>Note</strong><span>{result.note}</span></blockquote>}</> : <><p>No result has been recorded by the panel chair.</p><p>The band above is the system's suggestion for review, not an approval or block.</p></>}{report.system_reading_note && <p className="signal-field-hint">{report.system_reading_note}</p>}</section>

        <div role="tablist" aria-label="Shared report sections" className="signal-record-tabs">{(["grades", "findings"] as const).map(section =>
          <button key={section} type="button" role="tab" id={`shared-tab-${section}`} aria-selected={selectedSection === section} tabIndex={selectedSection === section ? 0 : -1}
            onClick={() => setParams(sectionSearch(section), { preventScrollReset: true })}
            onKeyDown={event => {
              if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
              event.preventDefault();
              const next = section === "grades" ? "findings" : "grades";
              setParams(sectionSearch(next), { preventScrollReset: true });
              requestAnimationFrame(() => document.getElementById(`shared-tab-${next}`)?.focus({ preventScroll: true }));
            }}>{section === "grades" ? "Grades" : "Findings"}</button>)}</div>
        {selectedSection === "grades" && (report.rubric_sections?.length ?? 0) > 0 && <RubricPointsPanel sections={report.rubric_sections as RubricSection[]} headingLevel={2} />}
        {selectedSection === "grades" ? <section className="signal-review-section signal-shared-grade-panel" aria-labelledby="shared-grade-navigation-heading">
          <header className="signal-review-section__heading"><div><p className="signal-section-kicker">System's suggested levels</p><h2 id="shared-grade-navigation-heading" tabIndex={-1}>Criterion records and supporting evidence</h2></div><span>{report.results.length} criteria</span></header>
          <p className="signal-review-section__intro">These levels are the system's suggestions. The panel's points above decide each rubric's result. Choose a criterion to read its explanation and the manuscript pages that support it.</p>
          {params.has("criterion") && requestedIndex < 0 && <p role="status">Requested criterion is unavailable. Showing the first shared criterion.</p>}
          <nav aria-label="Choose a shared criterion" className="signal-shared-criterion-choices">{report.results.map((row, index) => <Button key={row.criterion_id} variant="secondary" aria-pressed={index === selectedIndex} aria-controls="shared-selected-criterion" onClick={event => selectCriterion(event.currentTarget, index)}><strong>{row.text}</strong><span>{resultDisplay(row).label}</span></Button>)}</nav>
          {selectedCriterion ? <>
            {/* Announced from here, outside the item that is replaced on each move. */}
            <p role="status" className="sr-only">Criterion {selectedIndex + 1} of {report.results.length}: {selectedCriterion.text}</p>
            <div id="shared-selected-criterion" key={`${token}:${report.assessment_revision}:${manifest?.snapshot_id}:${selectedCriterion.criterion_id}`}>
              <SignalCriteriaResults results={[selectedCriterion]} checkRunId={report.check_run_id} publicView publicSelection={{ position: selectedIndex + 1, total: report.results.length, nav: <nav aria-label="Shared criterion navigation" className="signal-item-head__nav">
                <Button variant="secondary" disabled={selectedIndex === 0} onClick={event => selectCriterion(event.currentTarget, selectedIndex - 1)}>Previous criterion</Button>
                <Button variant="secondary" disabled={selectedIndex >= report.results.length - 1} onClick={event => selectCriterion(event.currentTarget, selectedIndex + 1)}>Next criterion</Button>
              </nav> }} renderEvidence={row => <SharedEvidencePacket embedded previewClosed key={`${token}:${manifest?.snapshot_id}:${row.criterion_id}`} token={token ?? ""} manifest={manifest} references={manifest?.references.filter(ref => ref.criterion_id === row.criterion_id) ?? []} fallback={row.evidence} context={{title: row.text, explanation: row.reasoning, recordedNote: row.reason}} />} />
            </div>
          </> : <p>No criterion records were shared.</p>}
        </section> : <section className="signal-review-section signal-shared-findings-panel" aria-labelledby="shared-findings-heading">
        <header className="signal-review-section__heading"><div><p className="signal-section-kicker">Integrity record</p><h2 id="shared-findings-heading" tabIndex={-1}>Findings</h2></div><span>{sharedCountLabel(clusterFlagFindings(flags).filter(group => !isOptionalComparisonLead(group.flags[0])).length, clusterFlagFindings(flags).filter(group => isOptionalComparisonLead(group.flags[0])).length)}</span></header>
        <p className="signal-review-section__intro">Choose a check to see what it covered and any possible inconsistencies it recorded. These are not grades. {sharedFindingsIntro(data.detail_snapshot)}</p>
        <IntegrityModuleNavigation selected={selectedModule} controls="shared-selected-module" modules={report.integrity_modules} hint={null}
          countLabels={Object.fromEntries(["internal_agreement", "citation_integrity", "statistical_forensics", "originality_reuse"].map(kind => {
            const groups = clusterFlagFindings(flags.filter(flag => flag.check_kind === kind));
            const leads = groups.filter(group => isOptionalComparisonLead(group.flags[0])).length;
            return [kind, sharedCountLabel(groups.length - leads, leads)];
          }))}
          counts={new Map(["internal_agreement", "citation_integrity", "statistical_forensics", "originality_reuse"].map(kind => [kind, flags.filter(flag => flag.check_kind === kind).length]))}
          onSelect={kind => {
            setCheckShown(null);
            // The panel says what changed itself, so the route announcer stays quiet.
            const next = new URLSearchParams(params); next.set("module", kind); next.delete("finding"); setParams(next, { state: QUIET_ROUTE_CHANGE });
            requestAnimationFrame(() => {
              setCheckShown(kind);
              // Zoomed in, the new panel can start below the fold: bring it into
              // view without moving focus off the button.
              const panel = document.getElementById("shared-selected-module");
              if (panel && panel.getBoundingClientRect().top > window.innerHeight) panel.scrollIntoView({ block: "nearest" });
            });
          }} />
        <p role="status" className="sr-only">{checkShown === selectedModule ? `Showing ${INTEGRITY_MODULES.find(item => item.kind === selectedModule)?.label}: ${sharedStatus.title}.` : ""}</p>
        <div id="shared-selected-module">
          {/* What to verify is said only when there is something to verify. */}
          {findingGroups.length > 0 ? <IntegrityModuleSummary kind={selectedModule} /> : <h3 className="signal-shared-check-title">{INTEGRITY_MODULES.find(item => item.kind === selectedModule)?.label}</h3>}
          <div className={`signal-shared-module-status signal-shared-module-status--${sharedModuleTone(selectedModuleRecord?.state ?? "not_recorded")}`} role="note">
            <p className="signal-shared-module-status__kicker">What this check found</p>
            <p className="signal-shared-module-status__headline">{sharedStatus.title}</p>
            <ul>{sharedStatus.points.map(point => <li key={point}>{point}</li>)}</ul>
            {leftOut && selectedCoverage && <SharedLeftOut key={selectedModule} coverage={selectedCoverage} all={report.integrity_coverage ?? []}
              originalityNotCompared={selectedModule === "originality_reuse" && Boolean(report.originality_scope?.not_compared_reason)} />}
          </div>
          {selectedModule === "internal_agreement" && agreementModule?.agreement_scope && <AgreementScopeSummary scope={agreementModule.agreement_scope}
            findings={countInconsistencies(moduleFlags)} undecided={undecidedCount}
            compared={agreementModule.undetermined?.compared_count ?? null}
            interrupted={isInterrupted(agreementModule.agreement_scope, agreementModule.state)} />}
          {params.has("finding") && requestedGroupIndex < 0 && <p role="status">Requested finding is unavailable in this module. Showing its first shared finding.</p>}
          <SignalPublicFlags framingOnly detailSnapshot={data.detail_snapshot} flags={moduleFlags} selectedRecordId={selectedFlag?.id} selectedModule={selectedModule} originalityScope={selectedModule === "originality_reuse" ? report.originality_scope : null} checkRunId={report.check_run_id} statisticalScope={selectedModule === "statistical_forensics" ? report.statistical_check_scope : null} />
          {/* The pairs behind the "not decided" count, as evidence to read. */}
          {selectedModule === "internal_agreement" && undecidedCount > 0 && <UndeterminedPairs shared checkRunId={report.check_run_id}
            undetermined={agreementModule?.undetermined} legacy={savedFlags.filter(isLegacyUndecided)}
            legacyPairs={new Map(details.flatMap(detail => detail.agreement_pair ? [[detail.id, detail.agreement_pair] as const] : []))}
            evidence={{ token: token ?? "", manifest, failed: evidence.isError }} />}
          {findingGroups.length > 0 && selectedGroup && selectedFlag && (() => {
            const lead = isOptionalComparisonLead(selectedFlag);
            const noun = findingGroups.some(group => isOptionalComparisonLead(group.flags[0])) ? "Item" : "Finding";
            const title = lead ? "Comparison lead" : selectedFlag.title ?? problemLabel(selectedFlag.problem_kind) ?? selectedFlag.criterion_text ?? "Possible inconsistency";
            const detail = details.find(saved => saved.id === selectedFlag.id);
            const flag = selectedFlag;
            return <>
              <div className="signal-field signal-shared-finding-picker"><label htmlFor="shared-finding-choice">Choose a finding or comparison lead</label>
                <select id="shared-finding-choice" aria-controls="shared-selected-finding" aria-describedby="shared-finding-count" value={selectedGroup.key} onChange={event => {
                  const group = findingGroups.find(item => item.key === event.target.value);
                  if (!group) return;
                  const next = new URLSearchParams(params);
                  next.set("finding", String(group.flags[0].id));
                  setParams(next, { replace: true });
                }}>{findingGroups.map((group, index) => <option key={group.key} value={group.key}>{index + 1}. {isOptionalComparisonLead(group.flags[0]) ? "Comparison lead" : group.flags[0].title ?? problemLabel(group.flags[0].problem_kind) ?? group.flags[0].criterion_text ?? "Possible inconsistency"}, {group.flags.length > 1 ? `${group.flags.length} locations` : instructorAnchor(group.flags[0].page_anchor ?? "") || "no recorded location"}</option>)}</select>
                <span id="shared-finding-count" className="signal-field-hint">{findingGroups.length} review item{findingGroups.length === 1 ? "" : "s"} in this check, from {moduleFlags.length} saved record{moduleFlags.length === 1 ? "" : "s"}.</span>
              </div>
              {/* Announced from here, outside the item that is replaced on each move. */}
              <p role="status" className="sr-only">{noun} {selectedGroupIndex + 1} of {findingGroups.length}: {title}{selectedGroup.flags.length > 1 ? `, location ${selectedLocationIndex + 1} of ${selectedGroup.flags.length}` : ""}</p>
              <article id="shared-selected-finding" className="signal-review-item signal-shared-finding" aria-labelledby="shared-selected-finding-heading" key={`${token}:${report.assessment_revision}:${manifest?.snapshot_id}:${selectedGroup.key}`}>
                <div className="signal-item-head">
                  <div className="signal-item-head__bar"><span className="signal-section-kicker">{noun} {selectedGroupIndex + 1} of {findingGroups.length}</span>
                    <nav aria-label="Shared finding navigation" className="signal-item-head__nav">
                      <Button variant="secondary" disabled={selectedGroupIndex === 0} onClick={event => selectFinding(event.currentTarget, findingGroups[selectedGroupIndex - 1].flags[0].id)}>Previous item</Button>
                      <Button variant="secondary" disabled={selectedGroupIndex >= findingGroups.length - 1} onClick={event => selectFinding(event.currentTarget, findingGroups[selectedGroupIndex + 1].flags[0].id)}>Next item</Button>
                    </nav></div>
                  <h3 id="shared-selected-finding-heading" tabIndex={-1} className="signal-item-head__title">{title}</h3>
                  <div className="signal-item-head__chips">
                    <span className={`signal-severity signal-severity--${flag.affects_readiness === false ? "low" : flag.severity}`}>{lead ? "Not scored" : flag.affects_readiness === false ? notCountedLabel(flag) : severityLabel(flag.severity)}</span>
                    {flag.overridden && <span className="signal-resolution-state">Dismissed</span>}
                  </div>
                  {lead ? <p className="signal-field-hint">{COMPARISON_LEAD_COPY.qualification}</p>
                    : readinessExclusionLine(flag) && <p className="signal-field-hint">{readinessExclusionLine(flag)}</p>}
                  {flag.citation_metadata_review_warning && <p className="signal-field-hint"><strong>{CITATION_HISTORY_TITLE}</strong></p>}
                  {flag.check_kind === "originality_reuse" && matchedRecords(flag).length > 0 && <p>Possible match with archived {matchedRecords(flag).length === 1 ? "manuscript" : "manuscripts"} {recordList(matchedRecords(flag))}</p>}
                  {flag.first_upload_context && <p className="signal-field-hint">First-upload context: the comparison archive was limited when this signal was created.</p>}
                </div>
                <section className="signal-item-section"><h4 className="signal-item-section__title">What the check found</h4>
              <p>{detail?.ai_reasoning ?? "No additional system explanation was saved with this link."}</p>
              {detail?.p_value_comparison && <dl><div><dt>Reported in manuscript</dt><dd>{detail.p_value_comparison.reported}</dd></div><div><dt>Recalculated by the check</dt><dd>{detail.p_value_comparison.recalculated}</dd></div></dl>}
              {detail?.citation_source_locator && <CitationSourceLinks flag={{ check_kind: flag.check_kind, ai_verdict_summary: detail.ai_verdict_summary, citation_source_locator: detail.citation_source_locator }} />}
              {detail && <CitationComparison headingLevel={5} flag={{ check_kind: flag.check_kind, ai_verdict_summary: detail.ai_verdict_summary, citation_metadata_comparison: detail.citation_metadata_comparison, citation_metadata_review_warning: detail.citation_metadata_review_warning }} />}
                </section>
                <section className="signal-item-section"><h4 className="signal-item-section__title">Quoted evidence</h4>
                  {selectedGroup.flags.length > 1 && <div className="signal-item-head__bar">
                    <span>Location {selectedLocationIndex + 1} of {selectedGroup.flags.length}: {instructorAnchor(selectedFlag.page_anchor ?? "")}</span>
                    <nav aria-label="Shared finding locations" className="signal-item-head__nav">
                      <Button variant="secondary" disabled={selectedLocationIndex === 0} onClick={() => selectLocation(selectedGroup.flags[selectedLocationIndex - 1].id)}>Previous location</Button>
                      <Button variant="secondary" disabled={selectedLocationIndex >= selectedGroup.flags.length - 1} onClick={() => selectLocation(selectedGroup.flags[selectedLocationIndex + 1].id)}>Next location</Button>
                    </nav></div>}
              <SharedEvidencePacket embedded token={token ?? ""} manifest={manifest} comparison={Boolean(detail?.agreement_pair || detail?.passage_pair)} references={manifest?.references.filter(ref => ref.flag_id === flag.id) ?? []}
                context={{ title: flag.title ?? problemLabel(flag.problem_kind) ?? flag.criterion_text ?? "Possible inconsistency", explanation: detail?.ai_reasoning ?? null, recordedNote: null }}
                fallback={detail?.agreement_pair ? [{ quote: detail.agreement_pair.intent_text, anchor: detail.agreement_pair.intent_anchor ?? "" }, { quote: detail.agreement_pair.outcome_text, anchor: detail.agreement_pair.outcome_anchor ?? "" }]
                  : detail?.passage_pair ? [{ quote: detail.passage_pair.own_excerpt, anchor: flag.page_anchor }, { quote: detail.passage_pair.matched_excerpt, anchor: "Saved comparison excerpt" }]
                    : [{ quote: flag.evidence_excerpt, anchor: flag.page_anchor }]} />
              {detail?.passage_pair && <section aria-label="Saved passage context">
                {detail.passage_pair.own_context_before && <p>Context before the checked passage: {detail.passage_pair.own_context_before}</p>}
                {detail.passage_pair.own_context_after && <p>Context after the checked passage: {detail.passage_pair.own_context_after}</p>}
                {detail.passage_pair.matched_context_before && <p>Context before the comparison excerpt: {detail.passage_pair.matched_context_before}</p>}
                {detail.passage_pair.matched_context_after && <p>Context after the comparison excerpt: {detail.passage_pair.matched_context_after}</p>}
              </section>}
                </section>
              </article>
            </>;
          })()}
        </div>
        </section>}


      </div>
    </SharedChrome>
  );
}
