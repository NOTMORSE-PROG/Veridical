// Overview block: where every group stands on the way to a recorded result
// (set up, checked, with a panel, result recorded). The totals above the
// groups come from GET /stats panel_progress; each group card keeps to its
// name, its four stages and the one next step.
import { Link } from "react-router";
import { PANEL_LIST_PAGE_SIZE } from "../config/ui";
import { usePanelOverview } from "../panel/usePanel";
import { ChartCard, StackedBar } from "../ui/charts";
import { Skeleton } from "../ui/Skeleton";
import { SetupIcon } from "../ui/SetupVisuals";
import { BlockError } from "./OverviewCards";
import { BOARD_COPY, boardRows, boardTotals, type BoardStage } from "./boardData";

const STAGE_ICON: Record<BoardStage["state"], "check" | "clock" | "minus"> = { done: "check", current: "clock", waiting: "minus" };
const STAGE_WORD: Record<BoardStage["state"], string> = { done: "done", current: "next", waiting: "not yet" };

export function ProgressBoardCard({ program }: { program?: string }) {
  const overview = usePanelOverview(program);
  const footer = <Link className="signal-link-button" to="/panel">Open Panel</Link>;
  if (overview.isPending) return <ChartCard title={BOARD_COPY.title} empty={<Skeleton label="Loading progress by group" lines={3} />} />;
  if (overview.isError) {
    return <ChartCard title={BOARD_COPY.title} empty={<BlockError title={`${BOARD_COPY.title} could not be loaded`} onRetry={() => void overview.refetch()} />} />;
  }
  const rows = boardRows(overview.data.items);
  if (rows.length === 0) return <ChartCard title={BOARD_COPY.title} empty={<p>{BOARD_COPY.noGroups}</p>} footerLink={footer} />;
  const totals = boardTotals(rows);
  const finished = rows.filter((row) => row.done).length;
  const takeaway = `${finished} of ${rows.length} ${rows.length === 1 ? "group has" : "groups have"} a recorded result.`;
  return (
    <ChartCard
      title={BOARD_COPY.title}
      takeaway={takeaway}
      footerLink={footer}
      note={overview.data.total > overview.data.items.length || overview.data.items.length >= PANEL_LIST_PAGE_SIZE
        ? BOARD_COPY.more(overview.data.items.length, overview.data.total) : undefined}
      table={{
        caption: BOARD_COPY.title,
        columns: ["Group", ...Object.values(BOARD_COPY.stages), "Next"],
        rows: rows.map((row) => [row.name, ...row.stages.map((stage) => STAGE_WORD[stage.state]), row.next] as const),
      }}
    >
      {totals && (
        <StackedBar label={BOARD_COPY.totalsLabel} legend="chips" segments={totals.parts.map((part) => ({ label: part.label, value: part.value, series: part.series }))} />
      )}
      <ul className="signal-progress-board">
        {rows.map((row) => (
          <li key={row.groupId} className="signal-progress-board__group">
            <Link to={`/panel?group=${row.groupId}`} className="signal-progress-board__name">{row.name}</Link>
            <ol className="signal-progress-board__stages" aria-label={`Stages of ${row.name}`}>
              {row.stages.map((stage) => (
                <li key={stage.id} data-state={stage.state} aria-label={`${stage.label}: ${STAGE_WORD[stage.state]}`}>
                  <SetupIcon name={STAGE_ICON[stage.state]} />
                  <span aria-hidden="true">{stage.label}</span>
                </li>
              ))}
            </ol>
            <p className="signal-progress-board__next">{row.nextTo ? <Link to={row.nextTo}>{row.next}</Link> : row.next}</p>
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}
