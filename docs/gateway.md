# Running the gateway

The Tahrir gateway is a small stateless Bun/Hono service. It handles GitHub OAuth login, validates CSRF and origins, and performs allowlisted GitHub operations (branches, file commits, pull requests and issues). It has no database: the GitHub token stays in an encrypted `HttpOnly` cookie, and drafts remain in the reviewer's browser.

It can also serve the built book statically for local demos (`STATIC_DIR`) and optionally render fresh previews with Quarto on localhost (`ENABLE_LOCAL_PREVIEW`). Static serving rejects dotfiles, path traversal and symlink escapes.

**Quick links:** [Run locally](#run-locally) · [Environment variables](#environment-variables) · [HTTP API](#http-api) · [Deployment](#deploying-on-a-non-localhostpublic-domain) · [Security model](#security-model) · [Preview security](#preview-security)

## Create a GitHub OAuth App

Register an OAuth App in GitHub with callback URL:

```text
${PUBLIC_GATEWAY_URL}/auth/callback
```

For a local demo:

```text
http://localhost:8787/auth/callback
```

Set the client id and secret as gateway environment variables. The default OAuth scope is `read:user public_repo`. Use `read:user repo` if reviewers must push to private allowlisted repositories.

## Run locally

From the repository root:

```bash
export PATH="$HOME/.bun/bin:$PATH"
bun install
bun run build

export PUBLIC_GATEWAY_URL="http://localhost:8787"
export ALLOWED_BOOK_ORIGINS="http://localhost:8787"
export ALLOWED_REPOS="your-org/your-book"
export TAHRIR_REPO="your-org/your-book"
export GITHUB_CLIENT_ID="..."
export GITHUB_CLIENT_SECRET="..."
export SESSION_SECRET="$(openssl rand -base64 32)"
export COOKIE_SECURE=false   # true behind HTTPS
export OAUTH_SCOPE="read:user public_repo"
export STATIC_DIR="$PWD/examples/book/_book"
export ENABLE_LOCAL_PREVIEW=true   # trusted local/self-hosted use only

bun run demo:build
bun run demo:serve
```

Open `http://localhost:8787/chapter.html`. The page uses the same-origin gateway, so it shows **Sign in with GitHub** when OAuth is configured. Without OAuth credentials it shows **GitHub login not configured** and **Submit as issue** still works as the prefilled GitHub form fallback. `?tahrir_manual=1` forces gateway-less manual handoff.

The server binds to `127.0.0.1` by default. `HOST=0.0.0.0` is only appropriate for an OAuth-only public deployment (it does not expose token mode or Local Quarto, which require loopback). Local demo login requires OAuth credentials or an explicitly configured token; without credentials the window reports login not configured and keeps manual issue handoff available.

To run the built gateway directly (the bundle externalizes Hono/zod/node-server, so workspace dependencies must be installed with `bun install` first):

```bash
bun run build
cd apps/gateway
PORT=8787 PUBLIC_GATEWAY_URL=http://localhost:8787 ALLOWED_REPOS=owner/repo \
  GITHUB_CLIENT_ID=... GITHUB_CLIENT_SECRET=... SESSION_SECRET=... \
  bun dist/server.js
```

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | empty | Set to `production` to require a configured `SESSION_SECRET` of at least 32 characters, an HTTPS `PUBLIC_GATEWAY_URL`, and secure cookies. |
| `PORT` | `8787` | HTTP port (`apps/gateway/src/server.ts`). |
| `HOST` | `127.0.0.1` | Bind address (`apps/gateway/src/server.ts`). |
| `PUBLIC_GATEWAY_URL` | `http://localhost:<PORT>` | Public origin used to build OAuth callback URLs. Must be an `http(s)` origin with no credentials, path prefix, query or hash, and must match the registered callback URL. `NODE_ENV=production` requires `https:`. |
| `ALLOWED_BOOK_ORIGINS` | origin of `PUBLIC_GATEWAY_URL` | Comma-separated page origins allowed to call the gateway and to use as OAuth return targets. Local-preview mode requires all allowed origins to be loopback. |
| `ALLOWED_REPOS` | empty | Comma-separated `owner/name` repositories the gateway may submit to. Empty means submissions are rejected. |
| `GITHUB_CLIENT_ID` | empty | GitHub OAuth App client id. OAuth is disabled when empty. |
| `GITHUB_CLIENT_SECRET` | empty | GitHub OAuth App client secret. |
| `TAHRIR_GITHUB_TOKEN` | empty | Trusted local-only token sign-in when OAuth is not configured. Anyone reaching the gateway can act as this account; refused on non-loopback hosts/public URLs and requires a same-site loopback request. Never use on a public gateway; prefer OAuth. |
| `OAUTH_SCOPE` | `read:user public_repo` | Space-separated GitHub OAuth scopes. |
| `SESSION_SECRET` | random per process | Secret used to encrypt cookies with purpose-specific keys. If set, it must be at least 32 characters (shorter values fail startup); `NODE_ENV=production` requires it. Set a stable value so sessions survive restarts and multiple instances. |
| `COOKIE_SECURE` | `true` for HTTPS/public URLs; `false` only for loopback HTTP | Session cookies are Secure by default without extra flags. Set `true`/`false` (invalid values fail startup) only to override. `false` is only appropriate for local HTTP and is rejected in production. |
| `SESSION_TTL_SECONDS` | `28800` | Lifetime of the encrypted GitHub session cookie. |
| `STATIC_DIR` | empty | Optional absolute path to a built book directory served by the gateway. Missing/invalid directories, filesystem roots, and source trees containing `.git`/`_quarto.yml` fail startup; dotfiles and symlink escapes are rejected. |
| `ENABLE_LOCAL_PREVIEW` | `false` | Enable `POST /api/preview` with local Quarto rendering on localhost only. Must be exactly `true`/`false`; refused on non-loopback hosts/public URLs or with non-loopback allowed book origins. |
| `QUARTO_BIN` | `quarto` | Quarto executable used by local preview rendering. |
| `PREVIEW_TIMEOUT_MS` | `30000` | Timeout for a local preview render. |
| `RATE_LIMIT_PER_MINUTE` | `20` | Per-login limit for gateway API requests and submissions (plus a preview-specific per-login limit), with stale-bucket eviction. |
| `FORK_POLL_ATTEMPTS` | `5` | Poll attempts when waiting for a newly created fork to become usable. |

`apps/gateway/.env.example` contains a copyable template covering `HOST`, `NODE_ENV`, ports/origins, OAuth/token settings, cookies, rate limits, preview settings and `STATIC_DIR` (absolute path). The gateway reads process environment variables; load your own `.env` through your process manager or shell. Invalid numeric values, invalid booleans, malformed URLs/origins/repositories, path/query/hash URLs and short `SESSION_SECRET` values fail startup instead of being silently coerced; an empty `HOST` defaults to loopback `127.0.0.1`.

## HTTP API

All JSON endpoints set `Cache-Control: no-store`. Browser requests from allowed origins receive CORS headers; preflight allows `Content-Type` and `X-Tahrir-CSRF`.

### `GET /healthz`

Returns gateway status without secrets:

```json
{
  "ok": true,
  "name": "tahrir-gateway",
  "oauthConfigured": true,
  "authMode": "oauth",
  "localPreview": false
}
```

`authMode` is `oauth`, `token` (trusted local `TAHRIR_GITHUB_TOKEN` sign-in) or `none`. `oauthConfigured` is true when either login mode is configured. `localPreview` is true only when Local Quarto is enabled on a loopback/localhost gateway; there are no remote or third-party preview providers. Health responses intentionally omit repository/origin allowlists.

### `GET /auth/login`

Starts GitHub OAuth. Query parameters:

- `mode=popup` or `mode=redirect` (default `redirect`). Popup mode posts a completion message to the opener and closes.
- `return_to=<url>` (default first allowed origin). Must use `http:` or `https:` and belong to `ALLOWED_BOOK_ORIGINS`.

In OAuth mode this redirects to GitHub and returns `503` if OAuth credentials are not configured. In trusted token mode (`TAHRIR_GITHUB_TOKEN` set, OAuth credentials empty), it instead reads `/user` with the server-side token, creates the encrypted session cookie immediately and completes the popup/redirect without visiting GitHub. Token sign-in requires a loopback request (loopback socket + `Host`, no proxy forwarding headers) and a same-site navigation (`Sec-Fetch-Site: same-site`/`same-origin`/`none` or an allowed `Origin`); cross-site login attempts are rejected. The token is never returned to the browser. Also see [GitHub integration](github.md).

### `GET /auth/callback`

Validates the short-lived encrypted state cookie, rejects replayed states, exchanges the code for a GitHub token server-side, reads the GitHub user profile and sets the encrypted session cookie. Callback requests are rate-limited per client address; server-side GitHub/OAuth requests reject redirects and time out. In popup mode it returns a small completion page with a nonce-based CSP; otherwise it redirects to `return_to`. The GitHub token is never returned to JavaScript.

### `GET /auth/session`

Returns `{ "authenticated": false }` when signed out, or:

```json
{
  "authenticated": true,
  "login": "octocat",
  "name": "The Octocat",
  "scopes": "read:user public_repo",
  "csrfToken": "...",
  "expiresAt": 1760000000000
}
```

### `POST /auth/logout`

Requires the session cookie, a present allowed `Origin` and `X-Tahrir-CSRF`. Missing or disallowed `Origin` headers are rejected. Clears the session cookie and makes a best-effort GitHub token revocation request when OAuth credentials are configured. Stateless cookies copied before logout remain valid until expiry; rotate `SESSION_SECRET` to invalidate all sessions immediately.

### `GET /api/github/repository?repo=owner/name`

Requires a signed-in session; if `Origin` is present it must be allowed. Rate-limited per login. Returns the reviewer's access for an allowlisted repository:

```json
{
  "repo": "your-org/your-book",
  "canPush": false,
  "fork": { "owner": "octocat", "repo": "your-book", "fullName": "octocat/your-book", "htmlUrl": "https://github.com/octocat/your-book" }
}
```

`fork` is `null` when the reviewer has no write access and no fork yet.

### `POST /api/github/fork`

Requires the session cookie, present allowed `Origin` and `X-Tahrir-CSRF`. Body: `{ "repo": "owner/name" }` (max 64 KB, read only after auth/rate checks). Creates or reuses the reviewer's fork of an allowlisted repository and returns `{ owner, repo, fullName, htmlUrl, created }`; URLs/names are normalized to GitHub. GitHub scope/policy failures return actionable guidance about `public_repo`/`repo` scopes and manual forking.

### `POST /api/github/pull`

Requires the session cookie, present allowed `Origin` and `X-Tahrir-CSRF`. Body: `{ "repo": "owner/name", "prNumber": 7, "paths": ["chapter.qmd"] }` (max 64 KB, 1–10 safe `.qmd` paths, read only after auth/rate checks). Reads the pull request head branch from GitHub and returns the requested safe `.qmd` files with their content:

```json
{
  "prNumber": 7,
  "branch": "review/octocat/...",
  "baseBranch": "main",
  "headOwner": "octocat",
  "headRepo": "your-book",
  "commitSha": "...",
  "files": [{ "path": "chapter.qmd", "content": "..." }]
}
```

### `POST /api/github/submissions`

Requires the session cookie, a present allowed `Origin`, `X-Tahrir-CSRF` and an allowlisted `repo`. Missing `Origin` is rejected. The body is read only after auth/rate checks and capped at 12 MB; `title` is 1–256 chars, `body` max 20,000 chars, each file `content` max 1,000,000 chars, and at most 10 files. Logout/fork/pull/submission bodies are streamed with byte limits rather than buffered before authentication.

Request body:

```json
{
  "repo": "your-org/your-book",
  "mode": "create_pr",
  "title": "Review suggestion: Chapter title",
  "body": "Markdown body with diff",
  "branch": "review/octocat/your-org-your-book/chapter",
  "baseBranch": "main",
  "files": [
    { "path": "chapter.qmd", "content": "...", "message": "Optional commit message" }
  ]
}
```

- `mode` is `create_pr`, `update_pr` or `issue`.
- `issue` submissions must not include files.
- PR modes require at least one file. Paths must be safe relative `.qmd` paths (no absolute paths, `..`, dot-prefixed segments, `node_modules` or `site_libs`, max 10 files).
- Review branch names must match `review/<login>/<segment>/<segment>`, pass strict Git ref validation (no `..`, leading dots, `.lock`, control characters or option-like names) and belong to the signed-in login. `baseBranch` is validated the same way.
- `create_pr` supports `baseBranch`; the gateway selects a same-repository branch or fork placement based on the reviewer's repository permissions.
- `update_pr` additionally requires `prNumber` and `placement` (`upstream` or `fork`).
- Stacked PRs are created by `create_pr` with the previous review branch as `baseBranch`; GitHub itself manages the PR base chain.

Successful response fields: `mode`, `owner`, `repo`, and depending on the operation `placement`, `branch`, `baseBranch`, `commitSha`, `prNumber`, `prUrl`, `issueNumber` and `issueUrl` (URLs normalized to `https://github.com/...`). GitHub errors are passed through with their status where available; network and unknown failures return `502`.

### `POST /api/preview`

Disabled (`404`) unless trusted local Quarto rendering is enabled with `ENABLE_LOCAL_PREVIEW=true`. Request body (max 600 KB):

```json
{ "qmd": "# Chapter\n\n..." }
```

Markdown-only edits in the review window are rendered locally in the browser and never call this endpoint. Only executable code-chunk edits call it, and only after the reviewer is signed in, explicitly selects **Local Quarto**, and the gateway is on loopback.

Local preview is available only on localhost: the gateway refuses to start with `ENABLE_LOCAL_PREVIEW=true` on a non-loopback bind/public URL or non-loopback allowed book origins. Requests must come from a loopback socket (`remoteAddress`) and loopback `Host` with no proxy headers (`X-Forwarded-*`, `Forwarded`, `Via`, `X-Real-IP`, etc.), must carry a signed-in session cookie, a present allowed `Origin` and matching `X-Tahrir-CSRF`, and are rate-limited per login (up to `min(RATE_LIMIT_PER_MINUTE, 60)`/min). When enabled, it writes the qmd to an isolated temporary directory with `HOME`/`XDG_*`/`TMPDIR`/Jupyter caches redirected inside it (no project hooks/filters are loaded) and runs `quarto render chapter.qmd --to ipynb --quiet` with a timeout and hard kill deadline, byte-based output limits, notebook size limit and process cleanup. On POSIX it kills the process group; on Windows only the direct child is killed. Empty or oversized content (`> 500000` chars), missing/disallowed origins, invalid content lengths and concurrent renders above two are rejected. It runs with the same OS user/filesystem/network identity as the gateway—not an OS sandbox. Renderer errors are logged server-side and returned as a generic message.

**Public review recommendation:** use prebuilt static CI previews with **No code execution** only. Keep `ENABLE_LOCAL_PREVIEW=false` on public gateways; Local Quarto is deliberately localhost-only.

### Deploying on a non-localhost/public domain

For a complete step-by-step public deployment walkthrough — GitHub OAuth App creation, organization OAuth App access approval, Render web service on a free 0.1 CPU / 512 MB instance, environment variables, Cloudflare DNS, GitHub Pages custom domain and TLS, loader wiring, verification and troubleshooting — see [Deploying Tahrir for a public book](deployment.md).

The browser library and gateway work on any HTTPS domain; nothing in the client bundle depends on localhost, Node, Quarto, or `node_modules`. A production same-site setup:

```bash
NODE_ENV=production
HOST=0.0.0.0
PUBLIC_GATEWAY_URL=https://book.example.com
ALLOWED_BOOK_ORIGINS=https://book.example.com
ALLOWED_REPOS=owner/book
COOKIE_SECURE=true
SESSION_SECRET=<32+ random chars>
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
OAUTH_SCOPE=read:user public_repo
ENABLE_LOCAL_PREVIEW=false
```

No startup guard triggers for this OAuth-only configuration: guards refuse non-loopback token sign-in and non-loopback local Quarto preview. Serve the book and gateway on the same site (reverse proxy `/api`, `/auth` and `/healthz` to the gateway at the origin root) so session cookies are first-party and HTTPS avoids mixed-content/CORS errors. **Subpath proxy limitation:** mounting the gateway under a path prefix such as `/gateway` can break the `/auth`-scoped OAuth state cookie and `PUBLIC_GATEWAY_URL` callback path; host the gateway at the site root or adjust the proxy/cookie paths deliberately. If the book is on a different site/domain, configure CORS via `ALLOWED_BOOK_ORIGINS` and note `SameSite=Lax` cookies will not be sent cross-site; use same-site hosting for public review.

## Security model

- **Stateless sessions:** the GitHub token, login, scopes, CSRF token and expiry are sealed with AES-256-GCM in an `HttpOnly`, `SameSite=Lax` cookie. No session data is stored server-side; logout clears the cookie and attempts token revocation, but a copied cookie remains valid until expiry unless `SESSION_SECRET` is rotated.
- **OAuth state:** login uses a separate short-lived encrypted state cookie with a purpose-specific encryption key and timing-safe state comparison, consumed once in memory (with callback rate limiting); session cookies use a distinct purpose key and are validated field by field.
- **CSRF and origins:** state-changing endpoints and `/api/preview` require a present `Origin` matching `ALLOWED_BOOK_ORIGINS` and the session CSRF token in `X-Tahrir-CSRF`; missing or disallowed origins are rejected. Preflight requests from other origins are rejected. Browser callers verify the OAuth popup's `event.origin` and `event.source`.
- **Allowlists:** submissions are restricted to `ALLOWED_REPOS`, safe `.qmd` paths and strict review/base branch names under the signed-in login. Gateway response URLs are normalized to `https://github.com/...`.
- **Clickjacking:** gateway API and OAuth responses send `X-Frame-Options: DENY` and `frame-ancestors 'none'`. Static book pages served by `STATIC_DIR` send `frame-ancestors 'self'`, so only the same origin can frame the review window. A book hosted on static hosting that cannot set headers (for example GitHub Pages) does not get these headers from Tahrir; if you need that protection there, set the headers at your host or proxy.
- **Rate limiting & body limits:** API requests and submissions are rate-limited per GitHub login in process memory with stale-bucket eviction; request bodies are size-limited.
- **Redirects & upstream timeouts:** browser gateway requests and server-side GitHub/OAuth requests reject HTTP redirects (`redirect: 'error'`) and time out after 15–20 seconds; the gateway client rejects non-HTTP(S) or credentialed gateway URLs.
- **Response headers:** the gateway sets `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **No token exposure:** the browser never receives the GitHub access token; it only gets an opaque session indicator and CSRF token.

### Preview security

Code cells in submitted qmd documents can execute arbitrary Python/R/shell code. For public review:

- Leave `ENABLE_LOCAL_PREVIEW=false` and use prebuilt static CI previews with **No code execution** only. There is no remote/third-party sandbox preview rendering option.
- `ENABLE_LOCAL_PREVIEW=true` is only allowed for loopback bind, loopback `PUBLIC_GATEWAY_URL` and loopback allowed book origins; requests are additionally checked for a loopback socket/`Host` and rejected when proxy headers are present. It requires a signed-in session, CSRF token and present allowed `Origin`. It redirects `HOME`/Jupyter caches/TMP inside the temp directory, strips secret/arbitrary env vars, limits output bytes/file size, times out with a hard deadline and kills the process group on POSIX (direct child on Windows), but it runs with the gateway user's filesystem and network identity and is not an OS security boundary; only review trusted books locally, and use a disposable container/VM if stronger isolation is needed.
- Token sign-in is strictly loopback-only (no override flag). `scripts/local-review.mjs` does not auto-read `gh auth token` and strips auth environment variables unless `--local-auth` is passed.

### Current limitations

- The window calls the gateway directly from the book page. Same-site hosting or a reverse proxy is strongly preferred. Cross-site iframe isolation, Storage Access API fallback and full-page gateway fallback are not implemented.
- `COOKIE_SECURE=false` is only appropriate for local HTTP.
- `SESSION_SECRET` falls back to a random value per process when unset (invalidating sessions on restart and across multiple instances); `NODE_ENV=production` requires a stable secret of at least 32 characters, and shorter configured values fail startup.
- A reverse proxy that places the gateway under a subpath (for example `/gateway`) can break the `/auth`-scoped OAuth state cookie; use an origin-root proxy or same-origin static serving.
- PR stacking uses base-branch chaining, not a separate GitHub Stacks API registration.
- GitHub App service workers and webhook synchronization are not included. See [GitHub integration](github.md) for the included Actions workflows and manual issue handoff.
