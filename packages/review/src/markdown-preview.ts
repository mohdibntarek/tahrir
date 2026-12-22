import type { NotebookCell, NotebookDocument } from './types';

function sourceText(source: string | string[]): string {
  return Array.isArray(source) ? source.join('') : source;
}

function stripFrontMatterLines(lines: string[]): string[] {
  if (lines[0]?.trim() !== '---') return lines;
  let i = 1;
  while (i < lines.length && !['---', '...'].includes(lines[i].trim())) i += 1;
  return i < lines.length ? lines.slice(i + 1) : lines;
}

const FENCE_OPEN = /^\s*(`{3,}|~{3,})\s*\{([^}]*)\}/;
const DIV_FENCE = /^\s*:{3,}.*$/;

function stripHeadingAttributes(line: string): string {
  if (!/^\s{0,3}#{1,6}\s+/.test(line)) return line;
  return line.replace(/\s*\{[^{}]*\}\s*$/, '');
}

/** Extracts executable Quarto code chunks (` ```{python} ` etc.) for change detection. */
export function extractExecutableCodeBlocks(qmd: string): string[] {
  const lines = stripFrontMatterLines(qmd.split('\n'));
  const blocks: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      i += 1;
      continue;
    }
    const marker = open[1];
    const closeRe = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
    const start = i;
    i += 1;
    while (i < lines.length && !closeRe.test(lines[i])) i += 1;
    if (i < lines.length) i += 1;
    blocks.push(lines.slice(start, i).join('\n'));
  }
  return blocks;
}

export function executableCodeBlocksEqual(a: string, b: string): boolean {
  const left = extractExecutableCodeBlocks(a);
  const right = extractExecutableCodeBlocks(b);
  if (left.length !== right.length) return false;
  return left.every((block, index) => block === right[index]);
}

/**
 * Builds a read-only preview notebook for markdown-only edits without running
 * Quarto or executing code. Code cells are copied from the previous preview
 * (including outputs) when their source is unchanged.
 */
export function buildMarkdownOnlyNotebook(qmd: string, previous: NotebookDocument | null): NotebookDocument {
  const lines = stripFrontMatterLines(qmd.split('\n'));
  const cells: NotebookCell[] = [];
  const previousCodeCells = (previous?.cells ?? []).filter((cell) => cell.cell_type === 'code');
  const usedCodeCells = new Set<number>();
  let markdown: string[] = [];

  const flushMarkdown = () => {
    const text = markdown.join('\n').replace(/^\n+|\n+$/g, '');
    markdown = [];
    if (!text.trim()) return;
    cells.push({ cell_type: 'markdown', source: text });
  };

  let i = 0;
  while (i < lines.length) {
    const open = FENCE_OPEN.exec(lines[i]);
    if (!open) {
      if (!DIV_FENCE.test(lines[i])) markdown.push(stripHeadingAttributes(lines[i]));
      i += 1;
      continue;
    }
    flushMarkdown();
    const marker = open[1];
    const closeRe = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
    i += 1;
    const body: string[] = [];
    while (i < lines.length && !closeRe.test(lines[i])) {
      body.push(lines[i]);
      i += 1;
    }
    if (i < lines.length) i += 1;
    const source = body.filter((line) => !/^\s*#\|\s*/.test(line)).join('\n');
    const previousIndex = previousCodeCells.findIndex(
      (cell, index) => !usedCodeCells.has(index) && sourceText(cell.source).trim() === source.trim(),
    );
    if (previousIndex >= 0) {
      usedCodeCells.add(previousIndex);
      const previousCell = previousCodeCells[previousIndex];
      cells.push({
        ...previousCell,
        cell_type: 'code',
        source,
        outputs: previousCell.outputs ?? [],
      });
    } else {
      cells.push({ cell_type: 'code', source, outputs: [] });
    }
  }
  flushMarkdown();
  return {
    cells,
    metadata: previous?.metadata ?? {},
    nbformat: previous?.nbformat ?? 4,
    nbformat_minor: previous?.nbformat_minor ?? 5,
  };
}
