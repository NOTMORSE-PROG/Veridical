// V-081 (F7.4), screen 4w: recorded passage findings and optional comparisons.
import { type MouseEvent, useEffect, useRef } from "react";
import type { Severity } from "../domain/severity";
import { SeverityBand, StatusChip } from "../ui/StatusChip";
import type { useExcludedReuseMatches } from "../report/useReport";
import { truncateAtWord } from "../format/text";
import type { FlagSummaryOut } from "../api/types";
import { instructorAnchor } from "../domain/sourceAnchor";
import { PassagePairPanel } from "./PassagePairPanel";
import { COMPARISON_EXCERPT_PREVIEW_LENGTH } from "../config/ui";
import { COMPARISON_LEAD_COPY, isOptionalComparisonLead } from "../domain/comparisonLeadIdentity";
import { pdfPage } from "../domain/sourceAnchor";

function SpinnerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="signal-spin">
      <path d="M20 12a8 8 0 1 0-2.5 5.8" />
      <path d="M20 8v4h-4" />
    </svg>
  );
}

function ToggleRow({
  checked,
  onChange,
  label,
  helper,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  helper: string;
}) {
  return (
    <label className="signal-attached-flow">
      <span className="signal-inline-row">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="signal-text-label">{label}</span>
        <span className="signal-text-help">Default: off</span>
      </span>
      <span className="signal-text-help">{helper}</span>
    </label>
  );
}

