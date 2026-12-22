import { randomToken } from './crypto';

export interface GatewayConfig {
  publicUrl: string;
  githubClientId: string;
  githubClientSecret: string;
  /** Optional trusted local/self-hosted token sign-in when no OAuth App is configured. */
  githubToken?: string;
  oauthScope: string;
  sessionSecret: string;
  allowedOrigins: string[];
  allowedRepos: string[];
  cookieSecure: boolean;
  sessionTtlSeconds: number;
  staticDir?: string;
  githubApiBase?: string;
  oauthBase?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  forkPollAttempts?: number;
  rateLimitPerMinute?: number;
  /** Optional trusted/dev-only live preview rendering. Never enable on a public multi-tenant gateway. */
  enableLocalPreview?: boolean;
  quartoBin?: string;
  previewTimeoutMs?: number;
  previewRenderer?: (qmd: string) => Promise<unknown>;
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function parseBoolean(value: string | undefined, name: string, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  if (value.trim().toLowerCase() === 'true') return true;
  if (value.trim().toLowerCase() === 'false') return false;
  throw new Error(`${name} must be "true" or "false"`);
}

function parsePositiveInt(
  value: string | undefined,
  fallback: number,
  name: string,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  if (!/^\d+$/.test(value.trim())) throw new Error(`${name} must be an integer between ${min} and ${max}`);
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const port = parsePositiveInt(env.PORT, 8787, 'PORT', 1, 65535);
  let publicUrl: string;
  let publicProtocol = 'http:';
  try {
    const parsed = new URL(normalizeUrl(env.PUBLIC_GATEWAY_URL ?? `http://localhost:${port}`));
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
    if (parsed.username || parsed.password) throw new Error('credentials');
    if (parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/')) {
      throw new Error('path');
    }
    publicProtocol = parsed.protocol;
    publicUrl = parsed.origin;
  } catch {
    throw new Error('PUBLIC_GATEWAY_URL must be an http(s) origin without credentials, path, query or hash');
  }
  if (env.NODE_ENV === 'production' && publicProtocol !== 'https:') {
    throw new Error('PUBLIC_GATEWAY_URL must use https in production');
  }

  const allowedOrigins = splitList(env.ALLOWED_BOOK_ORIGINS).map(normalizeUrl);
  for (const origin of allowedOrigins) {
    try {
      const parsed = new URL(origin);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) throw new Error('origin');
    } catch {
      throw new Error(`ALLOWED_BOOK_ORIGINS contains an invalid origin: ${origin}`);
    }
  }
  if (allowedOrigins.length === 0) allowedOrigins.push(new URL(publicUrl).origin);

  const allowedRepos = splitList(env.ALLOWED_REPOS).map((repo) => repo.toLowerCase());
  for (const repo of allowedRepos) {
    if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repo) || repo.split('/').some((part) => part === '.' || part === '..')) {
      throw new Error(`ALLOWED_REPOS contains an invalid repository: ${repo}`);
    }
  }

  if (env.SESSION_SECRET !== undefined && env.SESSION_SECRET !== '' && env.SESSION_SECRET.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters when provided');
  }
  if (env.NODE_ENV === 'production' && !env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET is required in production and must be at least 32 characters');
  }
  const sessionSecret = env.SESSION_SECRET || randomToken(32);
  const cookieSecure = parseBoolean(env.COOKIE_SECURE, 'COOKIE_SECURE', !isLoopbackHttpUrl(publicUrl));
  if (env.NODE_ENV === 'production' && env.COOKIE_SECURE !== undefined && env.COOKIE_SECURE !== '' && !cookieSecure) {
    throw new Error('COOKIE_SECURE must be true in production');
  }

  return {
    publicUrl,
    githubClientId: env.GITHUB_CLIENT_ID ?? '',
    githubClientSecret: env.GITHUB_CLIENT_SECRET ?? '',
    githubToken: (env.TAHRIR_GITHUB_TOKEN ?? '').trim() || undefined,
    oauthScope: env.OAUTH_SCOPE ?? 'read:user public_repo',
    sessionSecret,
    allowedOrigins,
    allowedRepos,
    cookieSecure,
    sessionTtlSeconds: parsePositiveInt(env.SESSION_TTL_SECONDS, 28800, 'SESSION_TTL_SECONDS', 60, 86400 * 30),
    staticDir: env.STATIC_DIR,
    rateLimitPerMinute: parsePositiveInt(env.RATE_LIMIT_PER_MINUTE, 20, 'RATE_LIMIT_PER_MINUTE', 1, 10000),
    forkPollAttempts: parsePositiveInt(env.FORK_POLL_ATTEMPTS, 5, 'FORK_POLL_ATTEMPTS', 1, 100),
    enableLocalPreview: parseBoolean(env.ENABLE_LOCAL_PREVIEW, 'ENABLE_LOCAL_PREVIEW', false),
    quartoBin: env.QUARTO_BIN ?? 'quarto',
    previewTimeoutMs: parsePositiveInt(env.PREVIEW_TIMEOUT_MS, 30000, 'PREVIEW_TIMEOUT_MS', 1000, 300000),
  };
}
