// Overview blocks fed by GET /stats, GET /stats/rubrics and GET /quota: the
// work queue, the readiness donut, rubric pass marks, panel score sheets and
// the AI request meter with the weekly activity line. `program` is the page's
// Program filter; every block but the AI request meter follows it.
import { Link } from "react-router";
import type { QuotaStatus, RubricPassOverview, WeeklyFinishedChecks } from "../api/types";
import { useQuota } from "../api/useQuota";
import { type DashboardStats, useDashboardStats } from "../dashboard/useDashboard";
import { QUOTA_COPY, quotaCapacity } from "../shell/quotaCapacity";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { CHART_BAND_LABELS, ChartCard, ChartTableDisclosure, Donut, Sparkline, StackedBar } from "../ui/charts";
import { usePanelOverview } from "../panel/usePanel";
import { outOf100 } from "../rubric/rubricFacts";
import { MeterBar } from "../ui/MeterBar";
import { Skeleton } from "../ui/Skeleton";
import { Disclosure } from "../ui/Disclosure";
import { StatTile } from "../ui/StatTile";
import {
  OVERVIEW_COPY,
  panelCompletion,
  manuscriptsWord,
  notCheckedNote,
  queueTiles,
  quotaResetTime,
  readinessFigures,
  scopePhrase,
} from "./overviewData";
import { activityFigures, RUBRIC_PASS_COPY, rubricPassFigures, rubricPassLabel, waitingForPanel } from "./rubricPassData";
import { useRubricPass } from "./useOverview";

/** "{Thing} could not be loaded" in place of the failed block only. */
export function BlockError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <Alert title={title} tone="error" role="alert">
      <p>{OVERVIEW_COPY.errorBody}</p>
      <Button variant="secondary" onClick={onRetry}>{OVERVIEW_COPY.tryAgain}</Button>
    </Alert>
  );
}

