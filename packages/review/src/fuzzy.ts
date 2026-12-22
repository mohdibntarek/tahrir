import type { MatchCandidate, MatchResult, QmdBlock, QmdBlockType } from './types';

interface SourceLine {
  text: string;
  start: number;
  end: number;
}

function splitSourceLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let cursor = 0;
  const parts = source.split('\n');
  for (const text of parts) {
    lines.push({ text, start: cursor, end: cursor + text.length });
    cursor += text.length + 1;
  }
  return lines;
}

function isFenceStart(line: string): { marker: string; char: string } | null {
  const match = /^\s*(`{3,}|~{3,})/.exec(line);
  if (!match) return null;
  const marker = match[1];
  return { marker, char: marker[0] };
}

function isDivFence(line: string): boolean {
  return /^\s*:{3,}/.test(line);
}

function isHeading(line: string): boolean {
  return /^\s{0,3}#{1,6}\s+/.test(line);
}

function isListMarker(line: string): boolean {
  return /^\s{0,3}([-+*]|\d+[.)])\s+/.test(line);
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes('|') && /^\|?[\s:|-]+\|[\s:|-]*$/.test(trimmed) && /-/.test(trimmed);
}

function isMathFence(line: string): boolean {
  return line.trim().startsWith('$$');
}

function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

function makeBlock(
  type: QmdBlockType,
  lines: SourceLine[],
  startIndex: number,
  endIndex: number,
  source: string,
  ordinal: number,
): QmdBlock {
  const start = lines[startIndex].start;
  const end = lines[endIndex].end;
  return {
    id: `block-${ordinal}`,
    type,
    startLine: startIndex + 1,
    endLine: endIndex + 1,
    startOffset: start,
    endOffset: end,
    raw: source.slice(start, end),
  };
}

/**
 * Splits qmd source into coarse top-level blocks: prose paragraphs, headings,
 * fenced code/math blocks, lists and pipe tables. Fenced-div markers are skipped
 * so content inside callouts is still indexed at paragraph level.
 */
export function parseQmdBlocks(source: string): QmdBlock[] {
  const lines = splitSourceLines(source);
  const blocks: QmdBlock[] = [];
  let i = 0;
  let ordinal = 0;

  // YAML front matter is metadata, not reviewable prose.
  if (lines.length > 0 && lines[0].text.trim() === '---') {
    let j = 1;
    while (j < lines.length && !['---', '...'].includes(lines[j].text.trim())) j += 1;
    if (j < lines.length) i = j + 1;
  }

  const push = (type: QmdBlockType, start: number, end: number) => {
    blocks.push(makeBlock(type, lines, start, end, source, ordinal));
    ordinal += 1;
  };

  while (i < lines.length) {
    if (isBlank(lines[i].text) || isDivFence(lines[i].text)) {
      i += 1;
      continue;
    }

    const fence = isFenceStart(lines[i].text);
    if (fence) {
      const start = i;
      i += 1;
      while (i < lines.length) {
        const closing = new RegExp(`^\\s*${fence.char}{${fence.marker.length},}\\s*$`);
        if (closing.test(lines[i].text)) {
          i += 1;
          break;
        }
        i += 1;
      }
      push('code', start, Math.max(start, i - 1));
      continue;
    }

    if (isMathFence(lines[i].text)) {
      const start = i;
      const first = lines[i].text.trim();
      const rest = first.slice(2);
      // Single-line display math: $$ ... $$ (optionally followed by {#eq-label}).
      const singleLine = rest.length > 0 && rest.includes('$$');
      i += 1;
      if (!singleLine) {
        while (i < lines.length) {
          const closing = lines[i].text.trim().startsWith('$$');
          i += 1;
          if (closing) break;
        }
      }
      push('math', start, Math.max(start, i - 1));
      continue;
    }

    if (isHeading(lines[i].text)) {
      push('heading', i, i);
      i += 1;
      continue;
    }

    if (isTableSeparator(lines[i + 1]?.text ?? '') && lines[i].text.includes('|')) {
      const start = i;
      i += 2;
      while (i < lines.length && !isBlank(lines[i].text) && lines[i].text.includes('|')) i += 1;
      push('table', start, i - 1);
      continue;
    }

    if (isListMarker(lines[i].text)) {
      const start = i;
      i += 1;
      while (i < lines.length) {
        if (isBlank(lines[i].text)) {
          const next = i + 1;
          if (next < lines.length && (isListMarker(lines[next].text) || /^\s{2,}\S/.test(lines[next].text))) {
            i += 1;
            continue;
          }
          break;
        }
        if (isListMarker(lines[i].text) || /^\s{2,}\S/.test(lines[i].text)) {
          i += 1;
          continue;
        }
        break;
      }
      push('list', start, i - 1);
      continue;
    }

    // Ordinary paragraph: stop at a blank line, fence, div marker, heading,
    // list marker, table or display-math boundary.
    const start = i;
    i += 1;
    while (i < lines.length) {
      const line = lines[i].text;
      if (
        isBlank(line) ||
        isDivFence(line) ||
        isFenceStart(line) ||
        isMathFence(line) ||
        isHeading(line) ||
        isListMarker(line) ||
        (line.includes('|') && isTableSeparator(lines[i + 1]?.text ?? ''))
      ) {
        break;
      }
      i += 1;
    }
    push('prose', start, i - 1);
  }

  return blocks;
}

function decodeEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    hellip: '…',
  };
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => named[name.toLowerCase()] ?? match);
}

export function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));
}

/** Pandoc/Quarto-compatible-ish heading slug for matching HTML/ipynb anchors. */
export function headingSlug(text: string): string {
  return text
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\^[^\]]+\]/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_~]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, ' ')
    .trim()
    .replace(/[\s-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function qmdHeadingAnchor(raw: string): string {
  const explicit = /\{[^}]*#([A-Za-z0-9_.:-]+)[^}]*\}/.exec(raw);
  if (explicit) return explicit[1];
  return headingSlug(raw.replace(/^\s{0,3}#{1,6}\s+/, ''));
}

export function qmdHeadingText(raw: string): string {
  return raw
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/\{[^}]*\}\s*$/, '')
    .trim();
}

export function normalizeForMatch(input: string): string {
  let text = stripHtml(input);
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/^\s*:{3,}.*$/gm, ' ');
  text = text.replace(/^\s*(`{3,}|~{3,}).*$/gm, ' ');
  text = text.replace(/^\s*#\|\s*.*$/gm, ' ');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[[^\]]+\]\([^)]*\)/g, ' ');
  text = text.replace(/\[\^[^\]]+\]:?/g, ' ');
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, ' ');
  text = text.replace(/^\s{0,3}>\s?/gm, ' ');
  text = text.replace(/^\s{0,3}([-+*]|\d+[.)])\s+/gm, ' ');
  text = text.replace(/\{#[^}]+\}|\{\.[^}]+\}/g, ' ');
  // Crossrefs in qmd and their resolved rendered forms in generated ipynb.
  text = text.replace(/@(?:fig|tbl|sec|eq|lst|thm|lem|prp|cnj|def|exm|exr|sol|rem|alg|apx)-[\w-]+/gi, ' ');
  text = text.replace(/\b(?:figure|fig\.?|table|tbl\.?|section|sec\.?|equation|eq\.?|listing|theorem|chapter|appendix)\s+[a-z0-9]+(?:\.[0-9]+)*\b/gi, ' ');
  text = text.replace(/[`*_~]+/g, ' ');
  text = text.replace(/\\([\\`*_{}\[\]()#+\-.!])/g, '$1');
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

export function tokenize(input: string): string[] {
  return normalizeForMatch(input)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

function diceCoefficient(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const token of a) counts.set(token, (counts.get(token) ?? 0) + 1);
  let overlap = 0;
  for (const token of b) {
    const count = counts.get(token) ?? 0;
    if (count > 0) {
      overlap += 1;
      counts.set(token, count - 1);
    }
  }
  return (2 * overlap) / (a.length + b.length);
}

export function similarity(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  let score = diceCoefficient(ta, tb);
  const na = ta.join(' ');
  const nb = tb.join(' ');
  const shorter = na.length <= nb.length ? na : nb;
  const longer = na.length <= nb.length ? nb : na;
  if (shorter.length >= 12 && longer.includes(shorter)) score = Math.max(score, 0.96);
  return score;
}

export function blockMatchText(block: QmdBlock): string {
  if (block.type === 'code') {
    const fence = isFenceStart(block.raw.split('\n')[0] ?? '');
    const rawLines = block.raw.split('\n');
    const inner = rawLines
      .slice(fence ? 1 : 0, fence && rawLines.length > 1 ? -1 : undefined)
      .filter((line) => !/^\s*#\|\s*/.test(line));
    return inner.join('\n');
  }
  return block.raw;
}

export function matchTextToQmd(queryText: string, qmd: string, options?: { limit?: number }): MatchResult {
  const limit = options?.limit ?? 3;
  const queryTokens = tokenize(queryText);
  if (queryTokens.length === 0 || !qmd.trim()) return { status: 'none', candidates: [] };

  const blocks = parseQmdBlocks(qmd);
  const candidates: MatchCandidate[] = [];
  for (const block of blocks) {
    const score = similarity(queryText, blockMatchText(block));
    if (score > 0) candidates.push({ block, score });
  }
  candidates.sort((a, b) => b.score - a.score || a.block.startLine - b.block.startLine);
  const top = candidates.slice(0, limit);
  if (!top.length) return { status: 'none', candidates: [] };

  const best = top[0];
  const threshold = queryTokens.length <= 2 ? 0.9 : 0.68;
  if (best.score < threshold) return { status: 'none', candidates: top };
  const second = top[1];
  const ambiguous = Boolean(second && second.score >= threshold && best.score - second.score < 0.06);
  return ambiguous ? { status: 'ambiguous', best, candidates: top } : { status: 'matched', best, candidates: top };
}

export function lineStartOffset(source: string, line: number): number {
  if (line <= 1) return 0;
  let current = 1;
  for (let i = 0; i < source.length && current < line; i += 1) {
    if (source[i] === '\n') current += 1;
    if (current === line) return i + 1;
  }
  return source.length;
}
