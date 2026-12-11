// Screens 4i and 4w (D-043): a finding's current shared state and who acted
// on it. Read only: dismissing, confirming, correcting and noting belong to
// the panel members, so nothing here changes anything.
import type { FlagOut } from "../api/types";
import { FINDING_STATE_COPY, FINDING_STATE_LABEL, findingState, historyLine, noteByline } from "../domain/findingHistory";
import { formatDateTime } from "../domain/localDate";
import { SignalIcon, type SignalIconName } from "../ui/icons";
import { StatusChip, type StatusChipTone } from "../ui/StatusChip";
import { useFindingHistory } from "./useFlag";

const STATE_LOOK: Record<ReturnType<typeof findingState>, { tone: StatusChipTone; icon: SignalIconName }> = {
  open: { tone: "neutral", icon: "clock" },
  dismissed: { tone: "info", icon: "minus" },
  confirmed: { tone: "warning", icon: "check-circle" },
};

export function FindingStateReadout({ flag }: { flag: Pick<FlagOut, "id" | "overridden" | "finding_confirmed" | "confirmed_citation_source" | "notes"> }) {
  const history = useFindingHistory(flag.id);
  const state = findingState(flag);
  const look = STATE_LOOK[state];
  return (
    <section className="signal-evidence-section signal-finding-state" aria-labelledby={`finding-state-${flag.id}`}>
      <h2 id={`finding-state-${flag.id}`}>{FINDING_STATE_COPY.heading}</h2>
      <p className="signal-finding-state__chips">
        <StatusChip tone={look.tone} icon={look.icon}>{FINDING_STATE_LABEL[state]}</StatusChip>
        {flag.confirmed_citation_source && <StatusChip tone="success" icon="check">Source confirmed</StatusChip>}
      </p>
      {history.isPending && <p role="status" className="signal-field-hint">{FINDING_STATE_COPY.loading}</p>}
      {history.isError && <p role="alert" className="signal-field-hint">{FINDING_STATE_COPY.loadFailed}</p>}
      {history.data && (history.data.items.length === 0
        ? <p className="signal-field-hint">{FINDING_STATE_COPY.noHistory}</p>
        : <ol className="signal-finding-state__history" aria-label={FINDING_STATE_COPY.historyHeading}>
          {history.data.items.map((item, index) => <li key={`${item.at}-${index}`}>
            <strong>{historyLine(item)}</strong>
            <span className="signal-field-hint"> · {formatDateTime(item.at)}</span>
            {/* A panelist's note is listed under Notes to the panel, so it is not repeated here. */}
            {item.note && item.actor_role !== "panelist" && <blockquote>{item.note}</blockquote>}
          </li>)}
        </ol>)}
      {flag.notes && flag.notes.length > 0 && (
        <section aria-label={FINDING_STATE_COPY.notesHeading}>
          <h3><SignalIcon name="panel" size={16} /> {FINDING_STATE_COPY.notesHeading}</h3>
          <ul className="signal-finding-state__history">
            {flag.notes.map((note, index) => <li key={`${note.at}-${index}`}>
              <strong>{noteByline(note.author_name, note.action)}:</strong> {note.text}
              <span className="signal-field-hint"> · {formatDateTime(note.at)}</span>
            </li>)}
          </ul>
        </section>
      )}
      <p className="signal-field-hint">{FINDING_STATE_COPY.readOnlyNote}</p>
    </section>
  );
}
