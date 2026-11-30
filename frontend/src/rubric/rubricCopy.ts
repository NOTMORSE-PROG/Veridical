// V-108: the words the rubric screens, the picker and the report use for a
// rubric's levels and its pass mark. Kept as data so the wording can change
// in one place.

/** A rubric with no levelled paper criteria cannot show points, a pass mark
 * or anything for panel members to score. */
export const NO_LEVELS_WARNING =
  "This rubric has no levels with points, so it will show no points or pass mark, and panel members will have nothing to score for it. Add levels in criteria review.";

/** The same warning on the criteria screen itself, where the fix is below. */
export const NO_LEVELS_WARNING_HERE =
  "This rubric has no levels with points, so it will show no points or pass mark, and panel members will have nothing to score for it. Add levels to its criteria below.";

export const NO_LEVELS_TITLE = "No levels with points";

/** Shown instead of met or not met while the points are only suggested. */
export const RESULT_AFTER_CONFIRMATION = "Met or not met is stated once the levels are confirmed";
export const RESULT_AFTER_CONFIRMATION_SHORT = "Stated once levels are confirmed";

export const LEVELS_EDITOR_COPY = {
  heading: "Levels and points",
  intro: "List the levels from lowest to highest. Each level needs a name and its points; the description says what work at that level looks like.",
  owned: "Levels you add, remove or reorder here are your own scale: VERIDICAL no longer compares them with the uploaded rubric.",
  addFirst: "Add levels with points",
  edit: "Edit levels",
  done: "Done",
  addLevel: "Add level",
  removeAll: "Remove all levels",
  copyToAll: "Copy these levels to all criteria in this rubric",
  none: "No levels with points. The report shows no points for this criterion and panel members have nothing to score.",
  readFromText: "Read levels from the criterion text",
  foundTitle: "Levels found in the text",
  notFound: "No written scale found in this criterion's text.",
  useFound: "Use these levels",
  replaceWithFound: "Replace with these levels",
  dismissFound: "Dismiss",
  foundHint: "Check them before saving. Nothing is saved until you save the criteria.",
} as const;

/** The Rubrics page's re-run action and its one-line explanation. */
export const RERUN_FROM_RUBRIC_COPY = {
  action: "Check manuscripts again with this rubric",
  explain: "Each chosen manuscript gets a new check; its earlier report stays as it was.",
} as const;