export function QueueTiles({ program }: { program?: string }) {
  const stats = useDashboardStats({ program });
  return (
    <section className="signal-overview__queue" aria-labelledby="overview-queue-heading">
      <h2 id="overview-queue-heading" className="signal-visually-hidden">{OVERVIEW_COPY.queueHeading}</h2>
      {stats.isPending ? (
        <Skeleton label="Loading queue counts" lines={2} className="signal-overview__tiles-loading" />
      ) : stats.isError ? (
        <BlockError title={OVERVIEW_COPY.queueError} onRetry={() => void stats.refetch()} />
      ) : (
        <ul className="signal-overview__tiles">
          {queueTiles(stats.data, program).map((tile) => (
            <li key={tile.queue}>
              <StatTile
                label={tile.label}
                value={tile.count}
                unit={manuscriptsWord(tile.count)}
                href={tile.href}
                emphasis={tile.queue === "needs_review" && tile.count > 0}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReadinessChart({ stats, program }: { stats: DashboardStats; program?: string }) {
  const figures = readinessFigures(stats);
  const to = program === undefined ? "/dashboard" : `/dashboard?program=${encodeURIComponent(program)}`;
  const footer = <Link className="signal-link-button" to={to}>{OVERVIEW_COPY.openManuscripts}</Link>;
  if (figures.checked === 0) {
    return <ChartCard title={OVERVIEW_COPY.readinessTitle} empty={<p>{OVERVIEW_COPY.noChecked}</p>} footerLink={footer} />;
  }
  return (
    <ChartCard
      title={OVERVIEW_COPY.readinessTitle}
      takeaway={figures.takeaway}
      note={notCheckedNote(stats) ?? undefined}
      footerLink={footer}
      table={{
        caption: OVERVIEW_COPY.readinessTitle,
        columns: ["Readiness band", "Manuscripts"],
        rows: [
          ...figures.segments.map((segment) => [CHART_BAND_LABELS[segment.band], segment.value] as const),
          ["Checked in total", figures.checked],
        ],
      }}
    >
      <Donut
        segments={figures.segments}
        centerValue={figures.checked}
        centerLabel="checked"
        formatValue={(value) => `${value} ${manuscriptsWord(value)}`}
      />
    </ChartCard>
  );
}

export function ReadinessCard({ program }: { program?: string }) {
  const stats = useDashboardStats({ program });
  if (stats.isPending) {
    return <ChartCard title={OVERVIEW_COPY.readinessTitle} empty={<Skeleton label="Loading readiness" lines={4} />} />;
  }
  if (stats.isError) {
    return (
      <ChartCard
        title={OVERVIEW_COPY.readinessTitle}
        empty={<BlockError title={`${OVERVIEW_COPY.readinessTitle} could not be loaded`} onRetry={() => void stats.refetch()} />}
      />
    );
  }
  return <ReadinessChart stats={stats.data} program={program} />;
}

function RubricPassChart({ overview }: { overview: RubricPassOverview }) {
  const footer = <Link className="signal-link-button" to="/rubric">{RUBRIC_PASS_COPY.openRubrics}</Link>;
  if (overview.rubrics.length === 0) {
    return <ChartCard title={OVERVIEW_COPY.rubricTitle} empty={<p>{RUBRIC_PASS_COPY.noRubric}</p>} footerLink={footer} />;
  }
  const figures = rubricPassFigures(overview.rubrics);
  if (figures.shown.length === 0) {
    const empty = overview.rubrics.some((row) => row.checks > 0) ? figures.takeaway : RUBRIC_PASS_COPY.noChecks;
    return <ChartCard title={OVERVIEW_COPY.rubricTitle} empty={<p>{empty}</p>} footerLink={footer} />;
  }
  return (
    <ChartCard
      title={OVERVIEW_COPY.rubricTitle}
      takeaway={figures.takeaway}
      // The explanation sits behind a disclosure so the bars lead.
      legend={figures.notes.length > 0 ? (
        <Disclosure summary={RUBRIC_PASS_COPY.aboutCounts} className="signal-overview__hint">
          <ul className="signal-overview__hint-list">{figures.notes.map((note) => <li key={note}>{note}</li>)}</ul>
        </Disclosure>
      ) : undefined}
      footerLink={figures.more
        ? <Link className="signal-link-button" to="/rubric">{RUBRIC_PASS_COPY.allRubrics}</Link>
        : footer}
      table={{
        caption: OVERVIEW_COPY.rubricTitle,
        columns: ["Rubric", "Pass mark", RUBRIC_PASS_COPY.met, RUBRIC_PASS_COPY.below, RUBRIC_PASS_COPY.notStated, "No points scale"],
        rows: overview.rubrics.map((row) => [row.title, outOf100(row.pass_mark), row.met, row.not_met, waitingForPanel(row), row.no_points_scale] as const),
      }}
    >
      <ul className="signal-overview__programs">
        {figures.shown.map((row) => (
          <li key={row.rubric_family_id}>
            <StackedBar
              label={rubricPassLabel(row)}
              legend="chips"
              segments={[
                { label: RUBRIC_PASS_COPY.met, value: row.met, series: "a" },
                { label: RUBRIC_PASS_COPY.below, value: row.not_met, series: "b" },
                { label: RUBRIC_PASS_COPY.notStated, value: waitingForPanel(row), series: "c" },
              ]}
            />
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}

/** Per active rubric: manuscripts whose latest check met its pass mark, fell
 * below it, or has no stated result yet (D-038). */
export function RubricPassCard({ program }: { program?: string }) {
  const overview = useRubricPass(program);
  if (overview.isPending) {
    return <ChartCard title={OVERVIEW_COPY.rubricTitle} empty={<Skeleton label="Loading rubric pass marks" lines={4} />} />;
  }
  if (overview.isError) {
    return (
      <ChartCard
        title={OVERVIEW_COPY.rubricTitle}
        empty={<BlockError title={`${OVERVIEW_COPY.rubricTitle} could not be loaded`} onRetry={() => void overview.refetch()} />}
      />
    );
  }
  return <RubricPassChart overview={overview.data} />;
}

/** Panel completion across each group's latest finished check. */
export function PanelCompletionCard({ program }: { program?: string }) {
  const overview = usePanelOverview(program);
  const footer = <Link className="signal-link-button" to="/panel">{OVERVIEW_COPY.openPanel}</Link>;
  if (overview.isPending) {
    return <ChartCard title={OVERVIEW_COPY.panelTitle} empty={<Skeleton label="Loading panel score sheets" lines={3} />} />;
  }
  if (overview.isError) {
    return (
      <ChartCard
        title={OVERVIEW_COPY.panelTitle}
        empty={<BlockError title={`${OVERVIEW_COPY.panelTitle} could not be loaded`} onRetry={() => void overview.refetch()} />}
      />
    );
  }
  const figures = panelCompletion(overview.data.items);
  if (figures.assigned === 0) {
    return <ChartCard title={OVERVIEW_COPY.panelTitle} empty={<p>{OVERVIEW_COPY.noPanelSheets}</p>} footerLink={footer} />;
  }
  return (
    <ChartCard
      title={OVERVIEW_COPY.panelTitle}
      takeaway={figures.takeaway}
      footerLink={footer}
      table={{
        caption: OVERVIEW_COPY.panelTitle,
        columns: ["Score sheets", "Count"],
        rows: [["Submitted", figures.submitted], ["Started", figures.drafts], ["Not started", figures.notStarted], ["Expected in total", figures.assigned]],
      }}
    >
      <StackedBar
        segments={[
          { label: "Submitted", value: figures.submitted, series: "a" },
          { label: "Started", value: figures.drafts, series: "b" },
          { label: "Not started", value: figures.notStarted, series: "c" },
        ]}
      />
    </ChartCard>
  );
}

/** Finished checks per week, from GET /stats. It follows the page's Program
 * filter even inside the AI request card, and its sentence says so. */
function WeeklyActivity({ weeks, program }: { weeks: readonly WeeklyFinishedChecks[]; program?: string }) {
  if (weeks.length === 0) return null;
  const figures = activityFigures(weeks, program === undefined ? undefined : scopePhrase(program));
  return (
    <div className="signal-overview__activity">
      <h4 className="signal-overview__activity-title">{RUBRIC_PASS_COPY.activityTitle}</h4>
      <Sparkline points={figures.points} summary={figures.summary} />
      <ChartTableDisclosure
        table={{
          caption: RUBRIC_PASS_COPY.activityTitle,
          columns: ["Week", "Checks finished"],
          rows: figures.points.map((point) => [point.label, point.value] as const),
        }}
      />
    </div>
  );
}

function QuotaFigures({ quota, program }: { quota: QuotaStatus; program?: string }) {
  const footer = <Link className="signal-link-button" to="/settings#quota-heading">{OVERVIEW_COPY.openBudget}</Link>;
  const reset = quotaResetTime(quota);
  const stats = useDashboardStats({ program, retryOnMount: false });
  const weeks = stats.data?.weekly_finished_checks ?? [];
  const activity = weeks.length > 0 ? <WeeklyActivity weeks={weeks} program={program} /> : null;
  const scopeNote = program === undefined ? null : <p className="signal-chart-card__note">{OVERVIEW_COPY.quotaNotFiltered}</p>;
  // Fixture responses spend no real requests, so a meter would mislead. The
  // weekly line counts real finished checks and stays.
  if (quota.mode === "fake") {
    return (
      <ChartCard
        title={OVERVIEW_COPY.quotaTitle}
        empty={<><p className="signal-overview__quota-test">{OVERVIEW_COPY.testMode}</p>{activity}</>}
        footerLink={footer}
      />
    );
  }
  const state = quotaCapacity(quota, false, false);
  if (state.remaining === undefined || state.limit === undefined || state.meter === undefined) {
    return <ChartCard title={OVERVIEW_COPY.quotaTitle} empty={<><p>{state.sentence ?? state.text}</p>{scopeNote}{activity}</>} footerLink={footer} />;
  }
  const used = Math.max(0, state.limit - state.remaining);
  const takeaway = state.reached
    ? `${QUOTA_COPY.reached}.${reset ? ` Resets ${reset}.` : ""}`
    : `${state.remaining.toLocaleString()} of ${state.limit.toLocaleString()} left.${reset ? ` Resets ${reset}.` : ""}`;
  return (
    <ChartCard
      title={OVERVIEW_COPY.quotaTitle}
      takeaway={takeaway}
      note={state.sentence}
      footerLink={footer}
      table={{
        caption: OVERVIEW_COPY.quotaTitle,
        columns: ["Requests", "Count"],
        rows: [["Left today", state.remaining], ["Used today", used], ["Daily limit", state.limit]],
      }}
    >
      <MeterBar value={state.meter.value} max={state.meter.max} />
      {scopeNote}
      {activity}
    </ChartCard>
  );
}

export function QuotaCard({ program }: { program?: string }) {
  const quota = useQuota();
  if (quota.isPending) {
    return <ChartCard title={OVERVIEW_COPY.quotaTitle} empty={<Skeleton label="Loading AI requests" lines={2} />} />;
  }
  if (quota.isError) {
    return (
      <ChartCard
        title={OVERVIEW_COPY.quotaTitle}
        empty={<BlockError title={`${OVERVIEW_COPY.quotaTitle} could not be loaded`} onRetry={() => void quota.refetch()} />}
      />
    );
  }
  return <QuotaFigures quota={quota.data} program={program} />;
}
