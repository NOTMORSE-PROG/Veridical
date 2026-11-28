// Screens 4h and 4w (V-108, backend V-102): why the automatic grading
// proposed a level and what the next level asks for. It is a suggestion, not
// a decision, so it sits closed behind its own disclosure and is drawn apart
// from quoted evidence. The label always comes from the server.
import type { AiSuggestion, CriterionLevel } from "../api/types";
import { Disclosure } from "../ui/Disclosure";
import { AI_SUGGESTION_SKIPPED_COPY } from "./aiSuggestionCopy";
import { StatusChip } from "../ui/StatusChip";

// A criterion without levels is graded pass, partial or fail; the server
// sends those codes, and they are said in words here.
const VERDICT_WORDS: Record<string, string> = { pass: "Meets the criterion", partial: "Partly meets the criterion", fail: "Does not meet the criterion" };

function isTopLevel(suggestion: AiSuggestion, level: CriterionLevel | null | undefined): boolean {
  if (suggestion.for_level === "pass") return true;
  return Boolean(level && level.name === suggestion.for_level && level.points === level.max_points);
}

export function AiSuggestionBox({ suggestion, level }: { suggestion: AiSuggestion; level?: CriterionLevel | null }) {
  const actions = suggestion.raise_actions.filter((action) => action.trim()).slice(0, 3);
  const top = isTopLevel(suggestion, level);
  return (
    <div className="signal-ai-suggestion">
      <div className="signal-ai-suggestion__head">
        <span className="signal-ai-suggestion__title">AI suggestion</span>
        <StatusChip>Not a decision</StatusChip>
      </div>
      <p className="signal-ai-suggestion__label">{suggestion.label}</p>
      <dl className="signal-ai-suggestion__facts">
        <div>
          <dt>Suggested level</dt>
          <dd>
            {VERDICT_WORDS[suggestion.for_level] ?? suggestion.for_level}
            {suggestion.proposed_only && " (the level the automatic grading proposed, not the recorded grade)"}
          </dd>
        </div>
        <div>
          <dt>Why this level</dt>
          <dd>{suggestion.level_rationale?.trim() || "No explanation was recorded for this suggestion."}</dd>
        </div>
        {top ? (
          <div><dt>Next level</dt><dd>This is the highest level.</dd></div>
        ) : <>
          {suggestion.next_level_gap?.trim() && (
            <div><dt>What the next level asks for</dt><dd>{suggestion.next_level_gap}</dd></div>
          )}
          {actions.length > 0 && (
            <div>
              <dt>What would raise it</dt>
              <dd><ol className="signal-ai-suggestion__actions">{actions.map((action) => <li key={action}>{action}</li>)}</ol></dd>
            </div>
          )}
        </>}
      </dl>
    </div>
  );
}

/** Nothing at all when the row carries no suggestion (older checks, rule
 * results, presentation criteria), unless the explanation step skipped the
 * row: then one line says why there is none. */
export function AiSuggestionDisclosure({ suggestion, level, criterionText, skippedReason }: {
  suggestion: AiSuggestion | null | undefined;
  level?: CriterionLevel | null;
  criterionText: string;
  skippedReason?: "quota" | "failed" | null;
}) {
  if (!suggestion) {
    return skippedReason ? <p className="signal-field-hint signal-ai-suggestion-skipped">{AI_SUGGESTION_SKIPPED_COPY[skippedReason]}</p> : null;
  }
  return (
    <Disclosure
      className="signal-ai-suggestion-disclosure"
      summary="Why this level, and what would raise it"
      summaryLabel={`Why this level, and what would raise it: ${criterionText}`}
    >
      <AiSuggestionBox suggestion={suggestion} level={level} />
    </Disclosure>
  );
}
