import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyChanges, DEFAULT_DOCS_ONLY_PATTERNS, findCiConfig, loadCiConfig } from '../../scripts/ci-plan.mjs';

describe('CI change classification', () => {
  it('treats docs-only changes as skipping code CI', () => {
    const plan = classifyChanges(
      ['docs/github.md', 'README.md', 'notes/extra.md'],
      { docsOnlyPatterns: DEFAULT_DOCS_ONLY_PATTERNS },
    );
    expect(plan.docsOnly).toBe(true);
    expect(plan.runCode).toBe(false);
    expect(plan.codeFiles).toEqual([]);
    expect(plan.docsFiles).toHaveLength(3);
  });

  it('runs code CI when code or Quarto sources change', () => {
    const config = { docsOnlyPatterns: DEFAULT_DOCS_ONLY_PATTERNS };
    expect(classifyChanges(['docs/github.md', 'apps/gateway/src/app.ts'], config)).toMatchObject({
      docsOnly: false,
      runCode: true,
      codeFiles: ['apps/gateway/src/app.ts'],
    });
    expect(classifyChanges(['examples/book/chapter.qmd'], config)).toMatchObject({
      docsOnly: false,
      runCode: true,
      codeFiles: ['examples/book/chapter.qmd'],
    });
  });

  it('always classifies CI/routing configuration and workflow files as code', () => {
    const config = { docsOnlyPatterns: ['**'] };
    for (const file of [
      '.github/tahrir.yml',
      '_quarto.yml',
      '.github/workflows/ci.yml',
      'actions/review-preview/action.yml',
      'scripts/ci-plan.mjs',
    ]) {
      const plan = classifyChanges([file], config);
      expect(plan.docsOnly).toBe(false);
      expect(plan.runCode).toBe(true);
      expect(plan.codeFiles).toEqual([file]);
    }
  });

  it('rejects non-array docs-only configuration values', () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-ci-bad-config-'));
    try {
      const file = join(root, '.github', 'tahrir.json');
      mkdirSync(join(root, '.github'), { recursive: true });
      writeFileSync(file, JSON.stringify({ ci: { 'docs-only': '**' } }));
      expect(() => loadCiConfig(file)).toThrow(/must be an array/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('treats pushes with no changed files as full CI by default', () => {
    const plan = classifyChanges([], { docsOnlyPatterns: DEFAULT_DOCS_ONLY_PATTERNS });
    expect(plan.docsOnly).toBe(false);
    expect(plan.runCode).toBe(true);
  });

  it('loads patterns from .github/tahrir.json and auto-detects the config location', () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-ci-plan-'));
    try {
      mkdirSync(join(root, '.github'), { recursive: true });
      writeFileSync(
        join(root, '.github', 'tahrir.json'),
        JSON.stringify({ ci: { 'docs-only': ['handbook/**', 'README.md'] } }),
      );
      const found = findCiConfig({ bookDir: '.', cwd: root });
      expect(found).toBe(join(root, '.github', 'tahrir.json'));
      const config = loadCiConfig(found);
      expect(config.docsOnlyPatterns).toEqual(['handbook/**', 'README.md']);
      expect(classifyChanges(['handbook/intro.md'], config).docsOnly).toBe(true);
      expect(classifyChanges(['apps/api.ts'], config).docsOnly).toBe(false);

      writeFileSync(join(root, '_quarto.yml'), 'project:\n  type: book\n');
      expect(findCiConfig({ bookDir: '.', cwd: root })).toBe(join(root, '_quarto.yml'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
