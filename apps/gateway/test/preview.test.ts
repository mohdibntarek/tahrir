import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareQmdForIpynbPreview, renderLocalPreview } from '../src/preview';

describe('local preview qmd preparation', () => {
  const qmd = [
    '# Plot',
    '',
    'See @fig-plot.',
    '',
    '```{python}',
    '#| label: fig-plot',
    '#| fig-cap: "A simple plot"',
    'import matplotlib.pyplot as plt',
    'plt.plot([1, 2], [3, 4])',
    'plt.show()',
    '```',
    '',
    'After.',
  ].join('\n');

  it('removes float figure options that drop images and keeps captions visible', () => {
    const prepared = prepareQmdForIpynbPreview(qmd);
    expect(prepared).not.toContain('#| label: fig-plot');
    expect(prepared).not.toContain('#| fig-cap:');
    expect(prepared).toContain('See the figure.');
    expect(prepared).toContain('import matplotlib.pyplot as plt');
    expect(prepared).toContain('**A simple plot**');
    expect(prepared.indexOf('**A simple plot**')).toBeGreaterThan(prepared.indexOf('plt.show()'));
  });

  it('leaves non-figure chunks and other labels unchanged', () => {
    const source = '# Test\n\n```{python}\n#| label: summary-output\nprint("ok")\n```\n';
    expect(prepareQmdForIpynbPreview(source)).toBe(source);
  });

  it.skipIf(process.platform === 'win32')('isolates HOME/TMP and strips secret env for local preview subprocesses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tahrir-fake-quarto-'));
    const fakeQuarto = join(dir, 'quarto');
    const checkPath = join(dir, 'env-check.txt');
    writeFileSync(
      fakeQuarto,
      `#!/bin/sh
printf '%s\\n' "$HOME" "$TMPDIR" "$TAHRIR_TEST_SECRET" > '${checkPath}'
cat > chapter.ipynb <<'JSON'
{"cells":[{"cell_type":"markdown","source":"ok"}],"nbformat":4,"nbformat_minor":5}
JSON
`,
    );
    chmodSync(fakeQuarto, 0o755);
    const previous = process.env.TAHRIR_TEST_SECRET;
    process.env.TAHRIR_TEST_SECRET = 'gateway-secret';
    try {
      const result = await renderLocalPreview('# Test', { quartoBin: fakeQuarto, timeoutMs: 2000 });
      expect(result).toMatchObject({ cells: [{ cell_type: 'markdown', source: 'ok' }] });
      const [home, tmp, secret = ''] = readFileSync(checkPath, 'utf8').split('\n');
      expect(home).toBe(tmp);
      expect(home.startsWith(tmpdir())).toBe(true);
      expect(secret).toBe('');
    } finally {
      if (previous === undefined) delete process.env.TAHRIR_TEST_SECRET;
      else process.env.TAHRIR_TEST_SECRET = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('times out and rejects a hung render without hanging the request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tahrir-fake-quarto-hang-'));
    const fakeQuarto = join(dir, 'quarto');
    writeFileSync(fakeQuarto, '#!/bin/sh\nsleep 5\n');
    chmodSync(fakeQuarto, 0o755);
    try {
      const started = Date.now();
      await expect(renderLocalPreview('# Test', { quartoBin: fakeQuarto, timeoutMs: 50 })).rejects.toThrow(/timed out/);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
