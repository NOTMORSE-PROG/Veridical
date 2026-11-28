// Screen 4e (V-108): what the chosen rubrics are expected to cost in AI
// requests, before anything is spent. The fit is judged on the worst case,
// as the server reports it; the typical number is context only.
import { formatDateTime } from "../domain/localDate";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { ChartCard, StackedBar } from "../ui/charts";
import { requestsWord, type EstimateState } from "./rubricSelection";

export function SelectionEstimate({ state, rubricCount, resetAt, selected, onRemove, onRetry }: {
  state: EstimateState;
  rubricCount: number;
  resetAt: string | undefined;
  selected: { id: number; title: string }[];
  onRemove: (id: number) => void;
  onRetry: () => void;
}) {
  const resets = resetAt ? formatDateTime(resetAt) : null;
  if (state.kind === "idle") return null;
  if (state.kind === "test_mode") {
    return (
      <div className="signal-panel signal-panel--muted signal-selection-estimate" aria-live="polite">
        <p className="signal-panel__title">AI requests for this check</p>
        <p>Test mode: this check uses fixture responses and no AI requests.</p>
      </div>
    );
  }
  if (state.kind === "loading") {
    return (
      <div className="signal-panel signal-panel--muted signal-selection-estimate" role="status" aria-live="polite" aria-busy="true">
        <p className="signal-panel__title">AI requests for this check</p>
        <p>Working out the estimate.</p>
      </div>
    );
  }
  if (state.kind === "refused") {
    return <Alert title="This selection cannot be checked as it is" tone="error" role="alert"><p>{state.message}</p></Alert>;
  }
  if (state.kind === "unavailable") {
    return (
      <Alert title="The estimate could not be worked out" tone="warning" role="status">
        <p>You can still start; the check stops safely if the budget runs out.</p>
        <Button variant="secondary" onClick={onRetry}>Try again</Button>
      </Alert>
    );
  }
  if (state.kind === "over") {
    return (
      <Alert title="Not enough AI requests left today" tone="error" role="alert">
        <p>
          This selection could need up to {state.worst} {requestsWord(state.worst)} and {state.left} {state.left === 1 ? "is" : "are"} left
          {resets ? `. Remove a rubric, or start after ${resets} when the budget resets.` : ". Remove a rubric, or start after the budget resets."}
          {" "}A typical check like this uses about {state.typical}.
        </p>
        {selected.length > 1 && (
          <ul className="signal-control-cluster signal-selection-estimate__remove">
            {selected.map((item) => (
              <li key={item.id}><Button variant="secondary" onClick={() => onRemove(item.id)}>Remove {item.title}</Button></li>
            ))}
          </ul>
        )}
      </Alert>
    );
  }
  const used = state.limit !== null ? Math.max(0, state.limit - state.left) : null;
  const leftAfter = Math.max(0, state.left - state.worst);
  const segments = [
    ...(used !== null ? [{ label: "Used today", value: used, series: "b" as const }] : []),
    { label: "This check, at most", value: state.worst, series: "c" as const },
    { label: "Left after it", value: leftAfter, series: "a" as const },
  ];
  return (
    <div aria-live="polite" className="signal-selection-estimate">
      <ChartCard
        title="AI requests for this check"
        headingLevel={3}
        takeaway={`Up to ${state.worst} of the ${state.left} ${requestsWord(state.left)} left today; a typical check like this uses about ${state.typical}.`}
        note={<>
          Rubrics: {rubricCount}. Integrity checks: {state.integrityIncluded ? "included in these numbers" : "not in these numbers, because this manuscript has no earlier check to measure from"}.
          {resets && <> Resets {resets}.</>}
        </>}
        table={{
          caption: "AI requests for this check",
          columns: ["Part", "AI requests"],
          rows: [
            ...(used !== null ? [["Used today", used] as const] : []),
            ["This check, typical", state.typical],
            ["This check, at most", state.worst],
            ["Left today", state.left],
            ["Left after this check, at most", leftAfter],
          ],
        }}
      >
        <StackedBar segments={segments} formatValue={(value) => `${value}`} />
      </ChartCard>
    </div>
  );
}
