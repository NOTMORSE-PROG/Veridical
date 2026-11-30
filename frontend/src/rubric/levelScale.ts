// Screen 4d: read a rating scale written inside a criterion's own text
// ("Beginner (1) ... Exemplary (4)", "1 = Poor, 2 = Fair, 3 = Good") as
// proposed levels. Deterministic, no model call: the patterns and the words
// that rule a match out live in levelScalePatterns.json. The result is only a
// proposal; the instructor confirms or edits it, and nothing is saved until
// they save the criteria.
import type { RubricLevel } from "../api/types";
import PATTERNS from "./levelScalePatterns.json";

interface ScalePattern {
  id: string;
  regex: string;
  consecutive: boolean;
}

interface ScaleConfig {
  patterns: ScalePattern[];
  min_levels: number;
  max_levels: number;
  max_points: number;
  max_name_words: number;
  strip_leading_words: string[];
  excluded_names: string[];
  excluded_preceding_words: string[];
}

const CONFIG = PATTERNS as ScaleConfig;

export interface ProposedScale {
  patternId: string;
  levels: RubricLevel[];
}

interface Found {
  name: string;
  points: number;
  start: number;
  end: number;
}

function cleanName(raw: string): string | null {
  const words = raw.trim().split(/\s+/);
  while (words.length > 1 && CONFIG.strip_leading_words.includes(words[0].toLowerCase())) words.shift();
  if (words.length === 0 || words.length > CONFIG.max_name_words) return null;
  if (words.some((word) => CONFIG.excluded_names.includes(word.toLowerCase()))) return null;
  return words.join(" ");
}

function precededByExcludedWord(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 16), start).trim().split(/\s+/).at(-1) ?? "";
  return CONFIG.excluded_preceding_words.includes(before.replace(/[^A-Za-z]/g, "").toLowerCase());
}

function matches(text: string, pattern: ScalePattern): Found[] {
  const found: Found[] = [];
  for (const match of text.matchAll(new RegExp(pattern.regex, "g"))) {
    const groups = match.groups ?? {};
    const name = cleanName(groups.name ?? "");
    const points = Number(groups.points);
    const start = match.index ?? 0;
    if (!name || !Number.isFinite(points) || points < 0 || points > CONFIG.max_points) continue;
    if (precededByExcludedWord(text, start)) continue;
    found.push({ name, points, start, end: start + match[0].length });
  }
  return found;
}

function validScale(found: readonly Found[], pattern: ScalePattern): boolean {
  if (found.length < CONFIG.min_levels || found.length > CONFIG.max_levels) return false;
  const names = new Set(found.map((item) => item.name.toLowerCase()));
  const points = [...new Set(found.map((item) => item.points))].sort((a, b) => a - b);
  // Each level has its own name and its own points, and one is worth more than 0.
  if (names.size !== found.length || points.length !== found.length || points.at(-1)! <= 0) return false;
  if (pattern.consecutive) {
    const first = points[0];
    if ((first !== 0 && first !== 1) || points.some((value, index) => value !== first + index)) return false;
  }
  return true;
}

/** The text after each level's label, up to the next label, as its description. */
function describe(text: string, found: readonly Found[]): string[] {
  return found.map((item, index) => {
    const until = index + 1 < found.length ? found[index + 1].start : text.length;
    return text.slice(item.end, until).replace(/^[\s:;,.=\p{Pd}]+/u, "").replace(/[\s;,]+$/, "").trim();
  });
}

export function readWrittenScale(text: string): ProposedScale | null {
  const source = text.replace(/\s+/g, " ").trim();
  if (!source) return null;
  for (const pattern of CONFIG.patterns) {
    const found = matches(source, pattern);
    if (!validScale(found, pattern)) continue;
    const descriptions = describe(source, found);
    const levels = found
      .map((item, index) => ({ name: item.name, points: item.points, descriptor: descriptions[index] }))
      // Lowest first, as the levels editor lists them.
      .sort((a, b) => a.points - b.points)
      .map((item, index): RubricLevel => ({ level: index + 1, name: item.name, descriptor: item.descriptor, points: item.points, origin: "instructor" }));
    return { patternId: pattern.id, levels };
  }
  return null;
}
