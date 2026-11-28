// Screen wording for the level explanation (V-102, V-109). Kept here, not in
// the component, so the words can change without touching layout.
export const AI_SUGGESTION_SKIPPED_COPY: Record<"quota" | "failed", string> = {
  quota: "No explanation: skipped to save AI calls for today.",
  failed: "No explanation: the explanation step did not return a usable answer.",
};
