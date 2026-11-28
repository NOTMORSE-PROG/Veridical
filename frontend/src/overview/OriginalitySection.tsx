// Overview, "Originality and reuse" (GET /stats/originality). Bands and
// counts only: no similarity share is shown, because a share would read as
// a verdict the comparison cannot support. Each bar opens the manuscripts
// behind it in a list on this page.
import { useEffect, useRef } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import type { OriginalityBand, OriginalityBandCount, OriginalityOverview } from "../api/types";
import { OVERVIEW_TOP_RECORDS, UNSET_PROGRAM_FILTER } from "../config/ui";
import { usePrograms } from "../dashboard/useDashboard";
import { manuscriptIdentity } from "../domain/manuscriptLabel";
import { Button } from "../ui/Button";
import { BarChart, ChartCard, StackedBar } from "../ui/charts";
import { Pagination } from "../ui/Pagination";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { BlockError } from "./OverviewCards";
import {
  OVERVIEW_COPY,
  bandsTakeaway,
  manuscriptsWord,
  nothingToCompare,
  notComparedNote,
  originalityListPath,
  partlyComparedNote,
  plural,
  programLabel,
  UNSET_PROGRAM_LABEL,
} from "./overviewData";
import { type OriginalityListFilter, useOriginalityList, useOriginalitySummary } from "./useOverview";

const BANDS: readonly OriginalityBand[] = ["none", "low", "medium", "high", "not_compared"];

function isBand(value: string | null): value is OriginalityBand {
  return value !== null && (BANDS as readonly string[]).includes(value);
}

function passagesText(entry: OriginalityBandCount): string {
  if (entry.band === "not_compared" || entry.min_passages === null) return "Not compared";
  if (entry.max_passages === null) return `${entry.min_passages} or more`;
  if (entry.min_passages === entry.max_passages) return String(entry.min_passages);
  return `${entry.min_passages} to ${entry.max_passages}`;
}

function BandsCard({ overview }: { overview: OriginalityOverview }) {
  const notes = [notComparedNote(overview), partlyComparedNote(overview)].filter((note): note is string => note !== null);
  return (
    <ChartCard
      title={OVERVIEW_COPY.bandsTitle}
      takeaway={bandsTakeaway(overview)}
      note={notes.length > 0 ? notes.join(" ") : undefined}
      table={{
        caption: OVERVIEW_COPY.bandsTitle,
        columns: ["Band", "Matched passages", "Manuscripts"],
        rows: overview.distribution.map((entry) => [entry.label, passagesText(entry), entry.manuscripts] as const),
      }}
    >
      <BarChart
        label={OVERVIEW_COPY.bandsTitle}
        items={overview.distribution.map((entry) => ({
          label: entry.label,
          value: entry.manuscripts,
          to: originalityListPath({ band: entry.band }),
        }))}
      />
      <p className="signal-overview__chart-hint">A strong kind of finding can place a manuscript in a higher band with fewer matched passages.</p>
    </ChartCard>
  );
}

function RecordsCard({ overview }: { overview: OriginalityOverview }) {
  const top = overview.top_matched_records.slice(0, OVERVIEW_TOP_RECORDS);
  const footer = <Link className="signal-link-button" to="/library">{OVERVIEW_COPY.openLibrary}</Link>;
  if (top.length === 0) {
    return <ChartCard title={OVERVIEW_COPY.recordsTitle} empty={<p>{OVERVIEW_COPY.noRecordMatched}</p>} footerLink={footer} />;
  }
  return (
    <ChartCard
      title={OVERVIEW_COPY.recordsTitle}
      takeaway={`Top ${top.length} by matched manuscripts.`}
      footerLink={footer}
      table={{
        caption: OVERVIEW_COPY.recordsTitle,
        columns: ["Library record", "Your manuscripts with a match", "Findings"],
        rows: top.map((entry) => [entry.record.label, entry.manuscripts, entry.findings] as const),
      }}
    >
      <BarChart
        label={OVERVIEW_COPY.recordsTitle}
        items={top.map((entry) => ({
          label: entry.record.label,
          value: entry.manuscripts,
          // A record that left the Library has no page to open.
          to: entry.record.in_library ? `/library/${entry.record.manuscript_id}` : undefined,
        }))}
      />
    </ChartCard>
  );
}

