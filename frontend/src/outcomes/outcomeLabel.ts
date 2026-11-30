// One way to name a Student Outcome wherever several sets can be offered at
// once (V-109): the code first, then the set it belongs to, so two sets that
// both have "SO1" never look like the same choice.
export function outcomeOptionLabel(code: string, setTitle: string | null | undefined): string {
  const set = setTitle?.trim();
  return set ? `${code.trim()}, ${set}` : code.trim();
}

// A set's card shows this many codes and counts the rest.
export const SET_CARD_CODE_LIMIT = 8;

/** The codes a set's card draws and how many it leaves out. */
export function shownCodes(codes: readonly string[], limit: number = SET_CARD_CODE_LIMIT): { shown: string[]; more: number } {
  return { shown: codes.slice(0, limit), more: Math.max(0, codes.length - limit) };
}

export function taggedCriteriaLabel(count: number): string {
  return `Tagged in ${count} ${count === 1 ? "criterion" : "criteria"}`;
}
