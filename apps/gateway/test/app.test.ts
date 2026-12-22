import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadConfig, type GatewayConfig } from '../src/config';
import { sealJson, openJson } from '../src/crypto';

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

interface MockOptions {
  login?: string;
  push?: boolean;
  forkFlow?: boolean;
  forkDenied?: boolean;
  forkSyncConflict?: boolean;
  pullContent?: Record<string, string>;
  branchContent?: Record<string, string>;
  rateLimit?: number;
  unsafeUrls?: boolean;
  missingHeadRepo?: boolean;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function makeGitHubMock(options: MockOptions = {}) {
  const login = options.login ?? 'alice';
  const push = options.push ?? true;
  const forkFlow = options.forkFlow ?? false;
  const calls: RecordedCall[] = [];
  let forkReady = !forkFlow;

  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const rawHeaders = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === 'string' && rawHeaders['Content-Type'] === 'application/json' ? JSON.parse(init.body) : undefined;
    calls.push({ url: url.toString(), method, body, headers: rawHeaders });

    if (url.hostname === 'github.com' && decodeURIComponent(url.pathname) === '/login/oauth/access_token') {
      return json({ access_token: `gho_${login}`, scope: 'read:user,public_repo', token_type: 'bearer' });
    }
    if (url.hostname === 'api.github.com' && decodeURIComponent(url.pathname) === '/user') {
      return json({ login, id: login === 'alice' ? 1 : 2, name: login === 'alice' ? 'Alice' : 'Bob' });
    }
    if (decodeURIComponent(url.pathname) === '/repos/alice/book') {
      return json({ name: 'book', full_name: 'alice/book', default_branch: 'main', permissions: { push: forkFlow ? false : push } });
    }
    if (decodeURIComponent(url.pathname) === `/repos/${login}/book` && method === 'GET') {
      if (!forkReady) return json({ message: 'Not Found' }, 404);
      return json({
        name: 'book',
        full_name: options.unsafeUrls ? '../evil' : `${login}/book`,
        html_url: options.unsafeUrls ? 'javascript:alert(1)' : `https://github.com/${login}/book`,
        default_branch: 'main',
        fork: true,
        permissions: { push: true },
      });
    }
    if (decodeURIComponent(url.pathname) === '/repos/alice/book/forks' && method === 'POST') {
      if (options.forkDenied) return json({ message: 'Resource not accessible by personal access token' }, 403);
      forkReady = true;
      return json(
        {
          name: 'book',
          full_name: options.unsafeUrls ? '../evil' : `${login}/book`,
          html_url: options.unsafeUrls ? 'https://evil.example/book' : `https://github.com/${login}/book`,
        },
        202,
      );
    }
    const targetOwner = forkFlow ? login : 'alice';

    if (method === 'POST' && decodeURIComponent(url.pathname) === `/repos/${targetOwner}/book/merge-upstream`) {
      if (options.forkSyncConflict) return json({ message: 'merge conflict' }, 409);
      return json({ message: 'Successfully fetched and fast-forwarded from upstream', merge_type: 'fast-forward', base_branch: 'main' });
    }
    if (method === 'GET' && decodeURIComponent(url.pathname) === `/repos/${targetOwner}/book/git/ref/heads/review/${login}/thread/1`) {
      if (calls.some((call) => call.method === 'POST' && call.url.endsWith('/git/refs'))) {
        return json({ ref: `refs/heads/review/${login}/thread/1`, object: { sha: 'base-sha' } });
      }
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'GET' && decodeURIComponent(url.pathname) === `/repos/${targetOwner}/book/git/ref/heads/main`) {
      return json({ ref: 'refs/heads/main', object: { sha: 'base-sha' } });
    }
    if (method === 'GET' && decodeURIComponent(url.pathname) === `/repos/${targetOwner}/book/git/ref/heads/previous-layer`) {
      return json({ ref: 'refs/heads/previous-layer', object: { sha: 'layer-sha' } });
    }
    if (method === 'POST' && decodeURIComponent(url.pathname) === `/repos/${targetOwner}/book/git/refs`) {
      return json({ ref: body.ref, object: { sha: body.sha } }, 201);
    }
    if (method === 'GET' && decodeURIComponent(url.pathname).startsWith(`/repos/${targetOwner}/book/contents/`)) {
      const path = decodeURIComponent(url.pathname).split('/contents/')[1] ?? '';
      const ref = url.searchParams.get('ref') ?? '';
      const content = options.pullContent?.[path] ?? (ref.startsWith('review/') ? undefined : options.branchContent?.[path]);
      if (content !== undefined) {
        return json({ sha: 'blob-pr', content: Buffer.from(content, 'utf8').toString('base64') });
      }
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'PUT' && decodeURIComponent(url.pathname).startsWith(`/repos/${targetOwner}/book/contents/`)) {
      return json({ content: { sha: 'blob-new' }, commit: { sha: `commit-${calls.length}` } });
    }
    if (method === 'POST' && decodeURIComponent(url.pathname) === '/repos/alice/book/pulls') {
      const isFork = String(body.head).includes(':');
      const prNumber = isFork ? 8 : 7;
      return json(
        {
          number: prNumber,
          html_url: options.unsafeUrls ? 'https://evil.example/pull' : `https://github.com/alice/book/pull/${prNumber}`,
          state: 'open',
          head: {
            ref: body.head.includes(':') ? body.head.split(':')[1] : body.head,
            repo: { name: 'book', owner: { login: isFork ? login : 'alice' } },
          },
          base: { ref: body.base, repo: { name: 'book', owner: { login: 'alice' } } },
        },
        201,
      );
    }
    if (method === 'GET' && decodeURIComponent(url.pathname) === '/repos/alice/book/pulls/7') {
      return json({
        number: 7,
        html_url: options.unsafeUrls ? 'javascript:alert(1)' : 'https://github.com/alice/book/pull/7',
        state: 'open',
        head: {
          ref: `review/${login}/thread/1`,
          sha: 'pr-head-sha',
          repo: options.missingHeadRepo ? undefined : { name: 'book', owner: { login: 'alice' } },
        },
        base: { ref: 'main', repo: { name: 'book', owner: { login: 'alice' } } },
      });
    }
    if (method === 'POST' && decodeURIComponent(url.pathname) === '/repos/alice/book/issues') {
      return json(
        { number: 42, html_url: options.unsafeUrls ? 'https://evil.example/issues/42' : 'https://github.com/alice/book/issues/42' },
        201,
      );
    }
    return json({ message: `Unhandled mock route ${method} ${decodeURIComponent(url.pathname)}` }, 500);
  }) as typeof fetch;

  return { fetchImpl, calls };
}

