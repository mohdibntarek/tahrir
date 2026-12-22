export interface GatewayHealth {
  ok: boolean;
  oauthConfigured?: boolean;
  authMode?: 'oauth' | 'token' | 'none';
  localPreview?: boolean;
}

export interface GatewaySession {
  authenticated: boolean;
  login?: string;
  name?: string;
  scopes?: string;
  csrfToken?: string;
  expiresAt?: number;
}

export interface SubmissionFile {
  path: string;
  content: string;
  baseContent?: string;
  message?: string;
}

export interface GatewaySubmissionRequest {
  repo: string;
  mode: 'create_pr' | 'update_pr' | 'issue';
  title: string;
  body: string;
  branch?: string;
  baseBranch?: string;
  files: SubmissionFile[];
  placement?: 'upstream' | 'fork';
  prNumber?: number;
}

export interface GatewaySubmissionResult {
  mode: 'create_pr' | 'update_pr' | 'issue';
  placement?: 'upstream' | 'fork';
  owner?: string;
  repo?: string;
  branch?: string;
  baseBranch?: string;
  commitSha?: string;
  prNumber?: number;
  prUrl?: string;
  issueNumber?: number;
  issueUrl?: string;
}

export interface GatewayFork {
  owner: string;
  repo: string;
  fullName: string;
  htmlUrl?: string;
}

export interface GatewayRepositoryAccess {
  repo: string;
  canPush: boolean;
  fork: GatewayFork | null;
}

export interface GatewayForkResult extends GatewayFork {
  created: boolean;
}

export interface GatewayPullRequest {
  repo: string;
  prNumber: number;
  paths: string[];
}

export interface GatewayPulledFile {
  path: string;
  content: string;
  sha?: string;
}

export interface GatewayPullResult {
  prNumber: number;
  branch: string;
  baseBranch?: string;
  headOwner: string;
  headRepo: string;
  commitSha?: string;
  files: GatewayPulledFile[];
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

export class GatewayClient {
  readonly baseUrl: string;
  readonly origin: string;
  private csrfToken: string | null = null;

  constructor(baseUrl: string) {
    const resolved = new URL(baseUrl, window.location.href);
    if (!['http:', 'https:'].includes(resolved.protocol)) {
      throw new GatewayError('Gateway URL must use http or https', 0);
    }
    if (resolved.username || resolved.password) {
      throw new GatewayError('Gateway URL must not include credentials', 0);
    }
    this.origin = resolved.origin;
    this.baseUrl = resolved.toString().replace(/\/$/, '');
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    const controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 20_000);
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        credentials: 'include',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new GatewayError(
        timedOut ? 'The Tahrir gateway request timed out' : 'Unable to reach the Tahrir review gateway',
        0,
      );
    } finally {
      window.clearTimeout(timer);
    }
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const message =
        payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
          ? payload.error
          : `Gateway request failed (${response.status})`;
      throw new GatewayError(message, response.status);
    }
    return payload as T;
  }

  async health(): Promise<GatewayHealth> {
    return this.request<GatewayHealth>('/healthz');
  }

  async session(): Promise<GatewaySession> {
    const session = await this.request<GatewaySession>('/auth/session');
    this.csrfToken = session.authenticated ? (session.csrfToken ?? null) : null;
    return session;
  }

  loginUrl(mode: 'popup' | 'redirect' = 'popup', returnTo = window.location.href): string {
    const url = new URL(`${this.baseUrl}/auth/login`);
    url.searchParams.set('mode', mode);
    url.searchParams.set('return_to', returnTo);
    return url.toString();
  }

  async loginPopup(): Promise<GatewaySession> {
    if (typeof window === 'undefined') throw new GatewayError('Popup login is unavailable', 0);
    const popup = window.open(
      'about:blank',
      'tahrir-github-oauth',
      'popup=yes,width=620,height=760,menubar=no,toolbar=no,location=yes,resizable=yes,scrollbars=yes',
    );
    if (!popup) throw new GatewayError('The browser blocked the GitHub sign-in popup', 0);
    try {
      popup.location.href = this.loginUrl('popup');
      popup.focus();
    } catch {
      // Some browsers disallow focusing; the popup still opens.
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMessage);
        window.clearInterval(closedPoll);
        window.clearTimeout(timeout);
        if (error) reject(error);
        else resolve();
      };
      const onMessage = (event: MessageEvent) => {
        if (event.origin !== this.origin) return;
        if (event.source !== popup) return;
        const data = event.data as { type?: string; ok?: boolean; error?: string } | null;
        if (!data || data.type !== 'tahrir:oauth-complete') return;
        if (data.ok === false) finish(new GatewayError(data.error || 'GitHub sign-in failed', 0));
        else finish();
      };
      const closedPoll = window.setInterval(() => {
        if (popup.closed) finish(new GatewayError('GitHub sign-in was cancelled', 0));
      }, 500);
      const timeout = window.setTimeout(() => finish(new GatewayError('GitHub sign-in timed out', 0)), 5 * 60 * 1000);
      window.addEventListener('message', onMessage);
    });

    const session = await this.session();
    if (!session.authenticated) throw new GatewayError('GitHub sign-in did not create a session', 0);
    return session;
  }

  async logout(): Promise<void> {
    await this.request<{ ok: boolean }>('/auth/logout', {
      method: 'POST',
      headers: this.csrfToken ? { 'X-Tahrir-CSRF': this.csrfToken } : {},
    });
    this.csrfToken = null;
  }

  async repositoryAccess(repo: string): Promise<GatewayRepositoryAccess> {
    return this.request<GatewayRepositoryAccess>(`/api/github/repository?repo=${encodeURIComponent(repo)}`);
  }

  async createFork(repo: string): Promise<GatewayForkResult> {
    if (!this.csrfToken) throw new GatewayError('Sign in with GitHub first', 401);
    return this.request<GatewayForkResult>('/api/github/fork', {
      method: 'POST',
      headers: { 'X-Tahrir-CSRF': this.csrfToken },
      body: JSON.stringify({ repo }),
    });
  }

  async submit(payload: GatewaySubmissionRequest): Promise<GatewaySubmissionResult> {
    if (!this.csrfToken) throw new GatewayError('Sign in with GitHub first', 401);
    return this.request<GatewaySubmissionResult>('/api/github/submissions', {
      method: 'POST',
      headers: { 'X-Tahrir-CSRF': this.csrfToken },
      body: JSON.stringify(payload),
    });
  }

  async pullPr(payload: GatewayPullRequest): Promise<GatewayPullResult> {
    if (!this.csrfToken) throw new GatewayError('Sign in with GitHub first', 401);
    return this.request<GatewayPullResult>('/api/github/pull', {
      method: 'POST',
      headers: { 'X-Tahrir-CSRF': this.csrfToken },
      body: JSON.stringify(payload),
    });
  }
}
