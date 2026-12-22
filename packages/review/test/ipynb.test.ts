// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { notebookMatchText, parseNotebook, renderMarkdownSafe, renderNotebook, sanitizePreviewMarkup, validateUrl } from '../src/ipynb';

const notebook = {
  nbformat: 4,
  nbformat_minor: 5,
  cells: [
    {
      id: 'md-1',
      cell_type: 'markdown',
      source: ['# Heading\n\n', 'First paragraph with **bold**.\n\n', 'Second paragraph.'],
    },
    {
      id: 'cell-plot',
      cell_type: 'code',
      source: ['#| label: fig-plot\n', 'print("hello")\n', 'plot()'],
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['hello\n'] },
        { output_type: 'display_data', data: { 'text/plain': ['<Figure>'] } },
      ],
      execution_count: 1,
    },
  ],
};

describe('read-only ipynb viewer', () => {
  it('second preview sanitization pass removes executable markup but keeps UI attributes', () => {
    const html = '<div class="tahrir-cell" data-cell-index="0" role="group" tabindex="0" aria-label="Code">' +
      '<img src="x" onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)">x</a>' +
      '<math><mi>x</mi></math><iframe src="https://evil.example"></iframe></div>';
    const out = sanitizePreviewMarkup(html);
    expect(out).not.toMatch(/<script|onerror|javascript:|<iframe/i);
    expect(out).toContain('class="tahrir-cell"');
    expect(out).toContain('data-cell-index="0"');
    expect(out).toContain('role="group"');
    expect(out).toContain('<math');
  });

  it('parses notebook JSON with string and array sources', () => {
    const doc = parseNotebook(notebook);
    expect(doc.cells).toHaveLength(2);
    expect(doc.cells[0].source).toContain('Second paragraph.');
    expect(doc.cells[1].id).toBe('cell-plot');
    expect(doc.cells[1].outputs).toHaveLength(2);
    expect(() => parseNotebook({ nope: true })).toThrow(/Invalid notebook/);
  });

  it('renders cells read-only with no editable controls and safe HTML', () => {
    const container = document.createElement('div');
    const malicious = {
      cells: [
        {
          cell_type: 'markdown',
          source: '# Safe\n\n<script>window.__pwned = true</script>\n<img src="x" onerror="window.__pwned = true">\n\n[link](https://example.com)',
        },
        { cell_type: 'code', source: 'print(1)', outputs: [{ output_type: 'stream', text: '1\n' }] },
      ],
    };
    renderNotebook(container, parseNotebook(malicious));
    const cells = container.querySelectorAll('.tahrir-cell');
    expect(cells).toHaveLength(2);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(container.querySelector('textarea, input, [contenteditable="true"]')).toBeNull();
    const link = container.querySelector('a');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(container.querySelector('.tahrir-code-source')?.textContent).toContain('print(1)');
    expect(container.querySelector('.tahrir-output-text')?.textContent).toContain('1');
  });

  it('sanitizes markdown rendered from notebook cells', () => {
    const html = renderMarkdownSafe('Hello <img src=x onerror="alert(1)"> <script>alert(1)</script>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).toContain('Hello');
  });

  it('renders inline and display TeX math as MathML in Markdown cells', () => {
    const container = document.createElement('div');
    renderNotebook(
      container,
      parseNotebook({
        cells: [
          {
            cell_type: 'markdown',
            source:
              'Inline $E = mc^2$ and a fraction $\\frac{a+b}{c}$.\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$ {#eq-quadratic}\n\n<div><span>$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$</span></div>',
          },
        ],
      }),
    );
    const body = container.querySelector('.tahrir-markdown-body');
    expect(body?.querySelectorAll('math').length).toBeGreaterThanOrEqual(4);
    expect(body?.querySelectorAll('.tahrir-math-display').length).toBeGreaterThanOrEqual(2);
    expect(body?.querySelector('.tahrir-math-inline math')?.textContent).toContain('E');
    const doc = parseNotebook({
      cells: [
        {
          cell_type: 'markdown',
          source: '$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$ {#eq-quadratic}',
        },
      ],
    });
    const displayMath = body?.querySelector('.tahrir-math-display');
    expect(notebookMatchText(doc.cells[0], displayMath ?? null)).toContain('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}');
    expect(notebookMatchText(doc.cells[0], displayMath?.querySelector('math') ?? null)).toContain('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}');
    // Inline code must not be converted into math.
    const codeContainer = document.createElement('div');
    renderNotebook(codeContainer, parseNotebook({ cells: [{ cell_type: 'markdown', source: 'Use `$not_math$` here.' }] }));
    expect(codeContainer.querySelector('math')).toBeNull();
  });

  it('preserves TeX matrices and standalone equals lines through Markdown rendering', () => {
    const container = document.createElement('div');
    renderNotebook(
      container,
      parseNotebook({
        cells: [
          {
            cell_type: 'markdown',
            source: [
              'The in-plane constitutive matrix is',
              '',
              '$$',
              'C_{\\mathrm{pe}}',
              '=',
              '\\begin{pmatrix}',
              '\\lambda+2\\mu & \\lambda & 0 \\\\',
              '\\lambda & \\lambda+2\\mu & 0 \\\\',
              '0 & 0 & \\mu',
              '\\end{pmatrix}.',
              '$$',
              '',
              'Both matrices have the same shear modulus $\\mu$.',
            ].join('\n'),
          },
        ],
      }),
    );
    const body = container.querySelector('.tahrir-markdown-body');
    const display = body?.querySelector('.tahrir-math-display');
    const table = display?.querySelector('mtable');
    expect(display).toBeTruthy();
    expect(table?.querySelectorAll('mtr')).toHaveLength(3);
    expect(table?.querySelectorAll('mtd')).toHaveLength(9);
    expect(display?.getAttribute('data-tex')).toContain('\\begin{pmatrix}');
    expect(body?.querySelector('h1')).toBeNull();
    expect(body?.textContent).not.toContain('TAHRIRMATHTOKEN');
    expect(body?.textContent).not.toContain('\\begin{pmatrix}');
  });

  it('shows a not-executed notice under code blocks without outputs in no-code mode', () => {
    const container = document.createElement('div');
    renderNotebook(
      container,
      parseNotebook({
        cells: [
          { cell_type: 'code', source: 'x = 1', outputs: [] },
          { cell_type: 'code', source: 'print(1)', outputs: [{ output_type: 'stream', text: '1\n' }] },
        ],
      }),
      { codeNotExecuted: true },
    );
    const notices = container.querySelectorAll('.tahrir-code-not-executed');
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toBe('Code not executed in this preview');
    for (const cell of container.querySelectorAll('.tahrir-code-cell')) {
      if (cell.querySelector('.tahrir-output-text')) expect(cell.querySelector('.tahrir-code-not-executed')).toBeNull();
    }
  });

  it('renders rich output types: images, SVG, JSON, LaTeX and fallbacks', () => {
    const container = document.createElement('div');
    renderNotebook(
      container,
      parseNotebook({
        cells: [
          {
            cell_type: 'code',
            source: 'rich outputs',
            outputs: [
              { output_type: 'display_data', data: { 'image/png': 'iVBORw0KGgo=' } },
              { output_type: 'display_data', data: { 'image/svg+xml': '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>' } },
              { output_type: 'display_data', data: { 'application/json': { ok: true, count: 2 } } },
              { output_type: 'display_data', data: { 'text/latex': 'x^2 + y^2' } },
              { output_type: 'display_data', data: { 'application/vnd.example+json': { value: 1 } } },
              { output_type: 'stream', text: ['line one\n', 'line two\n'] },
            ],
          },
        ],
      }),
    );
    const images = container.querySelectorAll<HTMLImageElement>('.tahrir-output-image');
    expect(images).toHaveLength(2);
    expect(images[0].src).toContain('data:image/png;base64,');
    expect(images[1].src).toContain('data:image/svg+xml');
    expect(container.textContent).toContain('"count": 2');
    expect(container.querySelector('math')).toBeTruthy();
    expect(container.textContent).toContain('application/vnd.example+json');
    expect(container.textContent).toContain('line one');
  });

  it('returns visible paragraph text for prose clicks and code source for code/output clicks', () => {
    const container = document.createElement('div');
    renderNotebook(container, parseNotebook(notebook));
    const paragraphs = container.querySelectorAll('.tahrir-markdown-cell p');
    expect(paragraphs).toHaveLength(2);
    expect(notebookMatchText(parseNotebook(notebook).cells[0], paragraphs[1])).toBe('Second paragraph.');
    expect(notebookMatchText(parseNotebook(notebook).cells[1], paragraphs[1])).toContain('print("hello")');
  });

  it('strips spoofed overlay classes, ids and data attributes from preview HTML and links', () => {
    const html = renderMarkdownSafe(
      '<div class="tahrir-overlay" id="spoof" data-action="close" data-candidate="0">' +
        '<a href="javascript:alert(1)" data-action="close" class="tahrir-overlay">bad link</a>' +
        '<a href="data:text/html,<script>alert(1)</script>">data link</a>' +
        '<img src="x" onerror="window.__pwned=true">' +
        '</div>',
    );
    expect(html).not.toContain('data-action');
    expect(html).not.toContain('data-candidate');
    expect(html).not.toContain('tahrir-overlay');
    expect(html).not.toContain('id="spoof"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('onerror');
  });

  it('hardens links, media and focus labels in rendered notebook cells', () => {
    const container = document.createElement('div');
    renderNotebook(
      container,
      parseNotebook({
        cells: [
          {
            cell_type: 'markdown',
            source:
              '# Heading\n\n' +
              '<div class="tahrir-window" data-action="close">spoof</div>\n\n' +
              '[safe](https://example.com) [proto](//evil.example/x) [js](javascript:alert(1))\n' +
              '<img src="data:image/png;base64,iVBORw0KGgo=" alt="ok">\n' +
              '<img src="javascript:alert(1)" alt="bad">\n' +
              '<area href="https://example.com/map">',
          },
        ],
      }),
    );
    const cell = container.querySelector<HTMLElement>('.tahrir-cell');
    expect(cell?.getAttribute('role')).toBe('group');
    expect(cell?.tabIndex).toBe(0);
    expect(cell?.getAttribute('aria-label')).toContain('Markdown:');
    expect(cell?.getAttribute('aria-label')).not.toContain('Press Enter or Space');
    expect(container.querySelector('[data-action]')).toBeNull();
    expect(container.querySelector('.tahrir-window')).toBeNull();
    expect(container.querySelector('area')).toBeNull();
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a'));
    const dangerous = links.filter((link) => {
      const href = link.getAttribute('href') ?? '';
      return /(?:^|\/\/)evil\.example|javascript:/i.test(href);
    });
    expect(dangerous).toHaveLength(0);
    const safe = links.find((link) => link.textContent === 'safe');
    expect(safe?.getAttribute('href')).toBe('https://example.com');
    expect(safe?.getAttribute('rel')).toContain('noopener');
    const images = Array.from(container.querySelectorAll<HTMLImageElement>('img'));
    expect(images).toHaveLength(2);
    expect(images.every((img) => img.getAttribute('referrerpolicy') === 'no-referrer')).toBe(true);
    expect(images.some((img) => img.getAttribute('src')?.startsWith('javascript:'))).toBe(false);
  });

  it('only accepts safe http(s) URLs without embedded credentials', () => {
    expect(validateUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(validateUrl('http://localhost:8000/')).toBe('http://localhost:8000/');
    expect(validateUrl('javascript:alert(1)')).toBeNull();
    expect(validateUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(validateUrl('https://user:pass@example.com/')).toBeNull();
  });
});