function ProgramCard({ overview }: { overview: OriginalityOverview }) {
  const programs = overview.by_program;
  if (programs.length === 0) {
    return <ChartCard title={OVERVIEW_COPY.programTitle} empty={<p>{OVERVIEW_COPY.noChecked}</p>} />;
  }
  return (
    <ChartCard
      title={OVERVIEW_COPY.programTitle}
      takeaway="Manuscripts with an open reuse finding, by program."
      table={{
        caption: "Manuscripts with an open reuse finding, by program",
        columns: ["Program", "Checked", "With an open finding"],
        rows: programs.map((entry) => [programLabel(entry.program), entry.manuscripts_checked, entry.manuscripts_with_open_findings] as const),
      }}
    >
      <ul className="signal-overview__programs">
        {programs.map((entry) => {
          const open = Math.max(0, entry.manuscripts_with_open_findings);
          const checked = Math.max(0, entry.manuscripts_checked);
          const name = programLabel(entry.program);
          return (
            <li key={entry.program ?? UNSET_PROGRAM_FILTER}>
              <StackedBar
                label={`${name}: ${open} of ${checked}`}
                segments={[
                  { label: "With an open finding", value: open, series: "a" },
                  { label: "With none open", value: Math.max(0, checked - open), series: "c" },
                ]}
              />
              <Link className="signal-link-button signal-overview__drill" to={originalityListPath({ program: entry.program })}>
                {`Show ${checked} ${manuscriptsWord(checked)} in ${name}`}
              </Link>
            </li>
          );
        })}
      </ul>
    </ChartCard>
  );
}

function FindingsCard({ overview }: { overview: OriginalityOverview }) {
  const { findings, findings_by_level: levels } = overview.summary;
  if (findings.total === 0) {
    return <ChartCard title={OVERVIEW_COPY.findingsTitle} empty={<p>{OVERVIEW_COPY.noReuseFinding}</p>} />;
  }
  return (
    <ChartCard
      title={OVERVIEW_COPY.findingsTitle}
      takeaway={`${findings.open} of ${findings.total} ${plural(findings.total, "reuse finding is", "reuse findings are")} still open.`}
      note={`${overview.summary.manuscripts_with_open_findings} ${plural(overview.summary.manuscripts_with_open_findings, "manuscript has", "manuscripts have")} an open reuse finding.`}
      footerLink={<Link className="signal-link-button" to="/dashboard?queue=needs_review">{OVERVIEW_COPY.openManuscripts}</Link>}
      table={{
        caption: OVERVIEW_COPY.findingsTitle,
        columns: ["Kind of finding", "Open", "Confirmed", "Set aside"],
        rows: [
          ...levels.map((level) => [level.label, level.open, level.confirmed, level.set_aside] as const),
          ["All reuse findings", findings.open, findings.confirmed, findings.set_aside],
        ],
      }}
    >
      <StackedBar
        segments={[
          { label: "Open", value: findings.open, series: "a" },
          { label: "Confirmed", value: findings.confirmed, series: "b" },
          { label: "Set aside", value: findings.set_aside, series: "c" },
        ]}
      />
    </ChartCard>
  );
}

function readFilter(params: URLSearchParams): OriginalityListFilter | null {
  const band = params.get("band");
  const program = params.get("program");
  if (!isBand(band) && program === null) return null;
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
  return { band: isBand(band) ? band : undefined, program: program ?? undefined, page };
}

function listTitle(filter: OriginalityListFilter, overview: OriginalityOverview | undefined): string {
  const band = filter.band ? overview?.distribution.find((entry) => entry.band === filter.band)?.label ?? filter.band : null;
  const program = filter.program === undefined ? null
    : filter.program === UNSET_PROGRAM_FILTER ? UNSET_PROGRAM_LABEL : filter.program;
  if (band && program) return `Manuscripts in ${program}, band ${band}`;
  if (band) return `Manuscripts in band ${band}`;
  return `Manuscripts in ${program}`;
}

