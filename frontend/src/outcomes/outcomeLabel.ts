// One way to name a Student Outcome wherever several sets can be offered at
// once (V-109): the code first, then the set it belongs to, so two sets that
// both have "SO1" never look like the same choice.
export function outcomeOptionLabel(code: string, setTitle: string | null | undefined): string {
  const set = setTitle?.trim();
  return set ? `${code.trim()}, ${set}` : code.trim();
}
