// Finding words inside a paragraph (W3C text quote selector style): a quote
// plus the few characters before and after it. Whitespace is compared as a
// single space, because a selection is stored with its spaces collapsed while
// the paragraph keeps whatever the author typed.

export interface TextRange {
  start: number;
  end: number;
}

interface Collapsed {
  text: string;
  /** For each character of `text`, where it sits in the original. */
  origin: number[];
}

function collapse(text: string): Collapsed {
  let out = "";
  const origin: number[] = [];
  let inSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    if (/\s/.test(text[index])) {
      if (inSpace) continue;
      inSpace = true;
      out += " ";
    } else {
      inSpace = false;
      out += text[index];
    }
    origin.push(index);
  }
  return { text: out, origin };
}

/** Spaces collapsed to one, as the stored quote and its context are written. */
export function collapseSpaces(text: string): string {
  return collapse(text).text;
}

/**
 * Where `quote` sits in `text`, or null when it cannot be placed with
 * confidence. With context, the occurrence whose neighbours match is chosen;
 * without it, the quote must occur exactly once, so a repeated phrase is never
 * guessed at.
 */
export function findQuote(text: string, quote: string, prefix?: string | null, suffix?: string | null): TextRange | null {
  const wanted = collapse(quote.trim()).text;
  if (!wanted) return null;
  const { text: flat, origin } = collapse(text);
  const hits: number[] = [];
  for (let from = flat.indexOf(wanted); from >= 0; from = flat.indexOf(wanted, from + 1)) hits.push(from);
  if (hits.length === 0) return null;
  const before = prefix ? collapse(prefix).text.trimEnd() : "";
  const after = suffix ? collapse(suffix).text.trimStart() : "";
  let chosen: number | undefined;
  if (before || after) {
    chosen = hits.find((hit) => flat.slice(0, hit).trimEnd().endsWith(before)
      && flat.slice(hit + wanted.length).trimStart().startsWith(after));
  } else if (hits.length === 1) {
    chosen = hits[0];
  }
  if (chosen === undefined) return null;
  return { start: origin[chosen], end: origin[chosen + wanted.length - 1] + 1 };
}

/** A recorded evidence excerpt as words to look for: the ellipses a long
 * excerpt is cut with are not part of the manuscript's text. */
export function excerptWords(excerpt: string): string {
  return excerpt.trim().replace(/^(?:\.{3}|\u2026)\s*/, "").replace(/\s*(?:\.{3}|\u2026)$/, "");
}

export interface TextMark extends TextRange {
  /** Findings and comments this stretch belongs to. */
  findingIds: number[];
  commentIds: number[];
  selected: boolean;
}

/** The text cut into stretches, each with the marks that cover it. */
export function textSegments(text: string, marks: readonly TextMark[]): { text: string; findingIds: number[]; commentIds: number[]; selected: boolean }[] {
  const cuts = [...new Set([0, text.length, ...marks.flatMap((mark) => [mark.start, mark.end])])]
    .filter((cut) => cut >= 0 && cut <= text.length)
    .sort((a, b) => a - b);
  const segments = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const [start, end] = [cuts[index], cuts[index + 1]];
    const covering = marks.filter((mark) => mark.start <= start && mark.end >= end);
    segments.push({
      text: text.slice(start, end),
      findingIds: covering.flatMap((mark) => mark.findingIds),
      commentIds: covering.flatMap((mark) => mark.commentIds),
      selected: covering.some((mark) => mark.selected),
    });
  }
  return segments;
}
