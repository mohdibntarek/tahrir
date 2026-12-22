import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { GatewayConfig } from './config';
import { openJson, randomToken, sealJson, timingSafeEqualString } from './crypto';
import { GitHubHttpError, GitHubSubmissionService, type SubmissionFileInput } from './github';
import { renderLocalPreview } from './preview';

const STATE_COOKIE = 'tahrir_oauth_state';
const SESSION_COOKIE = 'tahrir_session';

interface OAuthStatePayload {
  v: 1;
  state: string;
  returnTo: string;
  mode: 'popup' | 'redirect';
  exp: number;
}

interface SessionPayload {
  v: 1;
  token: string;
  login: string;
  id: number;
  name?: string;
  scopes: string;
  csrf: string;
  exp: number;
}

interface GitHubUser {
  login: string;
  id: number;
  name?: string | null;
}

interface GitHubTokenResponse {
  access_token?: string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

const branchPattern = /^review\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const baseBranchPattern = /^[A-Za-z0-9._/-]{1,200}$/;
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const SESSION_PURPOSE = 'session';
const OAUTH_STATE_PURPOSE = 'oauth-state';

function validGitRef(value: string): boolean {
  if (!value || value.length > 200) return false;
  if (
    value.startsWith('-') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.') ||
    value.includes('..') ||
    value.includes('//') ||
    value.includes('@{') ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(value)
  ) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..' && !segment.startsWith('.') && !segment.endsWith('.lock') && !segment.endsWith('.'));
}

interface RateBucket {
  windowStart: number;
  count: number;
}

function takeRateToken(map: Map<string, RateBucket>, key: string, limit: number, now = Date.now()): boolean {
  if (map.size > 2000) {
    for (const [bucketKey, bucket] of map) {
      if (now - bucket.windowStart > 60_000) map.delete(bucketKey);
    }
    while (map.size > 1000) {
      const first = map.keys().next();
      if (first.done) break;
      map.delete(first.value);
    }
  }
  const bucket = map.get(key);
  if (!bucket || now - bucket.windowStart > 60_000) {
    map.set(key, { windowStart: now, count: 1 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

function isLoopbackHostname(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function isLoopbackAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === '::ffff:127.0.0.1';
}

function isLoopbackRequest(c: Context): boolean {
  for (const header of [
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-port',
    'forwarded',
    'via',
    'x-real-ip',
    'x-client-ip',
    'x-original-host',
    'cf-connecting-ip',
    'true-client-ip',
  ]) {
    if (c.req.header(header)) return false;
  }
  const rawHost = c.req.header('host') || new URL(c.req.url).host;
  if (!rawHost || /[@/\\?#\s]/.test(rawHost)) return false;
  let parsedHost: URL;
  try {
    parsedHost = new URL(`http://${rawHost}`);
  } catch {
    return false;
  }
  if (parsedHost.username || parsedHost.password || parsedHost.search || parsedHost.hash) return false;
  if (parsedHost.pathname !== '/' || !isLoopbackHostname(parsedHost.hostname)) return false;
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } }; socket?: { remoteAddress?: string }; remoteAddress?: string } | undefined;
  const remoteAddress = env?.incoming?.socket?.remoteAddress ?? env?.socket?.remoteAddress ?? env?.remoteAddress;
  if (typeof remoteAddress !== 'string' || remoteAddress.length === 0) return false;
  return isLoopbackAddress(remoteAddress);
}

const fileSchema = z.object({
  path: z.string().min(1).max(500),
  content: z.string().max(1_000_000),
  baseContent: z.string().max(1_000_000).optional(),
  message: z.string().max(300).optional(),
});

const submissionSchema = z.object({
  repo: z.string().regex(repoPattern),
  mode: z.enum(['create_pr', 'update_pr', 'issue']),
  title: z.string().min(1).max(256),
  body: z.string().max(20_000),
  branch: z.string().max(220).optional(),
  baseBranch: z.string().max(200).optional(),
  placement: z.enum(['upstream', 'fork']).optional(),
  prNumber: z.number().int().positive().optional(),
  files: z.array(fileSchema).max(10).default([]),
});

const repositorySchema = z.object({
  repo: z.string().regex(repoPattern),
});

const pullSchema = z.object({
  repo: z.string().regex(repoPattern),
  prNumber: z.number().int().positive(),
  paths: z.array(z.string().min(1).max(500)).min(1).max(10),
});

type SubmissionInput = z.infer<typeof submissionSchema>;

function fail(c: Context, status: number, error: string) {
  c.header('Cache-Control', 'no-store');
  const clean = String(error).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 1000);
  return c.json({ error: clean || 'Request failed' }, status as 400);
}

type JsonReadResult = { value: unknown; error: null } | { value: null; error: Response };

async function readJsonLimited(c: Context, maxBytes: number): Promise<JsonReadResult> {
  const lengthHeader = c.req.header('content-length');
  if (lengthHeader !== undefined) {
    if (!/^\d+$/.test(lengthHeader)) return { value: null, error: fail(c, 400, 'Invalid Content-Length header') };
    if (Number(lengthHeader) > maxBytes) return { value: null, error: fail(c, 413, 'Request body is too large') };
  }
  const body = c.req.raw.body;
  if (!body) return { value: null, error: fail(c, 400, 'Request body must be JSON') };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancellation errors.
        }
        return { value: null, error: fail(c, 413, 'Request body is too large') };
      }
      chunks.push(value);
    }
  } catch {
    return { value: null, error: fail(c, 400, 'Unable to read request body') };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { value: JSON.parse(new TextDecoder().decode(merged)) as unknown, error: null };
  } catch {
    return { value: null, error: fail(c, 400, 'Request body must be JSON') };
  }
}

