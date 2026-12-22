import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildLocalLoaderConfig,
  createBookRequestHandler,
  findQuartoBookDir,
  injectReviewLoader,
  parseLocalReviewArgs,
  prepareLocalBookHtml,
  previewServerEnv,
} from '../../scripts/local-review.mjs';

describe('localhost review setup helpers', () => {
  it('parses repo, folder, port and opt-in local execution', () => {
    const defaults = parseLocalReviewArgs(['--repo', 'owner/book', '--folder', 'docs/book', '--port', '9000'], {});
    expect(defaults).toMatchObject({
      repo: 'owner/book',
      folder: 'docs/book',
      branch: 'main',
      port: 9000,
      localExecution: false,
      noBuild: false,
      noOpen: false,
    });
    expect(parseLocalReviewArgs(['--repo', 'owner/book', '--local-execution'], {}).localExecution).toBe(true);
    expect(parseLocalReviewArgs(['--repo', 'owner/book', '--local-auth'], {}).localAuth).toBe(true);
    expect(parseLocalReviewArgs(['--repo', 'owner/book', '--branch', 'release/1'], {}).branch).toBe('release/1');
    expect(() => parseLocalReviewArgs([], {})).toThrow('--repo owner/name is required');
    expect(() => parseLocalReviewArgs(['--repo', 'owner/../book'])).toThrow();
    expect(() => parseLocalReviewArgs(['--repo', 'owner/book', '--folder', '../secret'])).toThrow(/--folder/);
    expect(() => parseLocalReviewArgs(['--repo', 'owner/book', '--branch', '-bad'])).toThrow(/--branch/);
    expect(() => parseLocalReviewArgs(['--repo', 'owner/book', '--port', 'abc'])).toThrow(/--port/);
    expect(() => parseLocalReviewArgs(['--repo', 'owner/book', '--port', '65535'])).toThrow(/--port/);
    expect(() => parseLocalReviewArgs(['--repo', 'owner/book', '--port', '9000', '--gateway-port', '9000'])).toThrow(/--gateway-port/);
  });

  it('finds a nested Quarto book folder and honors an explicit folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-local-review-'));
    try {
      mkdirSync(join(root, 'docs', 'book'), { recursive: true });
      writeFileSync(join(root, 'docs', 'book', '_quarto.yml'), 'project:\n  type: book\n');
      expect(findQuartoBookDir(root, '')).toBe(join(root, 'docs', 'book'));
      expect(findQuartoBookDir(root, 'docs/book')).toBe(join(root, 'docs', 'book'));
      expect(() => findQuartoBookDir(root, 'missing')).toThrow('No _quarto.yml');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects symlinked book folders that escape the repository', () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-local-review-symlink-'));
    const outside = mkdtempSync(join(tmpdir(), 'tahrir-outside-'));
    try {
      writeFileSync(join(outside, '_quarto.yml'), 'project:\n  type: book\n');
      symlinkSync(outside, join(root, 'book-link'));
      expect(() => findQuartoBookDir(root, 'book-link')).toThrow(/symbolic link/);
      expect(() => findQuartoBookDir(root, '')).toThrow(/No Quarto book found/);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('configures a separate gateway origin and keeps repeated loader injection idempotent', () => {
    const config = buildLocalLoaderConfig({
      repo: 'owner/book',
      title: 'Review: Test',
      gatewayUrl: 'http://localhost:8788',
      previewEndpoint: 'http://localhost:8788/api/preview',
    });
    expect(config.gatewayUrl).toBe('http://localhost:8788');
    expect(config.previewEndpoint).toBe('http://localhost:8788/api/preview');
    const once = injectReviewLoader('<html><body><h1>Book</h1></body></html>', config);
    const twice = injectReviewLoader(once, config);
    expect(twice.match(/window\.TahrirReviewConfig/g)).toHaveLength(1);
    expect(twice.match(/tahrir-review\.js/g)).toHaveLength(1);
    expect(twice).toContain('http://localhost:8788');
  });

  it('builds a loopback environment for the gateway without a fixed session secret or STATIC_DIR', () => {
    const previousToken = process.env.TAHRIR_GITHUB_TOKEN;
    const previousStatic = process.env.STATIC_DIR;
    const previousSecret = process.env.SESSION_SECRET;
    delete process.env.TAHRIR_GITHUB_TOKEN;
    delete process.env.STATIC_DIR;
    delete process.env.SESSION_SECRET;
    try {
      const env = previewServerEnv({ repo: 'owner/book', port: 8787, gatewayPort: 8788, localExecution: false });
      expect(env).toMatchObject({
        HOST: '127.0.0.1',
        PORT: '8788',
        PUBLIC_GATEWAY_URL: 'http://localhost:8788',
        ALLOWED_BOOK_ORIGINS: 'http://localhost:8787',
        ALLOWED_REPOS: 'owner/book',
        ENABLE_LOCAL_PREVIEW: 'false',
      });
      expect(env.SESSION_SECRET?.length).toBeGreaterThanOrEqual(32);
      expect(env).not.toHaveProperty('STATIC_DIR');
      expect(env).not.toHaveProperty('COOKIE_SECURE');
      expect(env).not.toHaveProperty('TAHRIR_GITHUB_TOKEN');
    } finally {
      if (previousToken === undefined) delete process.env.TAHRIR_GITHUB_TOKEN;
      else process.env.TAHRIR_GITHUB_TOKEN = previousToken;
      if (previousStatic === undefined) delete process.env.STATIC_DIR;
      else process.env.STATIC_DIR = previousStatic;
      if (previousSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = previousSecret;
    }
  });

  it('serves only regular non-hidden files inside the static root without following symlinks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-static-handler-'));
    const outside = mkdtempSync(join(tmpdir(), 'tahrir-static-outside-'));
    try {
      mkdirSync(join(root, 'review'), { recursive: true });
      writeFileSync(join(root, 'index.html'), '<h1>Home</h1>');
      writeFileSync(join(root, 'review', 'manifest.json'), '{}');
      writeFileSync(join(root, '.env'), 'SECRET=1');
      writeFileSync(join(outside, 'secret.txt'), 'outside');
      symlinkSync(join(outside, 'secret.txt'), join(root, 'link.txt'));
      const handler = createBookRequestHandler(root);
      expect((await handler(new Request('http://localhost/index.html'))).status).toBe(200);
      const manifest = await handler(new Request('http://localhost/review/manifest.json'));
      expect(manifest.status).toBe(200);
      expect(manifest.headers.get('cache-control')).toBe('no-cache');
      expect((await handler(new Request('http://localhost/.env'))).status).toBe(404);
      expect((await handler(new Request('http://localhost/link.txt'))).status).toBe(404);
      expect((await handler(new Request('http://localhost/%2e%2e/secret.txt'))).status).toBe(404);
      expect((await handler(new Request('http://localhost/index.html', { method: 'POST' }))).status).toBe(405);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('injects/overrides the standalone browser config without local dependencies', () => {
    const config = buildLocalLoaderConfig({
      repo: 'owner/book',
      title: 'Review: Test',
    });
    expect(config).toMatchObject({
      manifestUrl: '/review/manifest.json',
      gatewayUrl: '/',
      previewEndpoint: '/api/preview',
    });
    expect(config).not.toHaveProperty('executeCodePreviews');
    expect(config).not.toHaveProperty('previewProvider');
    const plain = injectReviewLoader('<html><body><h1>Book</h1></body></html>', config);
    expect(plain).toContain('window.TahrirReviewConfig = {');
    expect(plain).toContain('<script src="/review/tahrir-review.js"></script>');
    expect(plain.indexOf('TahrirReviewConfig')).toBeLessThan(plain.indexOf('tahrir-review.js'));

    const existing = injectReviewLoader(
      '<html><body><script>window.TahrirReviewConfig = {}</script><script src="review/tahrir-review.js"></script></body></html>',
      config,
    );
    expect(existing.match(/tahrir-review\.js/g)).toHaveLength(1);
    expect(existing.lastIndexOf('window.TahrirReviewConfig', existing.indexOf('tahrir-review.js'))).toBeGreaterThan(0);
  });

  it('strips untrusted scripts and injects only nonce-tagged loader scripts for local review', () => {
    const config = buildLocalLoaderConfig({ repo: 'owner/book', gatewayUrl: 'http://localhost:8788' });
    const html = prepareLocalBookHtml(
      '<html><head><script>alert(1)</script><meta http-equiv="refresh" content="0;url=https://evil.example"></head><body><h1>Book</h1><script src="https://evil.example/x.js"></script><script src="/review/tahrir-review.js"></script></body></html>',
      config,
      'abc123',
    );
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('evil.example');
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html).toContain('<script nonce="abc123">window.TahrirReviewConfig');
    expect(html).toContain('<script src="/review/tahrir-review.js" nonce="abc123"></script>');
  });

  it('passes auth environment to the gateway only with explicit localAuth', () => {
    const previous = process.env.TAHRIR_GITHUB_TOKEN;
    process.env.TAHRIR_GITHUB_TOKEN = 'gho_local_test';
    try {
      const without = previewServerEnv({ repo: 'owner/book', port: 8787, gatewayPort: 8788, localExecution: false, localAuth: false });
      expect(without.TAHRIR_GITHUB_TOKEN).toBeUndefined();
      const withAuth = previewServerEnv({ repo: 'owner/book', port: 8787, gatewayPort: 8788, localExecution: false, localAuth: true });
      expect(withAuth.TAHRIR_GITHUB_TOKEN).toBe('gho_local_test');
    } finally {
      if (previous === undefined) delete process.env.TAHRIR_GITHUB_TOKEN;
      else process.env.TAHRIR_GITHUB_TOKEN = previous;
    }
  });

  it('adds the supplied CSP header to local book responses', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-static-csp-'));
    try {
      writeFileSync(join(root, 'index.html'), '<h1>Home</h1>');
      const handler = createBookRequestHandler(root, { csp: "default-src 'none'; script-src 'nonce-abc'" });
      const res = await handler(new Request('http://localhost/index.html'));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; script-src 'nonce-abc'");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
