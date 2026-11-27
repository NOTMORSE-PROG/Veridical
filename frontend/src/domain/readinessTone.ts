// The words for a readiness verdict. The band itself (colour, icon, pill) is
// drawn by the ReadinessBand component; nothing else chooses a tone for it.
import type { ReportOut } from "../api/types";

export const READINESS_LABEL: Record<ReportOut["status"], string> = {
  ready: "Ready",
  conditionally_ready: "Conditionally Ready",
  not_ready: "Not Ready",
  needs_review: "Needs Review",
};