function clientKey(c: Context): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } }; socket?: { remoteAddress?: string }; remoteAddress?: string } | undefined;
  const address = env?.incoming?.socket?.remoteAddress ?? env?.socket?.remoteAddress ?? env?.remoteAddress;
  return typeof address === 'string' && address.length > 0 ? address : c.req.header('host') || 'unknown';
}

function isSameSiteRequest(c: Context, config: GatewayConfig): boolean {
  const site = c.req.header('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'same-site' || site === 'none';
  const origin = c.req.header('origin');
  if (origin && config.allowedOrigins.includes(origin)) return true;
  const referer = c.req.header('referer');
  if (referer) {
    try {
      return config.allowedOrigins.includes(new URL(referer).origin);
    } catch {
      return false;
    }
  }
  return false;
}

function upstreamInit(init: RequestInit = {}): RequestInit {
  return { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) };
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function isAllowedReturnTo(returnTo: string, allowedOrigins: string[]): boolean {
  try {
    const url = new URL(returnTo);
    return ['http:', 'https:'].includes(url.protocol) && allowedOrigins.includes(url.origin);
  } catch {
    return false;
  }
}

function defaultReturnTo(config: GatewayConfig): string {
  return `${config.allowedOrigins[0]}/`;
}

function oauthResultPage(returnTo: string, ok: boolean, message: string | undefined, nonce: string): string {
  const targetOrigin = new URL(returnTo).origin;
  const payload = safeJsonForScript({ type: 'tahrir:oauth-complete', ok, error: message });
  const fallback = safeJsonForScript(returnTo);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tahrir GitHub sign-in</title>
<style>body{font:15px system-ui,sans-serif;padding:32px;color:#14211c;background:#f6faf8}main{max-width:460px;margin:0 auto;background:#fff;border:1px solid #d9e2de;border-radius:12px;padding:22px}p{line-height:1.5}</style>
</head><body><main><h1>${ok ? 'Signed in' : 'Sign-in incomplete'}</h1>
<p>${ok ? 'You can return to the book. This window will close automatically.' : escapeHtml(message || 'GitHub sign-in did not complete.')}</p>
<p><a href="${escapeHtml(returnTo)}">Return to the book</a></p></main>
<script nonce="${escapeHtml(nonce)}">
(function () {
  var message = ${payload};
  var returnTo = ${fallback};
  if (window.opener) {
    try { window.opener.postMessage(message, ${safeJsonForScript(targetOrigin)}); } catch (error) {}
    window.close();
  } else {
    window.location.replace(returnTo);
  }
})();
</script></body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

function oauthResultResponse(c: Context, returnTo: string, ok: boolean, message?: string) {
  const nonce = randomToken(16);
  c.header('Cache-Control', 'no-store');
  c.header(
    'Content-Security-Policy',
    `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`,
  );
  return c.html(oauthResultPage(returnTo, ok, message, nonce));
}

function isSafeQmdPath(path: string, allowedPathPattern: RegExp): boolean {
  if (!path || path.length > 500 || path.includes('\\') || path.startsWith('/') || path.includes('//')) return false;
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.'))) return false;
  if (segments.some((segment) => ['node_modules', 'site_libs'].includes(segment))) return false;
  return allowedPathPattern.test(path);
}

function readSession(c: Context, config: GatewayConfig): SessionPayload | null {
  const raw = getCookie(c, SESSION_COOKIE);
  if (!raw) return null;
  const session = openJson<SessionPayload>(raw, config.sessionSecret, SESSION_PURPOSE);
  if (
    !session ||
    session.v !== 1 ||
    typeof session.token !== 'string' ||
    session.token.length === 0 ||
    session.token.length > 4096 ||
    typeof session.login !== 'string' ||
    !/^[A-Za-z0-9_.-]{1,100}$/.test(session.login) ||
    typeof session.id !== 'number' ||
    !Number.isFinite(session.id) ||
    typeof session.scopes !== 'string' ||
    typeof session.csrf !== 'string' ||
    session.csrf.length < 16 ||
    session.csrf.length > 256 ||
    typeof session.exp !== 'number' ||
    !Number.isFinite(session.exp)
  ) {
    return null;
  }
  if (session.exp <= Math.floor(Date.now() / 1000)) return null;
  return session;
}

function clearSessionCookie(c: Context, config: GatewayConfig): void {
  deleteCookie(c, SESSION_COOKIE, {
    path: '/',
    secure: config.cookieSecure,
    httpOnly: true,
    sameSite: 'Lax',
  });
}

function originIsAllowed(c: Context, config: GatewayConfig, requireOrigin = false): boolean {
  const origin = c.req.header('origin');
  if (!origin) return !requireOrigin;
  return config.allowedOrigins.includes(origin);
}

function requireSession(c: Context, config: GatewayConfig): SessionPayload | Response {
  const session = readSession(c, config);
  if (!session) {
    clearSessionCookie(c, config);
    return fail(c, 401, 'Sign in with GitHub first');
  }
  return session;
}

function requireCsrf(c: Context, config: GatewayConfig, session: SessionPayload): Response | null {
  if (!originIsAllowed(c, config, true)) return fail(c, 403, 'Origin is missing or not allowed');
  const csrf = c.req.header('x-tahrir-csrf') ?? '';
  if (!csrf || !timingSafeEqualString(csrf, session.csrf)) return fail(c, 403, 'Invalid CSRF token');
  return null;
}

function parseRepo(full: string): { owner: string; repo: string } | null {
  const [owner, repo, extra] = full.split('/');
  if (!owner || !repo || extra) return null;
  return { owner, repo };
}

export function createApp(config: GatewayConfig): Hono {
  const app = new Hono();
  const fetchImpl = config.fetchImpl ?? fetch;
  const submissions = new GitHubSubmissionService(
    fetchImpl,
    config.githubApiBase,
    config.sleep,
    config.forkPollAttempts ?? 5,
  );
  const oauthBase = config.oauthBase ?? 'https://github.com';
  const apiBase = config.githubApiBase ?? 'https://api.github.com';
  const allowedPathPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]*\.qmd$/;
  const rateBuckets = new Map<string, RateBucket>();
  const previewRateBuckets = new Map<string, RateBucket>();
  const loginRateBuckets = new Map<string, RateBucket>();
  const callbackRateBuckets = new Map<string, RateBucket>();
  const consumedStates = new Map<string, number>();
  let activePreviews = 0;
  const localPreviewEnabled = Boolean(config.enableLocalPreview);

  app.use('*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    // Anti-clickjacking: API and OAuth responses must never be framed. The static
    // book handler in server.ts overrides this to same-origin framing only.
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "frame-ancestors 'none'");
    const origin = c.req.header('origin');
    if (origin && config.allowedOrigins.includes(origin)) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin');
    }
    if (c.req.method === 'OPTIONS') {
      if (!origin || !config.allowedOrigins.includes(origin)) return c.body(null, 403);
      c.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      c.header('Access-Control-Allow-Headers', 'Content-Type, X-Tahrir-CSRF');
      c.header('Access-Control-Max-Age', '600');
      return c.body(null, 204);
    }
    await next();
  });

  const oauthConfigured = Boolean(config.githubClientId && config.githubClientSecret);
  const tokenConfigured = Boolean(config.githubToken);
  const loginConfigured = oauthConfigured || tokenConfigured;

  app.get('/healthz', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({
      ok: true,
      name: 'tahrir-gateway',
      oauthConfigured: loginConfigured,
      authMode: oauthConfigured ? 'oauth' : tokenConfigured ? 'token' : 'none',
      localPreview: localPreviewEnabled,
    });
  });

  app.get('/auth/login', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!loginConfigured) {
      return fail(c, 503, 'GitHub OAuth is not configured on this gateway');
    }
    const rateKey = clientKey(c);
    if (!takeRateToken(loginRateBuckets, rateKey, Math.max(30, (config.rateLimitPerMinute ?? 20) * 3))) {
      return fail(c, 429, 'Too many sign-in attempts. Try again in a minute.');
    }
    const mode = c.req.query('mode') === 'popup' ? 'popup' : 'redirect';
    const returnTo = c.req.query('return_to') || defaultReturnTo(config);
    if (!isAllowedReturnTo(returnTo, config.allowedOrigins)) {
      return fail(c, 400, 'return_to is not an allowed book origin');
    }

    // Trusted local/self-hosted mode: a configured server-side token signs in
    // as that GitHub account without requiring an OAuth App. Only use this on
    // a single-user/trusted gateway; the token never leaves the server.
    if (!oauthConfigured && config.githubToken) {
      if (!isLoopbackRequest(c)) {
        return fail(c, 403, 'Trusted token sign-in is only available on localhost');
      }
      if (!isSameSiteRequest(c, config)) {
        return fail(c, 403, 'Trusted token sign-in must be initiated from the allowed book page');
      }
      let user: GitHubUser | null = null;
      try {
        const userResponse = await fetchImpl(
          `${apiBase}/user`,
          upstreamInit({
            headers: {
              Authorization: `Bearer ${config.githubToken}`,
              Accept: 'application/vnd.github+json',
              'User-Agent': 'tahrir-review-gateway',
            },
          }),
        );
        if (!userResponse.ok) {
          return fail(c, 502, 'Unable to read the GitHub user profile for the configured token');
        }
        user = (await userResponse.json()) as GitHubUser;
      } catch {
        return fail(c, 502, 'Unable to read the GitHub user profile for the configured token');
      }
      if (!user?.login || typeof user.id !== 'number') {
        return fail(c, 502, 'GitHub user profile was incomplete');
      }
      const session: SessionPayload = {
        v: 1,
        token: config.githubToken,
        login: user.login,
        id: user.id,
        name: user.name ?? undefined,
        scopes: 'token',
        csrf: randomToken(24),
        exp: Math.floor(Date.now() / 1000) + config.sessionTtlSeconds,
      };
      setCookie(c, SESSION_COOKIE, sealJson(session, config.sessionSecret, SESSION_PURPOSE), {
        path: '/',
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: 'Lax',
        maxAge: config.sessionTtlSeconds,
      });
      if (mode === 'popup') return oauthResultResponse(c, returnTo, true);
      return c.redirect(returnTo, 302);
    }

    if (!oauthConfigured) {
      return fail(c, 503, 'GitHub OAuth is not configured on this gateway');
    }
    const state = randomToken(24);
    const payload: OAuthStatePayload = {
      v: 1,
      state,
      returnTo,
      mode,
      exp: Math.floor(Date.now() / 1000) + 600,
    };
    setCookie(c, STATE_COOKIE, sealJson(payload, config.sessionSecret, OAUTH_STATE_PURPOSE), {
      path: '/auth',
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      maxAge: 600,
    });
    const authorize = new URL(`${oauthBase}/login/oauth/authorize`);
    authorize.searchParams.set('client_id', config.githubClientId);
    authorize.searchParams.set('redirect_uri', `${config.publicUrl}/auth/callback`);
    authorize.searchParams.set('scope', config.oauthScope);
    authorize.searchParams.set('state', state);
    authorize.searchParams.set('allow_signup', 'true');
    return c.redirect(authorize.toString(), 302);
  });

  app.get('/auth/callback', async (c) => {
    c.header('Cache-Control', 'no-store');
    const now = Date.now();
    const callbackLimit = Math.max(20, (config.rateLimitPerMinute ?? 20) * 4);
    if (!takeRateToken(callbackRateBuckets, clientKey(c), callbackLimit)) {
      return fail(c, 429, 'Too many sign-in callbacks. Try again in a minute.');
    }
    for (const [key, expiresAt] of consumedStates) {
      if (expiresAt <= now) consumedStates.delete(key);
    }
    if (consumedStates.size > 2000) consumedStates.clear();
    const stateCookie = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: '/auth', secure: config.cookieSecure, httpOnly: true, sameSite: 'Lax' });
    const saved = stateCookie ? openJson<OAuthStatePayload>(stateCookie, config.sessionSecret, OAUTH_STATE_PURPOSE) : null;
    const stateParam = c.req.query('state') ?? '';
    if (!saved || saved.v !== 1 || saved.exp <= Math.floor(Date.now() / 1000) || !timingSafeEqualString(saved.state, stateParam)) {
      return fail(c, 400, 'Invalid or expired OAuth state');
    }
    if (consumedStates.has(saved.state)) return fail(c, 400, 'OAuth state was already used');
    consumedStates.set(saved.state, saved.exp * 1000 + 60_000);
    const oauthError = c.req.query('error');
    if (oauthError) {
      if (saved.mode === 'popup') return oauthResultResponse(c, saved.returnTo, false, c.req.query('error_description') || oauthError);
      return c.redirect(saved.returnTo, 302);
    }
    const code = c.req.query('code');
    if (!code) {
      if (saved.mode === 'popup') return oauthResultResponse(c, saved.returnTo, false, 'Missing authorization code');
      return fail(c, 400, 'Missing authorization code');
    }
    if (!config.githubClientId || !config.githubClientSecret) {
      return fail(c, 503, 'GitHub OAuth is not configured on this gateway');
    }

    let tokenResponse: Response;
    try {
      tokenResponse = await fetchImpl(
        `${oauthBase}/login/oauth/access_token`,
        upstreamInit({
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client_id: config.githubClientId,
            client_secret: config.githubClientSecret,
            code,
            redirect_uri: `${config.publicUrl}/auth/callback`,
          }),
        }),
      );
    } catch {
      return fail(c, 502, 'Unable to reach GitHub for OAuth token exchange');
    }
    let tokenPayload: GitHubTokenResponse | null = null;
    try {
      tokenPayload = (await tokenResponse.json()) as GitHubTokenResponse;
    } catch {
      tokenPayload = null;
    }
    if (!tokenResponse.ok || !tokenPayload?.access_token) {
      return fail(c, 502, tokenPayload?.error_description || tokenPayload?.error || 'GitHub OAuth token exchange failed');
    }

    let user: GitHubUser | null = null;
    try {
      const userResponse = await fetchImpl(
        `${apiBase}/user`,
        upstreamInit({
          headers: {
            Authorization: `Bearer ${tokenPayload.access_token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'tahrir-review-gateway',
          },
        }),
      );
      if (!userResponse.ok) return fail(c, 502, 'Unable to read the GitHub user profile');
      user = (await userResponse.json()) as GitHubUser;
    } catch {
      return fail(c, 502, 'Unable to read the GitHub user profile');
    }
    if (!user?.login || typeof user.id !== 'number') return fail(c, 502, 'GitHub user profile was incomplete');

    const session: SessionPayload = {
      v: 1,
      token: tokenPayload.access_token,
      login: user.login,
      id: user.id,
      name: user.name ?? undefined,
      scopes: tokenPayload.scope ?? '',
      csrf: randomToken(24),
      exp: Math.floor(Date.now() / 1000) + config.sessionTtlSeconds,
    };
    setCookie(c, SESSION_COOKIE, sealJson(session, config.sessionSecret, SESSION_PURPOSE), {
      path: '/',
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      maxAge: config.sessionTtlSeconds,
    });
    if (saved.mode === 'popup') return oauthResultResponse(c, saved.returnTo, true);
    return c.redirect(saved.returnTo, 302);
  });

  app.get('/auth/session', (c) => {
    c.header('Cache-Control', 'no-store');
    const session = readSession(c, config);
    if (!session) {
      const raw = getCookie(c, SESSION_COOKIE);
      if (raw) clearSessionCookie(c, config);
      return c.json({ authenticated: false });
    }
    return c.json({
      authenticated: true,
      login: session.login,
      name: session.name,
      scopes: session.scopes,
      csrfToken: session.csrf,
      expiresAt: session.exp * 1000,
    });
  });

  app.post('/auth/logout', async (c) => {
    c.header('Cache-Control', 'no-store');
    const session = requireSession(c, config);
    if (session instanceof Response) return session;
    const csrfError = requireCsrf(c, config, session);
    if (csrfError) return csrfError;
    clearSessionCookie(c, config);
    if (oauthConfigured && config.githubClientId && config.githubClientSecret && session.scopes !== 'token') {
      try {
        await fetchImpl(
          `${apiBase}/applications/${encodeURIComponent(config.githubClientId)}/token`,
          upstreamInit({
            method: 'DELETE',
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Basic ${Buffer.from(`${config.githubClientId}:${config.githubClientSecret}`).toString('base64')}`,
              'Content-Type': 'application/json',
              'User-Agent': 'tahrir-review-gateway',
            },
            body: JSON.stringify({ access_token: session.token }),
          }),
        );
      } catch {
        // Best-effort revocation; the local session cookie is cleared regardless.
      }
    }
    return c.json({ ok: true });
  });

  app.post('/api/preview', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!localPreviewEnabled) return fail(c, 404, 'Local preview rendering is not enabled on this gateway');
    if (!isLoopbackRequest(c)) return fail(c, 403, 'Local preview is only available from loopback requests on localhost');
    const session = requireSession(c, config);
    if (session instanceof Response) return session;
    const csrfError = requireCsrf(c, config, session);
    if (csrfError) return csrfError;
    if (!takeRateToken(previewRateBuckets, session.login, Math.max(1, Math.min(config.rateLimitPerMinute ?? 20, 60)))) {
      return fail(c, 429, 'Too many preview requests. Try again in a minute.');
    }
    const parsedBody = await readJsonLimited(c, 600000);
    if (parsedBody.error) return parsedBody.error;
    const rawBody = parsedBody.value;
    const bodyObject = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : null;
    const qmd = bodyObject?.qmd;
    if (typeof qmd !== 'string' || qmd.trim().length === 0) return fail(c, 400, 'qmd content is required');
    if (qmd.length > 500_000) return fail(c, 413, 'qmd content is too large for preview');
    if (activePreviews >= 2) return fail(c, 429, 'Preview renderer is busy. Try again in a moment.');
    activePreviews += 1;
    try {
      const renderer =
        config.previewRenderer ??
        ((text: string) =>
          renderLocalPreview(text, { quartoBin: config.quartoBin, timeoutMs: config.previewTimeoutMs }));
      const ipynb = await renderer(qmd);
      if (!ipynb || typeof ipynb !== 'object' || !Array.isArray((ipynb as { cells?: unknown }).cells)) {
        return fail(c, 422, 'Preview renderer returned an invalid notebook');
      }
      return c.json(ipynb);
    } catch (error) {
      console.error('Local preview render failed:', error instanceof Error ? error.message : String(error));
      return fail(c, 422, 'Preview render failed. Check the qmd source and Quarto on the local gateway.');
    } finally {
      activePreviews -= 1;
    }
  });

  app.get('/api/github/repository', async (c) => {
    c.header('Cache-Control', 'no-store');
    const session = requireSession(c, config);
    if (session instanceof Response) return session;
    if (!originIsAllowed(c, config, false)) return fail(c, 403, 'Origin is not allowed');
    if (!takeRateToken(rateBuckets, session.login, config.rateLimitPerMinute ?? 20)) {
      return fail(c, 429, 'Too many gateway requests. Try again in a minute.');
    }
    const fullRepo = (c.req.query('repo') ?? '').toLowerCase();
    if (!config.allowedRepos.includes(fullRepo)) return fail(c, 403, 'This repository is not enabled on this gateway');
    const repo = parseRepo(fullRepo);
    if (!repo) return fail(c, 400, 'Invalid repository name');
    try {
      const access = await submissions.getRepositoryAccess(session.token, {
        owner: repo.owner,
        repo: repo.repo,
        login: session.login,
      });
      return c.json({ repo: fullRepo, ...access });
    } catch (error) {
      if (error instanceof GitHubHttpError) return fail(c, error.status, error.message);
      return fail(c, 502, 'GitHub repository access lookup failed');
    }
  });

  app.post('/api/github/fork', async (c) => {
    c.header('Cache-Control', 'no-store');
    const session = requireSession(c, config);
    if (session instanceof Response) return session;
    const csrfError = requireCsrf(c, config, session);
    if (csrfError) return csrfError;
    if (!takeRateToken(rateBuckets, session.login, config.rateLimitPerMinute ?? 20)) {
      return fail(c, 429, 'Too many gateway requests. Try again in a minute.');
    }
    const parsedBody = await readJsonLimited(c, 64000);
    if (parsedBody.error) return parsedBody.error;
    const rawBody = parsedBody.value;
    const parsed = repositorySchema.safeParse(rawBody);
    if (!parsed.success) return fail(c, 400, 'Invalid repository payload');
    const fullRepo = parsed.data.repo.toLowerCase();
    if (!config.allowedRepos.includes(fullRepo)) return fail(c, 403, 'This repository is not enabled on this gateway');
    const repo = parseRepo(fullRepo);
    if (!repo) return fail(c, 400, 'Invalid repository name');
    try {
      const fork = await submissions.createFork(session.token, {
        owner: repo.owner,
        repo: repo.repo,
        login: session.login,
      });
      return c.json(fork);
    } catch (error) {
      if (error instanceof GitHubHttpError) return fail(c, error.status, error.message);
      return fail(c, 502, 'GitHub fork creation failed');
    }
  });

  app.post('/api/github/pull', async (c) => {
    c.header('Cache-Control', 'no-store');
    const session = requireSession(c, config);
    if (session instanceof Response) return session;
    const csrfError = requireCsrf(c, config, session);
    if (csrfError) return csrfError;
    if (!takeRateToken(rateBuckets, session.login, config.rateLimitPerMinute ?? 20)) {
      return fail(c, 429, 'Too many gateway requests. Try again in a minute.');
    }
    const parsedBody = await readJsonLimited(c, 64000);
    if (parsedBody.error) return parsedBody.error;
    const rawBody = parsedBody.value;
    const parsed = pullSchema.safeParse(rawBody);
    if (!parsed.success) return fail(c, 400, 'Invalid pull payload');
    const input = parsed.data;
    const fullRepo = input.repo.toLowerCase();
    if (!config.allowedRepos.includes(fullRepo)) return fail(c, 403, 'This repository is not enabled on this gateway');
    const repo = parseRepo(fullRepo);
    if (!repo) return fail(c, 400, 'Invalid repository name');
    if (input.paths.some((path) => !isSafeQmdPath(path, allowedPathPattern))) {
      return fail(c, 400, 'Only safe .qmd file paths are allowed');
    }
    try {
      const result = await submissions.pullPr(session.token, {
        owner: repo.owner,
        repo: repo.repo,
        login: session.login,
        prNumber: input.prNumber,
        paths: input.paths,
      });
      return c.json(result);
    } catch (error) {
      if (error instanceof GitHubHttpError) return fail(c, error.status, error.message);
      return fail(c, 502, 'GitHub pull request fetch failed');
    }
  });

  app.post('/api/github/submissions', async (c) => {
    c.header('Cache-Control', 'no-store');
    const session = requireSession(c, config);
    if (session instanceof Response) return session;
    const csrfError = requireCsrf(c, config, session);
    if (csrfError) return csrfError;
    const limit = config.rateLimitPerMinute ?? 20;
    if (!takeRateToken(rateBuckets, session.login, limit)) {
      return fail(c, 429, 'Too many review submissions. Try again in a minute.');
    }

    const parsedBody = await readJsonLimited(c, 12000000);
    if (parsedBody.error) return parsedBody.error;
    const rawBody = parsedBody.value;
    const parsed = submissionSchema.safeParse(rawBody);
    if (!parsed.success) return fail(c, 400, 'Invalid submission payload');
    const input: SubmissionInput = parsed.data;

    const fullRepo = input.repo.toLowerCase();
    if (!config.allowedRepos.includes(fullRepo)) return fail(c, 403, 'This repository is not enabled on this gateway');
    const repo = parseRepo(fullRepo);
    if (!repo) return fail(c, 400, 'Invalid repository name');

    if (input.mode === 'issue') {
      if (input.files.length > 0) return fail(c, 400, 'Issue submissions do not accept file patches');
      try {
        const result = await submissions.createIssue(session.token, {
          owner: repo.owner,
          repo: repo.repo,
          login: session.login,
          title: input.title,
          body: input.body,
        });
        return c.json(result);
      } catch (error) {
        if (error instanceof GitHubHttpError) return fail(c, error.status, error.message);
        return fail(c, 502, 'GitHub issue creation failed');
      }
    }

    if (input.files.length === 0) return fail(c, 400, 'At least one qmd file patch is required');
    if (input.files.some((file) => !isSafeQmdPath(file.path, allowedPathPattern))) {
      return fail(c, 400, 'Only safe .qmd file paths are allowed');
    }
    if (!input.branch || !branchPattern.test(input.branch) || !validGitRef(input.branch)) {
      return fail(c, 400, 'Invalid review branch name');
    }
    const requiredPrefix = `review/${session.login}/`;
    if (!input.branch.startsWith(requiredPrefix)) return fail(c, 403, 'Review branch must belong to the signed-in GitHub login');
    if (input.baseBranch !== undefined && (!baseBranchPattern.test(input.baseBranch) || !validGitRef(input.baseBranch))) {
      return fail(c, 400, 'Invalid base branch name');
    }

    try {
      if (input.mode === 'create_pr') {
        const result = await submissions.createPr(session.token, {
          owner: repo.owner,
          repo: repo.repo,
          login: session.login,
          title: input.title,
          body: input.body,
          branch: input.branch,
          baseBranch: input.baseBranch,
          files: input.files as SubmissionFileInput[],
        });
        return c.json(result);
      }
      if (input.mode === 'update_pr') {
        if (!input.placement || !input.prNumber) return fail(c, 400, 'Update PR requires placement and prNumber');
        const result = await submissions.updatePr(session.token, {
          owner: repo.owner,
          repo: repo.repo,
          login: session.login,
          title: input.title,
          body: input.body,
          placement: input.placement,
          branch: input.branch,
          prNumber: input.prNumber,
          files: input.files as SubmissionFileInput[],
        });
        return c.json(result);
      }
      return fail(c, 400, 'Unsupported submission mode');
    } catch (error) {
      if (error instanceof GitHubHttpError) return fail(c, error.status, error.message);
      return fail(c, 502, 'GitHub submission failed');
    }
  });

  return app;
}
