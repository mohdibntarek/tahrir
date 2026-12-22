import { describe, expect, it } from 'vitest';
import { buildMarkdownOnlyNotebook, executableCodeBlocksEqual } from '../src/markdown-preview';

describe('markdown-only preview notebook', () => {
  it('strips heading attributes from the visible markdown while keeping code cells', () => {
    const qmd = '# The review walkthrough {#sec-walkthrough}\n\n## Section {#custom .unnumbered}\n\nParagraph.\n\n```{python}\nprint("hi")\n```\n';
    const notebook = buildMarkdownOnlyNotebook(qmd, null);
    const markdown = notebook.cells.find((cell) => cell.cell_type === 'markdown');
    expect(markdown?.source).toContain('# The review walkthrough');
    expect(markdown?.source).toContain('## Section');
    expect(markdown?.source).not.toContain('{#');
    expect(notebook.cells.some((cell) => cell.cell_type === 'code')).toBe(true);
  });

  it('detects executable code chunk changes separately from markdown edits', () => {
    const fence = '```';
    const base = `# Title\n\nText.\n\n${fence}{python}\nprint(1)\n${fence}\n`;
    expect(executableCodeBlocksEqual(`${base}\nMore markdown.\n`, base)).toBe(true);
    expect(executableCodeBlocksEqual(base.replace('print(1)', 'print(2)'), base)).toBe(false);
    expect(executableCodeBlocksEqual(`${base}\n${fence}{r}\nx <- 1\n${fence}\n`, base)).toBe(false);
  });
});
