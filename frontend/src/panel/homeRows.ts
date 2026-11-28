// The panelist home's rows (V-109, 4.13).
import type { HomeCheckOut, HomeGroupOut } from "../api/types";

export interface HomeRow {
  group: HomeGroupOut;
  check: HomeCheckOut;
  // Earlier finished checks of the same group, newest first.
  earlier?: HomeCheckOut[];
}

/** One row per group: its latest finished check, which is the one the
 * instructor compares, with the earlier checks kept beside it. The server
 * lists each group's checks newest first. */
export function latestRows(groups: readonly HomeGroupOut[]): HomeRow[] {
  return groups.flatMap((group) => {
    const [latest, ...earlier] = [...group.checks].sort((a, b) =>
      (b.finished_at ?? "").localeCompare(a.finished_at ?? "") || b.check_run_id - a.check_run_id);
    return latest ? [{ group, check: latest, earlier }] : [];
  });
}

