import { StatusChip } from "./StatusChip";

/**
 * A program as a chip, or one chip per program when a record belongs to
 * several. Names are printed exactly as the payload gives them. With nothing
 * to show it draws `empty` when given, else nothing.
 */
export function ProgramChips({ program, empty }: { program: string | readonly string[] | null | undefined; empty?: string }) {
  const names = (Array.isArray(program) ? program : program ? [program] : []).filter((name: string) => name.trim());
  if (names.length === 0) return empty ? <StatusChip tone="neutral">{empty}</StatusChip> : null;
  return <>{names.map((name: string) => <StatusChip key={name} tone="neutral" title={`Program: ${name}`}>{name}</StatusChip>)}</>;
}
