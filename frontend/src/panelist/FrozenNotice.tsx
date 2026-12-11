// The notice every write surface of the desk shows once the chair has
// recorded the group's result (V-116): what stands, who recorded it and when,
// and why nothing can be changed. One notice per tab, never one per control.
import type { PanelistResultRecord } from "../api/types";
import { DECISION_LABEL } from "../domain/decisionTone";
import { formatDateTime } from "../domain/localDate";
import { Alert } from "../ui/Alert";

export function FrozenNotice({ record }: { record?: PanelistResultRecord | null }) {
  const who = record?.recorded_by_name;
  return (
    <Alert title="The result has been recorded" tone="info" role="status">
      <p>
        {record
          ? <>Recorded as {DECISION_LABEL[record.decision]}{who ? ` by ${who}` : ""}{record.recorded_at ? `, ${formatDateTime(record.recorded_at)}` : ""}. </>
          : <>The chair has recorded this group&rsquo;s result. </>}
        Score sheets and findings cannot change until the chair reopens it.
      </p>
    </Alert>
  );
}
