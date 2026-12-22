import { diffArrays } from 'diff';

interface Hunk {
  start: number;
  end: number;
  replacement: string[];
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function computeHunks(base: string[], side: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let basePos = 0;
  let active: { start: number; replacement: string[] } | null = null;

  const flush = () => {
    if (!active) return;
    hunks.push({ start: active.start, end: basePos, replacement: active.replacement });
    active = null;
  };

  for (const change of diffArrays(base, side)) {
    const lines = [...change.value];
    if (!change.added && !change.removed) {
      flush();
      basePos += lines.length;
      continue;
    }
    if (!active) active = { start: basePos, replacement: [] };
    if (change.removed) {
      basePos += lines.length;
    } else if (change.added) {
      active.replacement.push(...lines);
    }
  }
  flush();
  return hunks;
}

function sameHunk(a: Hunk, b: Hunk): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    a.replacement.length === b.replacement.length &&
    a.replacement.every((line, index) => line === b.replacement[index])
  );
}

function overlaps(a: Hunk, b: Hunk): boolean {
  const aInsert = a.start === a.end;
  const bInsert = b.start === b.end;
  if (aInsert && bInsert) return a.start === b.start;
  if (aInsert) return a.start > b.start && a.start < b.end;
  if (bInsert) return b.start > a.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/**
 * Line-based three-way merge. Returns null when both sides changed the same
 * region differently. Insertions at a shared boundary are treated as
 * non-overlapping so upstream and local additions at the same edge can coexist.
 */
export function mergeThreeWay(baseText: string, latestText: string, submittedText: string): string | null {
  if (latestText === submittedText) return latestText;
  if (latestText === baseText) return submittedText;
  if (submittedText === baseText) return latestText;

  const base = splitLines(baseText);
  const hunks = [...computeHunks(base, splitLines(latestText)), ...computeHunks(base, splitLines(submittedText))].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );

  const merged: Hunk[] = [];
  for (const hunk of hunks) {
    const previous = merged[merged.length - 1];
    if (previous && sameHunk(previous, hunk)) continue;
    if (previous && overlaps(previous, hunk)) return null;
    merged.push(hunk);
  }

  const output: string[] = [];
  let cursor = 0;
  for (const hunk of merged) {
    if (hunk.start < cursor) return null;
    output.push(...base.slice(cursor, hunk.start), ...hunk.replacement);
    cursor = hunk.end;
  }
  output.push(...base.slice(cursor));
  return output.join('');
}
