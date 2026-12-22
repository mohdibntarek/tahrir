import { mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDocs } from '../../scripts/build-docs.mjs';
import { parseGitHubRemoteRepo, resolveDocsBasePath } from '../../scripts/publish-docs.mjs';
import { createDocsRequestHandler } from '../../scripts/serve-docs.mjs';

describe('GitHub Pages docs builder', () => {
  it('builds separate user and developer documentation routes', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tahrir-docs-test-'));
    try {
      const result = buildDocs({ outDir });
      expect(result.pages.map((page: { route: string }) => page.route)).toEqual(
        expect.arrayContaining(['/', '/user/', '/developer/', '/developer/embedding/', '/developer/gateway/', '/developer/github/']),
      );
      const home = readFileSync(join(outDir, 'index.html'), 'utf8');
      expect(home).toContain('User documentation');
      expect(home).toContain('Developer documentation');
      expect(home).toContain('href="/user/"');
      expect(home).toContain('href="/developer/"');
      expect(home).toContain('class="skip-link" href="#main-content"');
      expect(home).toContain('id="main-content"');
      expect(home).toContain('class="sidebar-heading"');
      expect(home).toContain('<nav class="sidebar-nav" aria-label="Documentation">');
      expect(home).not.toContain('<h2>User documentation</h2>\n        <a');
      const user = readFileSync(join(outDir, 'user', 'index.html'), 'utf8');
      expect(user).toContain('Tahrir user guide');
      expect(user).toContain('aria-current="page"');
      expect(user).toContain('href="/developer/gateway/"');
      expect(user).not.toContain('id="development"');
      const developer = readFileSync(join(outDir, 'developer', 'index.html'), 'utf8');
      expect(developer).toContain('Development');
      expect(developer).toContain('href="/developer/embedding/"');
      const gateway = readFileSync(join(outDir, 'developer', 'gateway', 'index.html'), 'utf8');
      expect(gateway).toContain('Environment variables');
      expect(gateway).toContain('aria-current="page"');
      expect(gateway).toContain('aria-current="location"');
      expect(gateway).toContain('class="table-wrap"');
      expect(gateway).toMatch(/<a[^>]*>View source on GitHub<span class="sr-only"> \(opens in a new tab\)<\/span><\/a>/);
      expect(existsSync(join(outDir, 'assets', 'docs.css'))).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('prefixes routes for project GitHub Pages base paths', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tahrir-docs-base-test-'));
    try {
      buildDocs({ outDir, basePath: '/tahrir' });
      const home = readFileSync(join(outDir, 'index.html'), 'utf8');
      expect(home).toContain('href="/tahrir/user/"');
      expect(home).toContain('href="/tahrir/developer/"');
      expect(home).toContain('href="/tahrir/assets/docs.css"');
      const gateway = readFileSync(join(outDir, 'developer', 'gateway', 'index.html'), 'utf8');
      expect(gateway).toContain('href="/tahrir/developer/github/"');
      expect(() => buildDocs({ outDir, basePath: '/bad"path' })).toThrow(/DOCS_BASE_PATH/);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('resolves docs base paths for project, custom-domain and owner.github.io sites', () => {
    expect(resolveDocsBasePath({ owner: 'owner', repo: 'book' })).toBe('/book');
    expect(resolveDocsBasePath({ owner: 'owner', repo: 'book' }, 'docs.example.org')).toBe('');
    expect(resolveDocsBasePath({ owner: 'owner', repo: 'owner.github.io' })).toBe('');
    expect(resolveDocsBasePath({ owner: 'owner', repo: 'book' }, 'docs.example.org', '/custom')).toBe('/custom');
    expect(parseGitHubRemoteRepo('https://github.com/owner/my.book.git')).toEqual({ owner: 'owner', repo: 'my.book' });
    expect(parseGitHubRemoteRepo('git@github.com:owner/book.git')).toEqual({ owner: 'owner', repo: 'book' });
    expect(parseGitHubRemoteRepo('https://gitlab.com/owner/book.git')).toBeNull();
  });

  it('serves docs safely with directory indexes and no traversal or symlinks', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'tahrir-docs-serve-'));
    const outside = mkdtempSync(join(tmpdir(), 'tahrir-docs-outside-'));
    try {
      mkdirSync(join(outDir, 'user'), { recursive: true });
      writeFileSync(join(outDir, 'user', 'index.html'), '<h1>User</h1>');
      writeFileSync(join(outDir, '.secret'), 'hidden');
      writeFileSync(join(outside, 'secret.txt'), 'outside');
      symlinkSync(join(outside, 'secret.txt'), join(outDir, 'leak.txt'));
      const handler = createDocsRequestHandler(outDir);
      const user = handler(new Request('http://localhost/user'));
      expect(user.status).toBe(200);
      expect(await user.text()).toContain('User');
      expect(handler(new Request('http://localhost/user', { method: 'HEAD' })).status).toBe(200);
      expect(handler(new Request('http://localhost/.secret')).status).toBe(404);
      expect(handler(new Request('http://localhost/leak.txt')).status).toBe(404);
      expect(handler(new Request('http://localhost/%2e%2e/secret.txt')).status).toBe(404);
      expect(handler(new Request('http://localhost/user', { method: 'POST' })).status).toBe(405);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
