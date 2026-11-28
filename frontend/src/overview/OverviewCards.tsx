// Overview blocks fed by GET /stats and GET /quota: the work queue, the
// readiness donut and the AI request meter, plus the two blocks whose data
// the API does not send yet.
import { Link } from "react-router";
import type { QuotaStatus } from "../api/types";
import { useQuota } from "../api/useQuota";
import { type DashboardStats, useDashboardStats } from "../dashboard/useDashboard";
import { QUOTA_COPY, quotaCapacity } from "../shell/quotaCapacity";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { CHART_BAND_LABELS, ChartCard, Donut, StackedBar } from "../ui/charts";
import { usePanelOverview } from "../panel/usePanel";
import { MeterBar } from "../ui/MeterBar";
import { Skeleton } from "../ui/Skeleton";
import { StatTile } from "../ui/StatTile";
import { StatusChip } from "../ui/StatusChip";
import {
  OVERVIEW_COPY,
  panelCompletion,
  manuscriptsWord,
  notCheckedNote,
  queueTiles,
  quotaResetTime,
  readinessFigures,
} from "./overviewData";

/** "{Thing} could not be loaded" in place of the failed block only. */
export function BlockError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <Alert title={title} tone="error" role="alert">
      <p>{OVERVIEW_COPY.errorBody}</p>
      <Button variant="secondary" onClick={onRetry}>{OVERVIEW_COPY.tryAgain}</Button>
    </Alert>
  );
}

export function QueueTiles() {
  const stats = useDashboardStats();
  return (
    <section className="signal-overview__queue" aria-labelledby="overview-queue-heading">
      <h2 id="overview-queue-heading" className="signal-visually-hidden">{OVERVIEW_COPY.queueHeading}</h2>
      {stats.isPending ? (
        <Skeleton label="Loading queue counts" lines={2} className="signal-overview__tiles-loading" />
      ) : stats.isError ? (
        <BlockError title={OVERVIEW_COPY.queueError} onRetry={() => void stats.refetch()} />
      ) : (
        <ul className="signal-overview__tiles">
          {queueTiles(stats.data).map((tile) => (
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

function ReadinessChart({ stats }: { stats: DashboardStats }) {
  const figures = readinessFigures(stats);
  const footer = <Link className="signal-link-button" to="/dashboard">{OVERVIEW_COPY.openManuscripts}</Link>;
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

export function ReadinessCard() {
  const stats = useDashboardStats();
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
  return <ReadinessChart stats={stats.data} />;
}

/** Panel completion across each group's latest finished check. */
export function PanelCompletionCard() {
  const overview = usePanelOverview();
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

/** A block whose figures no endpoint provides yet. It says so instead of drawing zeros. */
export function NotAvailableCard({ title, body }: { title: string; body: string }) {
  return (
    <ChartCard
      title={title}
      empty={
        <div className="signal-overview__unavailable">
          <StatusChip tone="neutral" icon="clock">{OVERVIEW_COPY.notAvailable}</StatusChip>
          <p>{body}</p>
        </div>
      }
    />
  );
}

function QuotaFigures({ quota }: { quota: QuotaStatus }) {
  const footer = <Link className="signal-link-button" to="/settings#quota-heading">{OVERVIEW_COPY.openBudget}</Link>;
  const reset = quotaResetTime(quota);
  // Fixture responses spend no real requests, so a meter would mislead.
  if (quota.mode === "fake") {
    return (
      <ChartCard
        title={OVERVIEW_COPY.quotaTitle}
        empty={<p className="signal-overview__quota-test">{OVERVIEW_COPY.testMode}</p>}
        footerLink={footer}
      />
    );
  }
  const state = quotaCapacity(quota, false, false);
  if (state.remaining === undefined || state.limit === undefined || state.meter === undefined) {
    return <ChartCard title={OVERVIEW_COPY.quotaTitle} empty={<p>{state.sentence ?? state.text}</p>} footerLink={footer} />;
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
    </ChartCard>
  );
}

export function QuotaCard() {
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
  return <QuotaFigures quota={quota.data} />;
}