export function ReuseExplorePanel({
  flags,
  flagsFetching,
  flagsError,
  flagsSucceeded,
  onRetryFlags,
  onSelectFlag,
  showBack = true,
  onBack,
  includeReferenceList,
  includeBlockQuote,
  onToggleReferenceList,
  onToggleBlockQuote,
  excludedMatchesQuery,
  expandedMatchId,
  onExpandMatch,
}: {
  flags: FlagSummaryOut[] | undefined;
  flagsFetching: boolean;
  flagsError: boolean;
  flagsSucceeded: boolean;
  onRetryFlags: () => void;
  onSelectFlag: (flagId: number) => void;
  onBack: () => void;
  showBack?: boolean;
  includeReferenceList: boolean;
  includeBlockQuote: boolean;
  onToggleReferenceList: (value: boolean) => void;
  onToggleBlockQuote: (value: boolean) => void;
  excludedMatchesQuery: ReturnType<typeof useExcludedReuseMatches>;
  expandedMatchId: string | null;
  onExpandMatch: (id: string | null) => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { data, isFetching, isError, isSuccess, refetch } = excludedMatchesQuery;
  const passageFlags = (flags ?? []).filter(
    (f) => f.check_kind === "originality_reuse" && f.is_passage_level,
  );
  const anyToggleOn = includeReferenceList || includeBlockQuote;
  const excludedMatches = data?.matches ?? [];
  const comparisonLoaded = !isFetching && !isError && isSuccess && data !== undefined;
  const literalLimits = comparisonLoaded && data.literal_retrieval?.method === "casefold_whitespace_tokens_v1"
    ? new Set(data.literal_retrieval.unassessed.map((entry) => entry.passage_index)).size : 0;
  const coverage = isFetching
    ? anyToggleOn ? "Loading comparison coverage and additional matches." : "Loading comparison coverage."
    : isError
      ? anyToggleOn ? "Comparison coverage and additional matches could not be loaded." : "Comparison coverage could not be loaded."
      : comparisonLoaded
        ? `Comparison coverage: ${data.passage_archive_size_n} stored comparison passage${data.passage_archive_size_n === 1 ? "" : "s"}. This counts passages, not Library manuscripts.`
        : "Comparison coverage is unavailable.";
  const recordedLoaded = !flagsFetching && !flagsError && flagsSucceeded && flags !== undefined;
  const recordedNotice = flagsFetching
    ? passageFlags.length > 0 ? "Updating recorded passage matches." : "Loading recorded passage matches."
    : flagsError ? "Recorded passage matches could not be loaded."
      : recordedLoaded ? "" : "Recorded passage matches are unavailable.";

  function retry(event: MouseEvent<HTMLButtonElement>, request: () => unknown) {
    if (document.hasFocus() && document.activeElement === event.currentTarget) headingRef.current?.focus();
    void request();
  }

  // UX review finding (2026-08-20): entering this panel (via "Explore
  // passage matches" or "See other passage matches") left focus on
  // `<body>` -- SPA-navigation focus rule (V-065's own `useRouteFocus`
  // principle, applied to this same-route panel swap): a new content
  // region replacing the analysis pane's content is functionally a
  // screen change for a keyboard/AT user even though the URL's route
  // component didn't remount.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <div className="signal-stack">
      <div className="signal-attached-flow">
        {showBack && <button type="button" onClick={onBack} className="signal-link-button">
          ← All flags
        </button>}
        <p className="signal-text-overline">
          Originality and reuse
        </p>
        <h2 ref={headingRef} tabIndex={-1} className="signal-text-title">
          Passage-level matches
        </h2>
      </div>

      <div className="signal-note signal-note--neutral">
        <p role="status" aria-live="polite" aria-busy={isFetching}>
          {isFetching && <SpinnerIcon />} {coverage}
          {!isFetching && isError && <> <button type="button" onClick={(event) => retry(event, refetch)} className="signal-link-button">Try again</button></>}
        </p>
        <p>An empty result is not evidence of originality.</p>
        {!!literalLimits && <p>Short-passage comparison was incomplete for {literalLimits} manuscript passages in this request. Some shared wording may not be listed.</p>}
        {!!data?.n_source_candidates_withheld && <p>{data.n_source_candidates_withheld} selected comparison candidates were withheld because their source passages could not be verified. Those comparisons remain unassessed.</p>}
      </div>

      <fieldset className="signal-pad">
        <legend className="signal-text-overline">
          Show excluded matches
        </legend>
        <ToggleRow
          checked={includeReferenceList}
          onChange={onToggleReferenceList}
          label="Include reference-list matches"
          helper="VERIDICAL excludes matches inside the reference list by default, so a shared bibliography entry doesn't get treated as reused content. Turning this on shows those matches anyway, for your own check."
        />
        <ToggleRow
          checked={includeBlockQuote}
          onChange={onToggleBlockQuote}
          label="Include quotation matches"
          helper="Detected quotations are excluded by default. Turn this on to inspect matching quoted text. These additional matches do not change readiness."
        />
      </fieldset>

      <div>
        <p className="signal-text-overline">
          Recorded passage matches
        </p>
        <p role="status" aria-live="polite" aria-busy={flagsFetching} className={recordedNotice ? "signal-text-help" : "signal-visually-hidden"}>
          {recordedNotice}
          {!flagsFetching && flagsError && <> <button type="button" onClick={(event) => retry(event, onRetryFlags)} className="signal-link-button">Retry loading recorded matches</button></>}
        </p>
        {(flagsFetching || flagsError) && passageFlags.length > 0 && <p className="signal-text-help">Showing the last loaded recorded matches.</p>}
        {recordedLoaded && passageFlags.length === 0 && (
          <p className="signal-text-help">
            No passage-level match was recorded for this check.
          </p>
        )}
        {passageFlags.map((flag) => (
            <button
              key={flag.id}
              type="button"
              onClick={() => onSelectFlag(flag.id)}
              className="signal-note signal-note--neutral signal-attached-flow"
            >
              <p className={flag.overridden ? "signal-text-help" : "signal-text-help"}>
                {truncateAtWord(flag.evidence_excerpt, COMPARISON_EXCERPT_PREVIEW_LENGTH)}
              </p>
              <div className="signal-inline-row">
                <StatusChip tone="neutral" icon="location">{instructorAnchor(flag.page_anchor)}</StatusChip>
                {isOptionalComparisonLead(flag) ? <StatusChip tone="neutral">{COMPARISON_LEAD_COPY.badge}</StatusChip> : <SeverityBand severity={flag.severity as Severity} />}
                {flag.overridden && <StatusChip tone="neutral">Overridden</StatusChip>}
              </div>
            </button>
          ))}
      </div>

      {anyToggleOn && (
        <div>
          <p className="signal-text-overline">
            Not included in readiness, for verification only
          </p>
          {(isFetching || isError) && excludedMatches.length > 0 && <p className="signal-text-help">Showing the last loaded additional matches.</p>}
          {!isFetching && !isError && !comparisonLoaded && <p className="signal-text-help">Additional matches are unavailable.</p>}
          {comparisonLoaded && excludedMatches.length === 0 && (
            <p className="signal-text-help">
              No additional matches found with the current toggles on.
            </p>
          )}
          {excludedMatches.map((match) => {
              const isExpanded = expandedMatchId === match.id;
              return (
                <div key={match.id} className="signal-divided">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => onExpandMatch(isExpanded ? null : match.id)}
                    className="signal-note signal-note--neutral signal-inline-row signal-inline-row--between"
                  >
                    <span className="signal-attached-flow signal-min-0 signal-grow">
                      <span className="signal-text-help">{truncateAtWord(match.own_excerpt, COMPARISON_EXCERPT_PREVIEW_LENGTH)}</span>
                      <span className="signal-inline-row">
                        <StatusChip tone="neutral">Not included in readiness</StatusChip>
                        {match.excluded_reason.map((r) => (
                          <span
                            key={r}
                            className="signal-status-chip signal-status-chip--neutral"
                          >
                            {r === "reference_list" ? "Reference list" : "Detected quotation"}
                          </span>
                        ))}
                      </span>
                    </span>
                    <span aria-hidden="true">{isExpanded ? "−" : "+"}</span>
                  </button>
                  {isExpanded && (
                    <div className="signal-pad">
                      <PassagePairPanel
                        pair={match}
                        ownAnchor={
                          match.own_region.page !== null
                            ? pdfPage(match.own_region.page)
                            : match.own_region.paragraph !== null
                              ? `Extracted paragraph ${match.own_region.paragraph + 1}`
                              : null
                        }
                        variant="excluded"
                        placement="inspector"
                        excludedReason={match.excluded_reason}
                      />
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      )}
      {!anyToggleOn && (
        <p className="signal-text-help">
          Turn on a toggle above to see matches VERIDICAL excluded by default.
        </p>
      )}
    </div>
  );
}
