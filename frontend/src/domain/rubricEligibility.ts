// Whether a rubric is eligible for a manuscript, purely by program. A rubric
// holds a list of programs; an empty list (or none given) means every
// program. Permissive by default: a manuscript with no program, or a rubric
// for every program, stays fully eligible -- never a lock-out just because a
// program has not been configured. A real block fires only when BOTH sides
// name programs and they share none. This mirrors the server's check
// (backend/app/program_links.py) and decides only what the instructor is
// OFFERED, never how a check is graded.

type Programs = string | readonly string[] | null | undefined;

function asList(programs: Programs): readonly string[] {
  if (Array.isArray(programs)) return programs.filter((name) => Boolean(name));
  return typeof programs === "string" && programs ? [programs] : [];
}

export function isRubricEligibleForProgram(
  manuscriptProgram: string | null | undefined,
  rubricPrograms: Programs,
): boolean {
  const offered = asList(rubricPrograms);
  return !manuscriptProgram || offered.length === 0 || offered.includes(manuscriptProgram);
}

/** Two program lists can be used together when either is empty (every
 * program) or they share at least one. Used for a Student Outcome set and
 * the rubric it would tag. */
export function programsOverlap(first: Programs, second: Programs): boolean {
  const a = asList(first);
  const b = asList(second);
  return a.length === 0 || b.length === 0 || a.some((name) => b.includes(name));
}
