// Plain names for the AI steps and models the system records. Internal ids
// stay in the technical record; a person reads these labels.
const PROMPT_LABELS: Record<string, string> = {
  agreement_pairing: "Grading agreement review",
  claim_support: "Claim and citation review",
  image_table_extraction: "Image and table reading",
  ping: "AI service check",
  rubric_decomposition: "Rubric preparation",
  semantic_grading: "Semantic criterion review",
};

const MODEL_LABELS: Record<string, string> = {
  fake: "Test fixtures (no AI model)",
};

function sentenceCase(id: string): string {
  const words = id.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : "Recorded AI step";
}

/** A known step by its label; an unknown one as readable words, never the raw id. */
export function promptLabel(promptType: string): string {
  return Object.hasOwn(PROMPT_LABELS, promptType) ? PROMPT_LABELS[promptType] : sentenceCase(promptType);
}

export function hasPromptLabel(promptType: string): boolean {
  return Object.hasOwn(PROMPT_LABELS, promptType);
}

/** A real model keeps its own name; the test stand-in is named as one. */
export function modelLabel(model: string): string {
  return Object.hasOwn(MODEL_LABELS, model) ? MODEL_LABELS[model] : model;
}