function makeConfig(fetchImpl: typeof fetch, overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    publicUrl: 'http://localhost:8787',
    githubClientId: 'client-id',
    githubClientSecret: 'client-secret',
    oauthScope: 'read:user public_repo',
    sessionSecret: 'test-session-secret-at-least-32-characters-long',
    allowedOrigins: ['http://localhost:8000'],
    allowedRepos: ['alice/book'],
    cookieSecure: false,
    sessionTtlSeconds: 3600,
    fetchImpl,
    sleep: async () => {},
    forkPollAttempts: 2,
    rateLimitPerMinute: 20,
    ...overrides,
  };
}

function cookieValue(setCookies: string[], name: string): string | null {
  const line = setCookies.find((cookie) => cookie.startsWith(`${name}=`));
  if (!line) return null;
  return line.slice(name.length + 1).split(';')[0];
}

async function login(app: ReturnType<typeof createApp>) {
  const loginRes = await app.request('http://localhost:8787/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html');
  const stateCookie = cookieValue(loginRes.headers.getSetCookie(), 'tahrir_oauth_state');
  const location = new URL(loginRes.headers.get('location') ?? '');
  const state = location.searchParams.get('state') ?? '';
  const callbackRes = await app.request(`http://localhost:8787/auth/callback?code=good-code&state=${encodeURIComponent(state)}`, {
    headers: { Cookie: `tahrir_oauth_state=${stateCookie}` },
  });
  const sessionCookie = cookieValue(callbackRes.headers.getSetCookie(), 'tahrir_session');
  if (!sessionCookie) throw new Error('Login helper did not receive a session cookie');
  const sessionRes = await app.request('http://localhost:8787/auth/session', { headers: { Cookie: `tahrir_session=${sessionCookie}` } });
  const session = (await sessionRes.json()) as { csrfToken: string; login: string };
  return { sessionCookie, csrf: session.csrfToken };
}

