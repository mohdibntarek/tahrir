import { describe, expect, it } from 'vitest';
import { lineStartOffset, matchTextToQmd, parseQmdBlocks, similarity, tokenize } from '../src/fuzzy';

const qmd = `---
title: "Sample"
---

# Introduction

This is the **first** paragraph with a [link](https://example.com) and a footnote.[^1]

See @fig-plot for the result.

[^1]: A footnote.

::: {.callout-note}
## A callout

Callout text inside a callout.
:::

\`\`\`{python}
#| label: fig-plot
#| fig-cap: "A plot"
import matplotlib.pyplot as plt
plt.plot([1, 2, 3], [1, 4, 9])
plt.show()
\`\`\`

This is a second paragraph after the code.

- First item
- Second item
`;

describe('qmd block parsing', () => {
  it('indexes blocks with line ranges and skips fences/front matter', () => {
    const blocks = parseQmdBlocks(qmd);
    expect(blocks.some((block) => block.raw.includes('title: "Sample"'))).toBe(false);
    const intro = blocks.find((block) => block.raw.startsWith('# Introduction'));
    expect(intro?.type).toBe('heading');
    expect(intro?.startLine).toBe(5);
    const callout = blocks.find((block) => block.raw === 'Callout text inside a callout.');
    expect(callout?.type).toBe('prose');
    const code = blocks.find((block) => block.type === 'code');
    expect(code?.raw).toContain('#| label: fig-plot');
    expect(code?.startLine).toBeGreaterThan(15);
  });

  it('parses labelled display math with the label on the closing delimiter line', () => {
    const source = ['# Math', '', '$$', 'x = \\frac{-b}{2a}', '$$ {#eq-quadratic}', '', 'After math.'].join('\n');
    const blocks = parseQmdBlocks(source);
    const math = blocks.find((block) => block.type === 'math');
    expect(math?.startLine).toBe(3);
    expect(math?.endLine).toBe(5);
    expect(math?.raw).toContain('{#eq-quadratic}');
    expect(blocks[blocks.length - 1]?.raw).toBe('After math.');
  });

  it('does not include fenced-div marker lines as prose blocks', () => {
    const blocks = parseQmdBlocks(qmd);
    expect(blocks.some((block) => block.raw.startsWith(':::'))).toBe(false);
  });
});

describe('fuzzy matching to qmd', () => {
  it('matches a transformed callout paragraph', () => {
    const result = matchTextToQmd('A callout\n\nCallout text inside a callout.', qmd);
    expect(result.status).toBe('matched');
    expect(result.best?.block.raw).toBe('Callout text inside a callout.');
  });

  it('matches a resolved crossref in generated notebook prose', () => {
    const result = matchTextToQmd('See Figure 1 for the result.', qmd);
    expect(result.status).toBe('matched');
    expect(result.best?.block.raw).toContain('@fig-plot');
  });

  it('matches an ipynb code cell source against the qmd code block', () => {
    const source = ['import matplotlib.pyplot as plt', 'plt.plot([1, 2, 3], [1, 4, 9])', 'plt.show()'].join('\n');
    const result = matchTextToQmd(source, qmd);
    expect(result.status).toBe('matched');
    expect(result.best?.block.type).toBe('code');
    expect(result.best?.block.raw).toContain('#| label: fig-plot');
  });

  it('returns ambiguous when identical sentences occur in multiple blocks', () => {
    const duplicate = ['# Chapter', '', 'Repeated paragraph.', '', 'Other text.', '', 'Repeated paragraph.', ''].join('\n');
    const result = matchTextToQmd('Repeated paragraph.', duplicate);
    expect(result.status).toBe('ambiguous');
    expect(result.candidates).toHaveLength(2);
  });

  it('returns none for unrelated text', () => {
    const result = matchTextToQmd('A completely unrelated sentence about quantum gravity.', qmd);
    expect(result.status).toBe('none');
  });

  it('normalizes markdown and crossrefs for comparison', () => {
    expect(tokenize('See @fig-plot and **bold** text.')).toEqual(['see', 'and', 'bold', 'text']);
    expect(similarity('See @fig-plot for the result.', 'See Figure 2.4 for the result.')).toBeGreaterThan(0.9);
    expect(lineStartOffset('a\nb\nc', 2)).toBe(2);
  });
});
