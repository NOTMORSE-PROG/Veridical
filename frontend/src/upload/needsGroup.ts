import { UNGROUPED_LABEL } from "../domain/manuscriptLabel";
import type { BackgroundUpload } from "./BackgroundUploads";

/** A prepared manuscript filed under no group still needs its group: the
 * upload dialog that would have asked closed when the file went to the
 * background. */
export function needsGroup(item: BackgroundUpload): boolean {
  return item.phase === "done" && item.manuscriptId !== undefined && !item.groupConfirmed
    && (item.groupLabel === undefined || item.groupLabel === UNGROUPED_LABEL);
}