describe('stateless gateway', () => {
  it('reports health and OAuth configuration', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const res = await app.request('http://localhost:8787/healthz');
    expect(res.status).toBe(200);
    const health = (await res.json()) as Record<string, unknown>;
    expect(health).toMatchObject({ ok: true, oauthConfigured: true });
    expect(health).not.toHaveProperty('allowedRepos');
    expect(health).not.toHaveProperty('allowedOrigins');
  });

  it('forbids framing of gateway responses (clickjacking defense)', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const res = await app.request('http://localhost:8787/healthz');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  });

  it('runs OAuth login, callback, session and logout with CSRF enforcement', async () => {
    const { fetchImpl, calls } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const loginRes = await app.request('http://localhost:8787/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html');
    expect(loginRes.status).toBe(302);
    const location = new URL(loginRes.headers.get('location') ?? '');
    expect(location.origin).toBe('https://github.com');
    expect(location.searchParams.get('client_id')).toBe('client-id');
    expect(location.searchParams.get('redirect_uri')).toBe('http://localhost:8787/auth/callback');
    expect(location.searchParams.get('scope')).toBe('read:user public_repo');
    const state = location.searchParams.get('state') ?? '';
    const stateCookie = cookieValue(loginRes.headers.getSetCookie(), 'tahrir_oauth_state');
    expect(stateCookie).toBeTruthy();

    const callbackRes = await app.request(`http://localhost:8787/auth/callback?code=good-code&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: `tahrir_oauth_state=${stateCookie}` },
    });
    expect(callbackRes.status).toBe(200);
    const html = await callbackRes.text();
    expect(html).toContain('tahrir:oauth-complete');
    expect(html).toContain('"ok":true');
    expect(html).toContain('http://localhost:8000');
    const sessionCookie = cookieValue(callbackRes.headers.getSetCookie(), 'tahrir_session');
    expect(sessionCookie).toBeTruthy();
    expect(callbackRes.headers.getSetCookie().some((cookie) => cookie.startsWith('tahrir_oauth_state=;'))).toBe(true);
    const tokenExchange = calls.find((call) => call.url.endsWith('/login/oauth/access_token'));
    expect(tokenExchange?.body).toMatchObject({ client_id: 'client-id', client_secret: 'client-secret', code: 'good-code' });

    const sessionRes = await app.request('http://localhost:8787/auth/session', { headers: { Cookie: `tahrir_session=${sessionCookie}` } });
    const session = (await sessionRes.json()) as Record<string, unknown>;
    expect(session).toMatchObject({ authenticated: true, login: 'alice', scopes: 'read:user,public_repo' });
    expect(typeof session.csrfToken).toBe('string');
    expect(session).not.toHaveProperty('token');

    const noCsrf = await app.request('http://localhost:8787/auth/logout', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, Origin: 'http://localhost:8000' },
    });
    const missingOrigin = await app.request('http://localhost:8787/auth/logout', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': String(session.csrfToken) },
    });
    expect(missingOrigin.status).toBe(403);
    expect(noCsrf.status).toBe(403);
    const badOrigin = await app.request('http://localhost:8787/auth/logout', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': String(session.csrfToken), Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);
    const logout = await app.request('http://localhost:8787/auth/logout', {
      method: 'POST',
      headers: {
        Cookie: `tahrir_session=${sessionCookie}`,
        'X-Tahrir-CSRF': String(session.csrfToken),
        Origin: 'http://localhost:8000',
      },
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.getSetCookie().some((cookie) => cookie.startsWith('tahrir_session=;'))).toBe(true);
  });

  it('supports trusted server-side token sign-in when no OAuth App is configured', async () => {
    const { fetchImpl, calls } = makeGitHubMock();
    const app = createApp(
      makeConfig(fetchImpl, {
        githubClientId: '',
        githubClientSecret: '',
        githubToken: 'gho_local_token',
      }),
    );
    const health = await app.request('http://localhost:8787/healthz');
    expect(await health.json()).toMatchObject({ ok: true, oauthConfigured: true, authMode: 'token' });

    const loginRes = await app.request(
      'http://localhost:8787/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html',
      { headers: { 'Sec-Fetch-Site': 'same-site' } },
      { remoteAddress: '127.0.0.1' },
    );
    expect(loginRes.status).toBe(200);
    const html = await loginRes.text();
    expect(html).toContain('"ok":true');
    expect(html).not.toContain('gho_local_token');
    const sessionCookie = cookieValue(loginRes.headers.getSetCookie(), 'tahrir_session');
    expect(sessionCookie).toBeTruthy();
    expect(loginRes.headers.getSetCookie().some((cookie) => cookie.startsWith('tahrir_session=;'))).toBe(false);

    const sessionRes = await app.request('http://localhost:8787/auth/session', {
      headers: { Cookie: `tahrir_session=${sessionCookie}` },
    });
    const session = (await sessionRes.json()) as Record<string, unknown>;
    expect(session).toMatchObject({ authenticated: true, login: 'alice', scopes: 'token' });
    expect(session).not.toHaveProperty('token');
    expect(calls.some((call) => call.url.endsWith('/login/oauth/access_token'))).toBe(false);
    const userCall = calls.find((call) => call.url.endsWith('/api.github.com/user') || call.url === 'https://api.github.com/user');
    expect(userCall?.headers.Authorization).toBe('Bearer gho_local_token');
  });

  it('rejects invalid OAuth state and disallowed return_to origins', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const badReturn = await app.request('http://localhost:8787/auth/login?return_to=https%3A%2F%2Fevil.example%2F');
    expect(badReturn.status).toBe(400);
    const callback = await app.request('http://localhost:8787/auth/callback?code=c&state=wrong', {
      headers: { Cookie: 'tahrir_oauth_state=not-a-valid-token' },
    });
    expect(callback.status).toBe(400);
  });

  it('creates a PR for a reviewer with upstream write access through the allowlisted gateway', async () => {
    const { fetchImpl, calls } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'create_pr',
        title: 'Review suggestion: Chapter One',
        body: 'Body',
        branch: 'review/alice/thread/1',
        files: [{ path: 'chapter.qmd', content: '# Changed\n', message: 'Review update' }],
      }),
    });
    expect(res.status).toBe(200);
    const result = (await res.json()) as Record<string, unknown>;
    expect(result).toMatchObject({
      mode: 'create_pr',
      placement: 'upstream',
      owner: 'alice',
      repo: 'book',
      branch: 'review/alice/thread/1',
      baseBranch: 'main',
      prNumber: 7,
      prUrl: 'https://github.com/alice/book/pull/7',
    });
    const pullCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/pulls'));
    expect(pullCall?.body).toMatchObject({ head: 'review/alice/thread/1', base: 'main', draft: true });
    const refCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/git/refs'));
    expect(refCall?.body).toMatchObject({ ref: 'refs/heads/review/alice/thread/1', sha: 'base-sha' });
    const putCall = calls.find((call) => call.method === 'PUT' && call.url.includes('/contents/chapter.qmd'));
    expect(Buffer.from((putCall?.body as { content: string }).content, 'base64').toString('utf8')).toBe('# Changed\n');
  });

  it('merges reviewer edits onto the latest base branch content before creating a PR', async () => {
    const base = '# Chapter\n\nBase.\n';
    const latest = '# Chapter\n\nBase.\n\nUpstream addition.\n';
    const submitted = 'Local addition.\n\n# Chapter\n\nBase.\n';
    const { fetchImpl, calls } = makeGitHubMock({ branchContent: { 'chapter.qmd': latest } });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'create_pr',
        title: 'Merged PR',
        body: 'Body',
        branch: 'review/alice/thread/1',
        files: [{ path: 'chapter.qmd', content: submitted, baseContent: base }],
      }),
    });
    expect(res.status).toBe(200);
    const putCall = calls.find((call) => call.method === 'PUT' && call.url.includes('/contents/chapter.qmd'));
    const content = Buffer.from((putCall?.body as { content: string }).content, 'base64').toString('utf8');
    expect(content).toContain('Local addition.');
    expect(content).toContain('Upstream addition.');
    const readIndex = calls.findIndex(
      (call) => call.method === 'GET' && decodeURIComponent(call.url).includes('/contents/chapter.qmd?ref=main'),
    );
    const refIndex = calls.findIndex((call) => call.method === 'POST' && call.url.endsWith('/git/refs'));
    expect(readIndex).toBeGreaterThanOrEqual(0);
    expect(readIndex).toBeLessThan(refIndex);
  });

  it('fails conflicts with the latest base branch instead of overwriting it', async () => {
    const base = '# Chapter\n\nBase line.\n';
    const latest = '# Chapter\n\nUpstream edit.\n';
    const submitted = '# Chapter\n\nReviewer edit.\n';
    const { fetchImpl, calls } = makeGitHubMock({ branchContent: { 'chapter.qmd': latest } });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'create_pr',
        title: 'Conflicting PR',
        body: 'Body',
        branch: 'review/alice/thread/1',
        files: [{ path: 'chapter.qmd', content: submitted, baseContent: base }],
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('conflicts with your edits');
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/git/refs'))).toBe(false);
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/pulls'))).toBe(false);
  });

  it('creates a stacked PR base on a previous layer when using a same-repo branch', async () => {
    const { fetchImpl, calls } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'create_pr',
        title: 'Stack layer 2',
        body: 'Body',
        branch: 'review/alice/thread/1',
        baseBranch: 'previous-layer',
        files: [{ path: 'chapter.qmd', content: '# Layer two\n' }],
      }),
    });
    expect(res.status).toBe(200);
    const pullCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/pulls'));
    expect(pullCall?.body).toMatchObject({ base: 'previous-layer', head: 'review/alice/thread/1' });
    const refCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/git/refs'));
    expect(refCall?.body).toMatchObject({ sha: 'layer-sha' });
  });

  it('reports repository access and creates a fork through the dedicated endpoint', async () => {
    const { fetchImpl, calls } = makeGitHubMock({ login: 'bob', forkFlow: true });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const accessBefore = await app.request('http://localhost:8787/api/github/repository?repo=alice/book', {
      headers: { Cookie: `tahrir_session=${sessionCookie}` },
    });
    expect(accessBefore.status).toBe(200);
    expect(await accessBefore.json()).toMatchObject({ repo: 'alice/book', canPush: false, fork: null });

    const noCsrf = await app.request('http://localhost:8787/api/github/fork', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book' }),
    });
    expect(noCsrf.status).toBe(403);
    const forkRes = await app.request('http://localhost:8787/api/github/fork', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book' }),
    });
    expect(forkRes.status).toBe(200);
    expect(await forkRes.json()).toMatchObject({
      owner: 'bob',
      repo: 'book',
      fullName: 'bob/book',
      htmlUrl: 'https://github.com/bob/book',
      created: true,
    });
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/repos/alice/book/forks'))).toBe(true);

    const accessAfter = await app.request('http://localhost:8787/api/github/repository?repo=alice/book', {
      headers: { Cookie: `tahrir_session=${sessionCookie}` },
    });
    expect(await accessAfter.json()).toMatchObject({
      canPush: false,
      fork: { owner: 'bob', repo: 'book', fullName: 'bob/book', htmlUrl: 'https://github.com/bob/book' },
    });
  });

  it('explains OAuth scope requirements when fork creation is rejected by GitHub', async () => {
    const { fetchImpl } = makeGitHubMock({ login: 'bob', forkFlow: true, forkDenied: true });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/fork', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book' }),
    });
    expect(res.status).not.toBe(200);
    const payload = (await res.json()) as { error?: string };
    expect(payload.error).toContain('could not create a fork');
    expect(payload.error).toContain('public_repo');
    expect(payload.error).toContain('"repo"');
  });

  it('creates or reuses a fork and opens a fork-based PR for a reviewer without write access', async () => {
    const { fetchImpl, calls } = makeGitHubMock({ login: 'bob', forkFlow: true });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'create_pr',
        title: 'Fork review',
        body: 'Body',
        branch: 'review/bob/thread/1',
        files: [{ path: 'chapter.qmd', content: '# Forked\n' }],
      }),
    });
    expect(res.status).toBe(200);
    const result = (await res.json()) as Record<string, unknown>;
    expect(result).toMatchObject({ mode: 'create_pr', placement: 'fork', branch: 'review/bob/thread/1', prNumber: 8 });
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/forks'))).toBe(true);
    const pullCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/pulls'));
    expect(pullCall?.body).toMatchObject({ head: 'bob:review/bob/thread/1', base: 'main' });
    const putCall = calls.find((call) => call.method === 'PUT' && call.url.includes('/contents/chapter.qmd'));
    expect(putCall?.url).toContain('/repos/bob/book/contents/chapter.qmd');
    const syncIndex = calls.findIndex(
      (call) => call.method === 'POST' && decodeURIComponent(call.url).endsWith('/repos/bob/book/merge-upstream'),
    );
    const refIndex = calls.findIndex((call) => call.method === 'POST' && call.url.endsWith('/git/refs'));
    expect(syncIndex).toBeGreaterThanOrEqual(0);
    expect(refIndex).toBeGreaterThan(syncIndex);

    const stackRes = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'create_pr',
        title: 'Fork stack attempt',
        body: 'Body',
        branch: 'review/bob/thread/1',
        baseBranch: 'main',
        files: [{ path: 'chapter.qmd', content: '# Forked\n' }],
      }),
    });
    expect(stackRes.status).toBe(400);
    expect(await stackRes.text()).toContain('Stacked PRs are not available for fork-based reviewers');
  });

  it('pulls the latest qmd content from a PR branch', async () => {
    const { fetchImpl, calls } = makeGitHubMock({ pullContent: { 'chapter.qmd': '# Pulled from PR\n' } });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const noCsrf = await app.request('http://localhost:8787/api/github/pull', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book', prNumber: 7, paths: ['chapter.qmd'] }),
    });
    expect(noCsrf.status).toBe(403);

    const badPath = await app.request('http://localhost:8787/api/github/pull', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book', prNumber: 7, paths: ['../secret.qmd'] }),
    });
    expect(badPath.status).toBe(400);

    const res = await app.request('http://localhost:8787/api/github/pull', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book', prNumber: 7, paths: ['chapter.qmd'] }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      prNumber: 7,
      branch: 'review/alice/thread/1',
      baseBranch: 'main',
      headOwner: 'alice',
      headRepo: 'book',
      commitSha: 'pr-head-sha',
      files: [{ path: 'chapter.qmd', content: '# Pulled from PR\n' }],
    });
    expect(
      calls.some(
        (call) =>
          call.method === 'GET' &&
          decodeURIComponent(call.url).includes('/repos/alice/book/contents/chapter.qmd?ref=review/alice/thread/1'),
      ),
    ).toBe(true);
  });

  it('updates an existing PR by pushing another commit to its branch', async () => {
    const { fetchImpl, calls } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'update_pr',
        title: 'Update PR',
        body: 'Body',
        placement: 'upstream',
        branch: 'review/alice/thread/1',
        prNumber: 7,
        files: [{ path: 'chapter.qmd', content: '# Updated\n' }],
      }),
    });
    expect(res.status).toBe(200);
    const result = (await res.json()) as Record<string, unknown>;
    expect(result).toMatchObject({ mode: 'update_pr', placement: 'upstream', prNumber: 7, branch: 'review/alice/thread/1' });
    expect(calls.some((call) => call.method === 'GET' && call.url.endsWith('/pulls/7'))).toBe(true);
    expect(calls.some((call) => call.method === 'PUT' && call.url.includes('/contents/chapter.qmd'))).toBe(true);
  });

  it('creates issue-only submissions only for allowed repos and with valid payloads', async () => {
    const { fetchImpl, calls } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book', mode: 'issue', title: 'Issue title', body: 'Issue body', files: [] }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: 'issue', issueNumber: 42, issueUrl: 'https://github.com/alice/book/issues/42' });
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/issues'))).toBe(true);
  });

  it('rejects disallowed repos, paths, branch prefixes, CSRF and origins', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const baseHeaders = { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' };
    const post = (body: unknown, headers: Record<string, string> = baseHeaders) =>
      app.request('http://localhost:8787/api/github/submissions', { method: 'POST', headers, body: JSON.stringify(body) });
    const valid = {
      repo: 'alice/book',
      mode: 'create_pr',
      title: 'T',
      body: 'B',
      branch: 'review/alice/thread/1',
      files: [{ path: 'chapter.qmd', content: 'x' }],
    };

    expect((await post({ ...valid, repo: 'other/book' })).status).toBe(403);
    expect((await post({ ...valid, files: [{ path: '.github/workflows/pwn.qmd', content: 'x' }] })).status).toBe(400);
    expect((await post({ ...valid, files: [{ path: '../escape.qmd', content: 'x' }] })).status).toBe(400);
    expect((await post({ ...valid, files: [{ path: 'notes.txt', content: 'x' }] })).status).toBe(400);
    expect((await post({ ...valid, branch: 'review/bob/thread/1' })).status).toBe(403);
    expect((await post(valid, { ...baseHeaders, 'X-Tahrir-CSRF': 'wrong' })).status).toBe(403);
    expect((await post(valid, { ...baseHeaders, Origin: 'https://evil.example' })).status).toBe(403);
    const unauth = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid),
    });
    expect(unauth.status).toBe(401);
  });

  it('serves local preview rendering only when explicitly enabled and requires session, CSRF, Origin and loopback', async () => {
    const { fetchImpl } = makeGitHubMock();
    const disabled = createApp(makeConfig(fetchImpl));
    const disabledRes = await disabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ qmd: '# Edited' }),
    });
    expect(disabledRes.status).toBe(404);

    let rendered = '';
    const enabled = createApp(
      makeConfig(fetchImpl, {
        enableLocalPreview: true,
        previewRenderer: async (qmd: string) => {
          rendered = qmd;
          return { cells: [{ cell_type: 'markdown', source: qmd }], nbformat: 4, nbformat_minor: 5 };
        },
      }),
    );
    const loopback = { remoteAddress: '127.0.0.1' };
    const unauthenticated = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8000' },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(unauthenticated.status).toBe(401);

    const { sessionCookie, csrf } = await login(enabled);
    const okRes = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:8000',
        Cookie: `tahrir_session=${sessionCookie}`,
        'X-Tahrir-CSRF': csrf,
      },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(okRes.status).toBe(200);
    expect(rendered).toBe('# Edited locally');
    expect(await okRes.json()).toMatchObject({ cells: [{ cell_type: 'markdown', source: '# Edited locally' }] });

    const authHeaders = {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:8000',
      Cookie: `tahrir_session=${sessionCookie}`,
      'X-Tahrir-CSRF': csrf,
    };
    const missingQmd = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    }, loopback);
    expect(missingQmd.status).toBe(400);
    const badOrigin = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { ...authHeaders, Origin: 'https://evil.example' },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(badOrigin.status).toBe(403);
    const missingOrigin = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(missingOrigin.status).toBe(403);
    const missingCsrf = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8000', Cookie: `tahrir_session=${sessionCookie}` },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(missingCsrf.status).toBe(403);
    const forwarded = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { ...authHeaders, 'X-Forwarded-For': '203.0.113.5' },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(forwarded.status).toBe(403);
    const proxiedHost = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: { ...authHeaders, Host: 'book.example.com' },
      body: JSON.stringify({ qmd: '# Edited locally' }),
    }, loopback);
    expect(proxiedHost.status).toBe(403);
    const oversize = await enabled.request('http://localhost:8787/api/preview', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ qmd: 'x'.repeat(700_000) }),
    }, loopback);
    expect(oversize.status).toBe(413);
  });

  it('rejects token sign-in from non-loopback requests', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(
      makeConfig(fetchImpl, { githubClientId: '', githubClientSecret: '', githubToken: 'gho_local_token' }),
    );
    const res = await app.request(
      'http://evil.example/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html',
    );
    expect(res.status).toBe(403);
  });

  it('rejects replayed OAuth callback states and cross-site token login', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl));
    const loginRes = await app.request('http://localhost:8787/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html');
    const stateCookie = cookieValue(loginRes.headers.getSetCookie(), 'tahrir_oauth_state');
    const location = new URL(loginRes.headers.get('location') ?? '');
    const state = location.searchParams.get('state') ?? '';
    const callbackUrl = `http://localhost:8787/auth/callback?code=good-code&state=${encodeURIComponent(state)}`;
    const first = await app.request(callbackUrl, { headers: { Cookie: `tahrir_oauth_state=${stateCookie}` } });
    expect(first.status).toBe(200);
    const replay = await app.request(callbackUrl, { headers: { Cookie: `tahrir_oauth_state=${stateCookie}` } });
    expect(replay.status).toBe(400);
    expect(await replay.text()).toContain('already used');

    const tokenApp = createApp(
      makeConfig(fetchImpl, { githubClientId: '', githubClientSecret: '', githubToken: 'gho_local_token' }),
    );
    const crossSite = await tokenApp.request(
      'http://localhost:8787/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html',
      { headers: { 'Sec-Fetch-Site': 'cross-site' } },
      { remoteAddress: '127.0.0.1' },
    );
    expect(crossSite.status).toBe(403);
    const missingSocket = await tokenApp.request(
      'http://localhost:8787/auth/login?mode=popup&return_to=http%3A%2F%2Flocalhost%3A8000%2Fchapter.html',
      { headers: { 'Sec-Fetch-Site': 'same-site' } },
    );
    expect(missingSocket.status).toBe(403);
  });

  it('requires socket loopback metadata for preview and rejects ambiguous Host headers', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl, { enableLocalPreview: true, previewRenderer: async () => ({ cells: [] }) }));
    const { sessionCookie, csrf } = await login(app);
    const headers = {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:8000',
      Cookie: `tahrir_session=${sessionCookie}`,
      'X-Tahrir-CSRF': csrf,
    };
    const body = JSON.stringify({ qmd: '# Test' });
    const noSocket = await app.request('http://localhost:8787/api/preview', { method: 'POST', headers, body });
    expect(noSocket.status).toBe(403);
    const badHost = await app.request(
      'http://localhost:8787/api/preview',
      { method: 'POST', headers: { ...headers, Host: 'evil@localhost:8787' }, body },
      { remoteAddress: '127.0.0.1' },
    );
    expect(badHost.status).toBe(403);
    const badForwarded = await app.request(
      'http://localhost:8787/api/preview',
      { method: 'POST', headers: { ...headers, 'X-Real-IP': '203.0.113.1' }, body },
      { remoteAddress: '127.0.0.1' },
    );
    expect(badForwarded.status).toBe(403);
  });

  it('rejects invalid production URLs, paths, booleans and insecure production cookies', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', PUBLIC_GATEWAY_URL: 'http://book.example.com', SESSION_SECRET: 'a'.repeat(40) }),
    ).toThrow(/https/);
    expect(() => loadConfig({ PUBLIC_GATEWAY_URL: 'https://book.example.com/subpath' })).toThrow(/PUBLIC_GATEWAY_URL/);
    expect(() => loadConfig({ PUBLIC_GATEWAY_URL: 'https://book.example.com/?x=1' })).toThrow(/PUBLIC_GATEWAY_URL/);
    expect(() => loadConfig({ ENABLE_LOCAL_PREVIEW: 'yes' })).toThrow(/ENABLE_LOCAL_PREVIEW/);
    expect(() => loadConfig({ COOKIE_SECURE: '1' })).toThrow(/COOKIE_SECURE/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        PUBLIC_GATEWAY_URL: 'https://book.example.com',
        SESSION_SECRET: 'a'.repeat(40),
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('rejects invalid numeric config, short session secrets and malformed origins/repos', () => {
    expect(() => loadConfig({ PORT: 'not-a-port' })).toThrow(/PORT/);
    expect(() => loadConfig({ PUBLIC_GATEWAY_URL: 'ftp://localhost:8787' })).toThrow(/PUBLIC_GATEWAY_URL/);
    expect(() => loadConfig({ ALLOWED_BOOK_ORIGINS: 'https://book.example.com/path' })).toThrow(/ALLOWED_BOOK_ORIGINS/);
    expect(() => loadConfig({ ALLOWED_REPOS: 'not-a-repo' })).toThrow(/ALLOWED_REPOS/);
    expect(() => loadConfig({ SESSION_SECRET: 'too-short' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', PUBLIC_GATEWAY_URL: 'https://book.example.com' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ PREVIEW_TIMEOUT_MS: '0' })).toThrow(/PREVIEW_TIMEOUT_MS/);
  });

  it('loads public non-localhost OAuth configuration without local-mode guards', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: '443',
      PUBLIC_GATEWAY_URL: 'https://book.example.com/',
      ALLOWED_BOOK_ORIGINS: 'https://book.example.com',
      ALLOWED_REPOS: 'owner/book',
      GITHUB_CLIENT_ID: 'client',
      GITHUB_CLIENT_SECRET: 'secret',
      SESSION_SECRET: 'a'.repeat(40),
    });
    expect(config.publicUrl).toBe('https://book.example.com');
    expect(config.allowedOrigins).toEqual(['https://book.example.com']);
    expect(config.cookieSecure).toBe(true);
    expect(config.githubToken).toBeUndefined();
    expect(config.enableLocalPreview).toBe(false);
  });

  it('defaults cookies to Secure for public HTTPS URLs and plain HTTP only on loopback', () => {
    const https = loadConfig({
      PUBLIC_GATEWAY_URL: 'https://book.example.com',
      ALLOWED_BOOK_ORIGINS: 'https://book.example.com',
      ALLOWED_REPOS: 'owner/book',
    });
    expect(https.cookieSecure).toBe(true);
    const local = loadConfig({ PUBLIC_GATEWAY_URL: 'http://localhost:8787' });
    expect(local.cookieSecure).toBe(false);
    const lan = loadConfig({ PUBLIC_GATEWAY_URL: 'http://book.example.com' });
    expect(lan.cookieSecure).toBe(true);
    const explicitFalse = loadConfig({ PUBLIC_GATEWAY_URL: 'https://book.example.com', COOKIE_SECURE: 'false' });
    expect(explicitFalse.cookieSecure).toBe(false);
  });

  it('normalizes GitHub response URLs and fork names to safe GitHub values', async () => {
    const { fetchImpl } = makeGitHubMock({ login: 'bob', forkFlow: true, unsafeUrls: true });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const forkRes = await app.request('http://localhost:8787/api/github/fork', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book' }),
    });
    expect(forkRes.status).toBe(200);
    expect(await forkRes.json()).toMatchObject({
      fullName: 'bob/book',
      htmlUrl: 'https://github.com/bob/book',
    });
    const issueRes = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'alice/book', mode: 'issue', title: 'Issue', body: 'Body', files: [] }),
    });
    expect(issueRes.status).toBe(200);
    expect(await issueRes.json()).toMatchObject({
      issueNumber: 42,
      issueUrl: 'https://github.com/alice/book/issues/42',
    });
  });

  it('fails closed when an update PR response omits head repository information', async () => {
    const { fetchImpl } = makeGitHubMock({ missingHeadRepo: true });
    const app = createApp(makeConfig(fetchImpl));
    const { sessionCookie, csrf } = await login(app);
    const res = await app.request('http://localhost:8787/api/github/submissions', {
      method: 'POST',
      headers: { Cookie: `tahrir_session=${sessionCookie}`, 'X-Tahrir-CSRF': csrf, Origin: 'http://localhost:8000', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repo: 'alice/book',
        mode: 'update_pr',
        title: 'Update PR',
        body: 'Body',
        placement: 'upstream',
        branch: 'review/alice/thread/1',
        prNumber: 7,
        files: [{ path: 'chapter.qmd', content: '# Updated\n' }],
      }),
    });
    expect(res.status).toBe(403);
    expect((await res.json()) as { error?: string }).toMatchObject({ error: expect.stringContaining('head repository') });
  });

  it('enforces per-login rate limits and body size limits', async () => {
    const { fetchImpl } = makeGitHubMock();
    const app = createApp(makeConfig(fetchImpl, { rateLimitPerMinute: 1 }));
    const { sessionCookie, csrf } = await login(app);
    const headers = { Cookie: `tahrir_session=${sessionCookie}`, Origin: 'http://localhost:8000' };
    const first = await app.request('http://localhost:8787/api/github/repository?repo=alice/book', { headers });
    expect(first.status).toBe(200);
    const second = await app.request('http://localhost:8787/api/github/repository?repo=alice/book', { headers });
    expect(second.status).toBe(429);

    const bodyApp = createApp(makeConfig(fetchImpl, { rateLimitPerMinute: 20 }));
    const bodyLogin = await login(bodyApp);
    const forkTooLarge = await bodyApp.request('http://localhost:8787/api/github/fork', {
      method: 'POST',
      headers: {
        Cookie: `tahrir_session=${bodyLogin.sessionCookie}`,
        'X-Tahrir-CSRF': bodyLogin.csrf,
        Origin: 'http://localhost:8000',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ repo: 'alice/book', padding: 'x'.repeat(70_000) }),
    });
    expect(forkTooLarge.status).toBe(413);
  });

  it('encrypts cookie payloads with authenticated encryption', () => {
    const secret = 'a'.repeat(40);
    const token = sealJson({ v: 1, login: 'alice' }, secret);
    expect(token).not.toContain('alice');
    expect(openJson(token, secret)).toEqual({ v: 1, login: 'alice' });
    expect(openJson(`${token.slice(0, -1)}x`, secret)).toBeNull();
    expect(openJson(token, 'b'.repeat(40))).toBeNull();
    const scoped = sealJson({ v: 1, login: 'alice' }, secret, 'session');
    expect(openJson(scoped, secret, 'session')).toEqual({ v: 1, login: 'alice' });
    expect(openJson(scoped, secret, 'oauth-state')).toBeNull();
    expect(openJson(scoped, secret)).toBeNull();
  });
});