function OriginalityList({ filter, overview }: { filter: OriginalityListFilter; overview: OriginalityOverview | undefined }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const list = useOriginalityList(filter, true);
  const { data: programs } = usePrograms();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const title = listTitle(filter, overview);

  // A bar's link carries the list's anchor, so choosing a bar moves focus to
  // the list it opened. Changing a filter inside the list keeps focus there.
  useEffect(() => {
    if (location.hash === "#originality-list") headingRef.current?.focus();
  }, [location.key, location.hash]);

  function update(next: Record<string, string | undefined>) {
    const updated = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) updated.set(key, value);
      else updated.delete(key);
    }
    setParams(updated);
  }

  const data = list.data;
  return (
    <Panel
      id="originality-list"
      title={title}
      headingLevel={3}
      headingId="originality-list-heading"
      headingRef={headingRef}
      headingFocusable
      actions={<Button variant="quiet" onClick={() => update({ band: undefined, program: undefined, page: undefined })}>Close list</Button>}
    >
      <div className="signal-filters signal-overview__list-filters">
        <div className="signal-filter-field">
          <label htmlFor="overview-band">Band</label>
          <select id="overview-band" value={filter.band ?? ""} onChange={(event) => update({ band: event.target.value || undefined, page: undefined })}>
            <option value="">All bands</option>
            {(overview?.distribution ?? []).map((entry) => <option key={entry.band} value={entry.band}>{entry.label}</option>)}
          </select>
        </div>
        <div className="signal-filter-field">
          <label htmlFor="overview-program">Program</label>
          <select id="overview-program" value={filter.program ?? ""} onChange={(event) => update({ program: event.target.value || undefined, page: undefined })}>
            <option value="">All programs</option>
            {(programs ?? []).map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
            <option value={UNSET_PROGRAM_FILTER}>{UNSET_PROGRAM_LABEL}</option>
          </select>
        </div>
      </div>
      {list.isPending ? (
        <Skeleton label={`Loading ${title}`} lines={4} />
      ) : list.isError ? (
        <BlockError title={`${title} could not be loaded`} onRetry={() => void list.refetch()} />
      ) : data && data.manuscripts.items.length === 0 ? (
        <div className="signal-overview__list-empty">
          <p>No manuscript matches these filters.</p>
          <Button variant="secondary" onClick={() => update({ band: undefined, program: undefined, page: undefined })}>Clear filters</Button>
        </div>
      ) : data ? (
        <>
          <div className="signal-overview__table-region" role="region" aria-label={title} tabIndex={0}>
            <table className="signal-overview__table">
              <caption className="signal-visually-hidden">{title}</caption>
              <thead>
                <tr>
                  <th scope="col">Manuscript</th>
                  <th scope="col">Program</th>
                  <th scope="col">Band</th>
                  <th scope="col">Matched passages</th>
                  <th scope="col">Open findings</th>
                  <th scope="col">Strongest finding</th>
                </tr>
              </thead>
              <tbody>
                {data.manuscripts.items.map((row) => {
                  const identity = manuscriptIdentity(row.group_label, row.original_filename);
                  return (
                    <tr key={row.manuscript_id}>
                      <th scope="row">
                        <Link className="signal-link-button" to={`/report/${row.check_run_id}`}>{identity.primary}</Link>
                        {identity.secondary && <span className="signal-overview__file">{identity.secondary}</span>}
                      </th>
                      <td>{programLabel(row.program)}</td>
                      <td>{row.band_label}</td>
                      <td className="signal-overview__number">{row.matched_passage_count}</td>
                      <td className="signal-overview__number">{row.open_reuse_findings}</td>
                      <td>{row.highest_level?.label ?? "None"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            label={`${title} pages`}
            page={data.manuscripts.page}
            pageSize={data.manuscripts.page_size}
            total={data.manuscripts.total}
            onPage={(page) => update({ page: page > 1 ? String(page) : undefined })}
          />
        </>
      ) : null}
    </Panel>
  );
}

export function OriginalitySection() {
  const summary = useOriginalitySummary();
  const [params] = useSearchParams();
  const filter = readFilter(params);
  const overview = summary.data;

  let body;
  if (summary.isPending) {
    body = <Skeleton label="Loading originality and reuse" lines={4} />;
  } else if (summary.isError) {
    body = <BlockError title={`${OVERVIEW_COPY.sectionTitle} could not be loaded`} onRetry={() => void summary.refetch()} />;
  } else if (overview && nothingToCompare(overview)) {
    // With no Library, zero matches says nothing about originality.
    body = (
      <Panel variant="muted">
        <p>{OVERVIEW_COPY.noLibrary}</p>
        <Link className="signal-link-button" to="/library">{OVERVIEW_COPY.openLibrary}</Link>
      </Panel>
    );
  } else if (overview && overview.summary.manuscripts_checked === 0) {
    body = <Panel variant="muted"><p>{OVERVIEW_COPY.noChecked}</p></Panel>;
  } else if (overview) {
    body = (
      <div className="signal-overview__grid signal-overview__grid--pairs">
        <BandsCard overview={overview} />
        <RecordsCard overview={overview} />
        <ProgramCard overview={overview} />
        <FindingsCard overview={overview} />
      </div>
    );
  }

  return (
    <section className="signal-overview__section signal-section-flow" aria-labelledby="overview-originality-heading">
      <div className="signal-copy-flow">
        <h2 id="overview-originality-heading" className="signal-overview__section-title">{OVERVIEW_COPY.sectionTitle}</h2>
        <p className="signal-overview__section-intro">{OVERVIEW_COPY.sectionIntro}</p>
      </div>
      {body}
      {filter && <OriginalityList filter={filter} overview={overview} />}
    </section>
  );
}
