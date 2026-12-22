# Deploying Tahrir for a public book

This guide walks through a complete public deployment: a static Quarto book/site on GitHub Pages, a custom domain, the stateless Tahrir gateway on a small cloud web service, a GitHub OAuth App, DNS/TLS, organization OAuth access approval, wiring the review window, and end-to-end verification.

All examples use placeholders (`example.com`, `gateway.example.com`, `owner/book`). Never commit OAuth client secrets, session secrets, GitHub tokens, or personal account details. Store secrets only in the hosting provider's secret environment settings.

**Quick links:** [Architecture](#architecture) · [OAuth App](#1-create-the-github-oauth-app) · [Organization approval](#2-handle-organization-oauth-app-access-restrictions) · [Gateway hosting](#3-deploy-the-gateway-on-render) · [DNS](#5-configure-dns-with-cloudflare) · [GitHub Pages](#6-configure-github-pages) · [Wiring loaders](#7-wire-the-review-loaders) · [Verification](#8-verify-end-to-end) · [Operations](#9-operations-and-security) · [Troubleshooting](#troubleshooting)

## Architecture

A public deployment has three separate pieces:

1. **Static docs on GitHub Pages** — the rendered Quarto book/tutorials and the prebuilt `review/` artifacts (`manifest.json`, qmd copies, read-only ipynb previews, browser bundle).
2. **Tahrir gateway on a small HTTPS cloud service** — handles GitHub OAuth, encrypted `HttpOnly` session cookies, CSRF/Origin checks, allowlisted GitHub API calls, and PR/issue creation. It has no database and does not serve the book.
3. **Custom domain** — both the static site and gateway live under the same registrable domain, for example:
   - docs: `https://example.com`
   - gateway: `https://gateway.example.com`

### Why a shared custom domain matters

Tahrir's session cookie is `HttpOnly`, `Secure`, and `SameSite=Lax`. Putting the docs on `https://<owner>.github.io/...` and the gateway on a random `https://<service>.onrender.com` is **cross-site**. Login may appear to succeed, but the session cookie may not be sent on API requests.

Use either:

- **Subdomains on one custom domain** (the setup described here): `https://example.com` + `https://gateway.example.com`, or
- **A same-origin reverse proxy**: serve `/auth/*`, `/api/*`, and `/healthz` on the docs origin and proxy them to the gateway.

Do not use a path-prefix proxy such as `/gateway` without adjusting cookie paths and callback URLs; `/auth`-scoped OAuth state cookies can break under a subpath.

For a quick local evaluation, see [Run locally](gateway.md#run-locally). For all gateway environment variables and endpoints, see [Running the gateway](gateway.md).

## 1. Create the GitHub OAuth App

The gateway needs an OAuth App to exchange the authorization code for a user token server-side. The client secret stays on the gateway; the browser never receives the access token.

1. Open GitHub **Settings → Developer settings → OAuth Apps → New OAuth App**. Direct URL: `https://github.com/settings/applications/new`.
2. Fill in:
   - **Application name:** e.g. `Your Book Review`
   - **Homepage URL:** `https://example.com`
   - **Authorization callback URL:** `https://gateway.example.com/auth/callback`
   - **Description:** optional
3. Leave these settings as follows:
   - **Wildcard redirect URIs:** disabled. Use the exact callback URL only — no trailing slash, no wildcard, no fragment.
   - **Device Flow:** not needed for the hosted gateway (it uses the standard OAuth web flow with a client secret).
4. Click **Register application**.
5. Copy the **Client ID**.
6. Click **Generate a new client secret** and copy it once. GitHub may not display it again.
7. Enable **Expire user access tokens** in the OAuth App settings. This is the safer setting and is required for newly registered apps eventually.
   - Access tokens then last about **8 hours**.
   - The gateway's default session lifetime is also 8 hours (`SESSION_TTL_SECONDS=28800`).
   - Current gateway releases do not refresh expiring GitHub tokens, so reviewers sign in again after expiry. Do not set `SESSION_TTL_SECONDS` longer than the token lifetime.

Store the Client ID and Client Secret only in the gateway's server-side environment variables (`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`). Never commit them or put the client secret in browser code.

## 2. Handle organization OAuth App access restrictions

Many organizations — including newly created organizations — enable **OAuth App access restrictions** by default. Organization members/outside collaborators then see an authorization error such as:

> Although you appear to have the correct authorization credentials, the organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.

A failed sign-in does **not** automatically create a pending request. Complete the request and approval flow:

1. **Member side — request org access from personal settings:**
   1. Authorize the OAuth App for your personal account if it is not already in your authorized apps.
   2. Open personal **Settings → Applications → Authorized OAuth Apps** (`https://github.com/settings/applications`).
   3. Open the app's authorization page.
   4. Under **Organization access**, next to the target organization, click **Request access**.
   5. Confirm with **Request approval from owners**.
2. **Organization owner side — approve the request:**
   1. Open the organization on GitHub → **Settings**.
   2. In **Third-party access**, open **OAuth app policy**.
   3. Find the pending request next to the app, click **Review**, then **Grant access**.
   4. Only organization owners can see and approve requests. If no request appears, confirm it was submitted under the correct organization from personal **Authorized OAuth apps**, and that you are viewing the organization's settings as an owner.

For a different OAuth App, repeat the member request and owner approval using that app's own entry. Disabling OAuth App access restrictions for the organization is possible in organization settings but broadens third-party access and is not recommended.

## 3. Deploy the gateway on Render

The gateway is small and stateless; a low-cost/free web service is sufficient for review traffic, especially with local preview disabled.

### Hosting plan and settings

1. Sign in to the cloud provider's dashboard (Render in this deployment) and choose **New → Web Service** under **Web apps and APIs**.
   - Do **not** create a Static Site (GitHub Pages hosts the docs), a datastore, Redis/Key Value, a background worker, or a cron job.
2. Connect the Tahrir repository. Two routes work:
   - **Public Git repository URL:** paste `https://github.com/your-account/tahrir` if the provider offers a public-repo option. This avoids installing a provider GitHub App.
   - **Provider GitHub App:** if required, grant access to **only the Tahrir repository** (never all repositories), and revoke the app later if it is no longer needed.
3. Configure the service:

| Setting | Value |
| --- | --- |
| Name | e.g. `tahrir-gateway` |
| Repository | your Tahrir repository |
| Branch | `main` |
| Root Directory | blank |
| Runtime / Language | Node (or Bun if offered); the commands invoke Bun explicitly |
| Region | closest to reviewers (for example Frankfurt/EU Central, Virginia/Ohio, or Singapore) |
| Build Command | `bun install --frozen-lockfile && bun run build` (or `bun run --filter '@tahrir/gateway' build`) |
| Start Command | `bun apps/gateway/dist/server.js` |
| Health Check Path | `/healthz` |
| Instance Type | Free is enough for low-volume review traffic: **0.1 CPU / 512 MB RAM** |
| Auto-Deploy | enabled if desired |
| Disk / Persistent Disk | none |
| Pre-deploy / Cron / Background worker | none |

Notes:

- The root `bun run build` also builds the review bundle; that is harmless.
- The root package has no `start` script, so make sure the start command explicitly runs `apps/gateway/dist/server.js`.
- **Do not set `PORT` manually.** Render injects the listening port; the gateway reads `PORT`.
- On the 0.1 CPU / 512 MB free instance, services spin down after inactivity. The first request after idle can take ~30–60 seconds to wake, which can make the first sign-in feel slow. Upgrade to a paid instance if cold starts are undesirable.
- If the health-check field is not visible during creation, add `/healthz` later under **Settings → Health Checks**.

### Environment variables

Add these in the service's **Environment** section (mark secrets as secret):

```bash
NODE_ENV=production
HOST=0.0.0.0

PUBLIC_GATEWAY_URL=https://gateway.example.com
ALLOWED_BOOK_ORIGINS=https://example.com
ALLOWED_REPOS=owner/book
OAUTH_SCOPE=read:user public_repo
COOKIE_SECURE=true
ENABLE_LOCAL_PREVIEW=false

GITHUB_CLIENT_ID=<OAuth App Client ID>
GITHUB_CLIENT_SECRET=<OAuth App Client Secret>
SESSION_SECRET=<stable random secret>
```

Purpose of each variable:

| Variable | Value / purpose |
| --- | --- |
| `NODE_ENV` | `production` requires an HTTPS public URL, secure cookies, and a configured `SESSION_SECRET` of at least 32 characters. |
| `HOST` | `0.0.0.0` so the platform can route traffic to the container. |
| `PORT` | **Leave unset**; the platform injects it. |
| `PUBLIC_GATEWAY_URL` | Exact public HTTPS origin, no trailing slash; must match the OAuth callback (`https://gateway.example.com/auth/callback`). |
| `ALLOWED_BOOK_ORIGINS` | Exact page origin(s) allowed to call the gateway, comma-separated if multiple. No path or trailing slash; e.g. `https://example.com`. |
| `ALLOWED_REPOS` | Comma-separated allowlisted `owner/name` repositories the gateway may edit. Keep minimal. |
| `OAUTH_SCOPE` | `read:user public_repo` for public books; use `read:user repo` only if reviewers need access to private allowlisted repositories. |
| `COOKIE_SECURE` | `true` behind HTTPS. Required for production. |
| `ENABLE_LOCAL_PREVIEW` | `false` on public deployments. Local Quarto execution is localhost-only and refused on public URLs. |
| `GITHUB_CLIENT_ID` | OAuth App Client ID. |
| `GITHUB_CLIENT_SECRET` | OAuth App Client Secret. Server-side secret; never expose to browsers or commit. |
| `SESSION_SECRET` | Stable random string of at least 32 characters used to encrypt session cookies. Generate locally, paste into the secret field, and keep it stable across deploys. Changing it invalidates all reviewer sessions. |
| `SESSION_TTL_SECONDS` | Optional; default `28800` (8 hours). Keep at or below the GitHub token lifetime when token expiry is enabled. |
| `RATE_LIMIT_PER_MINUTE` | Optional; default `20`. Per-login in-memory API rate limit. |
| `FORK_POLL_ATTEMPTS` | Optional; default `5`. |

Generate `SESSION_SECRET` locally without leaving it in shell history if desired:

```bash
openssl rand -base64 32
# or
python3 -c "import secrets, base64; print(base64.b64encode(secrets.token_bytes(32)).decode())"
```

Do not use **Trusted token mode** (`TAHRIR_GITHUB_TOKEN`) on a public gateway. It is loopback-only and refused on non-loopback hosts/public URLs. Do not set `STATIC_DIR` for a gateway-only deployment; GitHub Pages serves the static book.

### Deploy and verify the service

1. Click **Create Web Service** and wait for the build/deploy to finish.
2. Open the provider-assigned URL with `/healthz`, for example:

```bash
curl -sS https://<service>.onrender.com/healthz
```

Expected response with OAuth configured:

```json
{
  "ok": true,
  "name": "tahrir-gateway",
  "oauthConfigured": true,
  "authMode": "oauth",
  "localPreview": false
}
```

If `oauthConfigured` is `false`, check `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` and redeploy. If the request wakes a cold free instance, allow ~30–60 seconds for the first response.

## 4. Add the gateway custom domain

In the worked example, the docs live at `example.com` and the gateway lives at `gateway.example.com`:

1. In the Render service, open **Settings → Custom Domains** and add `gateway.example.com`.
2. Copy the DNS target Render shows (for example `<service>.onrender.com`).
3. Also confirm **Settings → Health Checks** uses `/healthz`.
4. Create the DNS record described below, then return to Render and click **Verify**.
5. Render verifies the domain and issues the HTTPS certificate automatically.

## 5. Configure DNS with Cloudflare

The worked example uses Cloudflare's free DNS service for `example.com`, but the same record types work at any DNS provider. The full Cloudflare process is:

### Step A — Add the domain to Cloudflare

1. Sign in to Cloudflare and choose **Add a site** / **Add domain**.
2. Enter `example.com` and choose the **Free** plan.
3. Cloudflare shows two assigned nameservers (for example `ns1.provider-dns.example` and `ns2.provider-dns.example`).
4. At the domain registrar where `example.com` was purchased, replace the registrar's nameservers with those two Cloudflare nameservers.
5. Wait until Cloudflare shows the zone as **Active** (DNS propagation can take from a few minutes to a few hours).
6. Cloudflare may auto-import existing records. Review them and remove/override any parking, forwarding, or conflicting A/AAAA/CNAME records for `@`, `www`, or `gateway` before adding the records below.

### Step B — Add the gateway record

In Cloudflare → `example.com` → **DNS → Records**, add:

| Field | Value |
| --- | --- |
| Type | `CNAME` |
| Name / Host | `gateway` |
| Target | The exact Render target copied from **Custom Domains** (e.g. `<service>.onrender.com`) |
| Proxy status | **DNS only** (grey cloud, not orange) |
| TTL | Auto |

Save the record. Cloudflare may show a generic warning that proxying enables extra security/performance features; for initial Render custom-domain verification, keep the record **DNS only** so Render can verify the CNAME and issue its own TLS certificate normally.

Then go back to Render → **Custom Domains** → **Verify**. After verification, test:

```bash
dig +short gateway.example.com CNAME
curl -sS https://gateway.example.com/healthz
```

### Step C — Add the GitHub Pages records

Keep the `gateway` CNAME and add records for the documentation domain:

| Type | Name | Target / address | Proxy status |
| --- | --- | --- | --- |
| A | `@` | `185.199.108.153` | DNS only |
| A | `@` | `185.199.109.153` | DNS only |
| A | `@` | `185.199.110.153` | DNS only |
| A | `@` | `185.199.111.153` | DNS only |
| AAAA (optional) | `@` | `2606:50c0:8000::153` | DNS only |
| AAAA (optional) | `@` | `2606:50c0:8001::153` | DNS only |
| AAAA (optional) | `@` | `2606:50c0:8002::153` | DNS only |
| AAAA (optional) | `@` | `2606:50c0:8003::153` | DNS only |
| CNAME (optional) | `www` | `<owner>.github.io` | DNS only |

Use **DNS only** for these as well; GitHub Pages can provision its certificate with them. The apex uses A/AAAA records rather than a CNAME, so no CNAME flattening is needed.

### Step D — Verify propagation and service TLS

```bash
dig +short example.com A
dig +short example.com AAAA
dig +short www.example.com CNAME
dig +short gateway.example.com CNAME
curl -sS https://gateway.example.com/healthz
```

Render issues TLS for `gateway.example.com` after CNAME verification. GitHub Pages checks the apex DNS records from section 6 and then provisions TLS for `example.com`.

### Optional: Cloudflare orange-cloud proxy later

The initial, recommended setup keeps all records **DNS only** (grey cloud), which avoids proxy/cache quirks for OAuth, cookies, and API routes. If you later want Cloudflare's proxy:

1. Change only the relevant record's proxy status to **Proxied** (orange cloud).
2. In Cloudflare **SSL/TLS → Overview**, set encryption mode to **Full (strict)** so Cloudflare validates Render's/GitHub's origin certificate.
3. Keep `/auth/*`, `/api/*`, and `/healthz` uncached, and retest sign-in/PR creation after the change. If you see OAuth/session issues, switch the gateway record back to **DNS only**; proxying is not required for Tahrir.

## 6. Configure GitHub Pages

After the apex A/AAAA records from the Cloudflare example are saved:

1. In the book repository, open **Settings → Pages**.
2. Under **Custom domain**, enter `example.com` and click **Save**.
3. Wait for GitHub's DNS check to pass.
4. GitHub provisions the TLS certificate; this commonly takes 15–60 minutes. **Enforce HTTPS** may remain disabled until the certificate is approved.
5. Once available, enable **Enforce HTTPS**. It can also be set through the API after the certificate is approved:

```bash
gh api -X PUT repos/OWNER/REPO/pages -F https_enforced=true
```

Verify DNS and HTTPS:

```bash
dig +short example.com A
curl -sS -I https://example.com/ | head
curl -sS -I https://www.example.com/ | head
```

`www.example.com` should redirect to the apex domain. Confirm the static book and tutorials are reachable at their expected paths, for example `https://example.com/stable/book/` and `https://example.com/stable/tutorials/`.

## 7. Wire the review loaders

In the book and tutorials source, point Tahrir at the gateway URL. For a Quarto site the loader is usually an `include-after-body` HTML file such as `review-loader.html`:

```html
<script>
  window.TahrirReviewConfig = {
    projectId: "your-project-id",
    title: "Review: Your Book",
    manifestUrl: "review/manifest.json",
    gatewayUrl: "https://gateway.example.com"
  };
</script>
<script src="review/tahrir-review.js" onerror="window.__tahrirReviewMissing = true;"></script>
```

- Apply the same `gatewayUrl` to both the book and tutorials loaders if both are published.
- Omit `previewEndpoint` on public deployments; local preview code execution is not part of the public flow.
- Make sure `.gitignore` does not exclude the loader/banner HTML files (some Quarto tutorial `.gitignore` files ignore `*.html`; explicitly unignore `review-loader.html` and `review-banner.html`).
- Keep the generated `review/` artifacts (`manifest.json`, qmd copies, `.ipynb` previews, `tahrir-review.js`, third-party notices) in the built site.
- The manifest records the repository/default branch and the source branch or release. The review window displays that branch/release; PR submission is blocked from a non-default branch or a release page until the reviewer switches to the default branch.
- If you publish review UI only on dev/PR builds and hide it on release builds, gate the loader/artifact installation in CI by ref type (for example `github.ref_type == 'tag'` for releases vs branch pushes for dev).

Example CI checks before publishing:

```bash
curl -sS https://gateway.example.com/healthz
curl -sS -i -X OPTIONS https://gateway.example.com/auth/session \
  -H 'Origin: https://example.com' \
  -H 'Access-Control-Request-Method: GET' \
  -H 'Access-Control-Request-Headers: content-type'
curl -sS -i https://gateway.example.com/auth/session \
  -H 'Origin: https://example.com'
```

The preflight should allow the docs origin with credentials; `/auth/session` should return JSON (unauthenticated until sign-in).

## 8. Verify end to end

After CI deploys the dev/site artifacts:

1. Hard-refresh a dev book page, e.g. `https://example.com/dev/book/index.html`.
2. Click **Review**; the window should load the chapter qmd and read-only ipynb preview, and show the source branch/release.
3. Click **Sign in with GitHub**; authorize the OAuth App.
   - If the organization has OAuth App access restrictions, complete the request/approval flow from step 2 and retry.
4. In the review window, make a small edit, confirm the preview/status updates, and click **Create PR**.
5. Review the submission preview dialog, confirm it, and verify the draft PR appears in the target repository.
6. Test a second edit → **Update PR #n** (pushes another commit to the same branch).
7. Test **Submit as issue** for a static/no-gateway fallback; also test a highlighted-text issue when source text is selected.
8. Repeat on the tutorials site (tutorials use a separate manifest/project id but the same gateway).
9. Check the gateway `/healthz`, Render logs, and that the PR branch was created from the latest base branch and contains the edited `.qmd`.
10. Review-window behavior to expect: the source branch/release is displayed; PR creation from a non-default branch or release asks the reviewer to switch to the default branch. Fork-based reviewers automatically get a fork synced with upstream before the PR branch is created; conflicting edits against the latest base branch produce an error instead of overwriting newer changes.

## 9. Operations and security

- **No secrets in source:** keep `GITHUB_CLIENT_SECRET` and `SESSION_SECRET` only in the hosting provider's secret environment variables. Never commit tokens, client secrets, session secrets, or personal account details to the repository or post them in issues/chat.
- **Rotate OAuth client secret:** generate a new secret in GitHub, update the gateway environment, and redeploy. The old secret stops working immediately.
- **Rotate `SESSION_SECRET`:** setting a new value invalidates all existing reviewer sessions (they must sign in again). Keep it stable otherwise.
- **Expiring GitHub tokens:** with token expiry enabled, reviewers re-authenticate after ~8 hours. Keep `SESSION_TTL_SECONDS` at or below that unless the gateway is updated for refresh-token support.
- **OAuth App access restrictions:** keep the OAuth App approved for the organization; remove approval if no longer used. Announce any OAuth App name/callback changes to reviewers.
- **Provider auto-deploy:** keep the Render service connected to the Tahrir `main` branch (or a reviewed release tag/commit) so gateway fixes deploy automatically. Pin the Tahrir commit in book CI reusable actions for reproducible preview builds.
- **No persistence:** the gateway stores no database, sessions, or drafts. Reviewer drafts remain in browser IndexedDB; the GitHub token is only in the encrypted `HttpOnly` cookie.
- **Rate limits:** in-memory per-login limits are per process. A single instance on the 0.1 CPU plan is appropriate; multiple replicas would need shared limiting.
- **Public preview safety:** keep `ENABLE_LOCAL_PREVIEW=false` and use prebuilt static CI ipynb previews. Local Quarto is localhost-only and requires a trusted local machine/container.
- **Monitoring:** set the Render health check to `/healthz` and check it after deploys and DNS/TLS changes. Free instances may cold-start slowly.

## Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| `healthz` shows `oauthConfigured: false` or `authMode: "none"` | `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` missing or service not redeployed after editing env vars. Add/verify them in the hosting dashboard and redeploy. |
| Sign-in redirects back with `redirect_uri` mismatch | OAuth App callback must be exactly `https://gateway.example.com/auth/callback`; no trailing slash, wildcard, or different scheme/host. Update the OAuth App and ensure `PUBLIC_GATEWAY_URL` matches. |
| GitHub shows “organization has enabled OAuth App access restrictions” | Organization restrictions block unapproved OAuth apps. Request access from personal **Settings → Applications → Authorized OAuth Apps → app → Organization access → Request access → Request approval from owners**, then an organization owner approves it under **Organization Settings → Third-party access → OAuth app policy → Review → Grant access**. A failed sign-in alone does not create a request. |
| “I don't see a pending request” in organization settings | The request was not submitted yet, was submitted under a different organization/account, or you are not viewing as an organization owner. Complete the personal authorized-app request first; only owners see the OAuth app policy approvals. |
| Login succeeds but API/PR calls appear unauthenticated or cookies are missing | Cross-site docs/gateway domains. Use a shared custom domain (`example.com` + `gateway.example.com`) or same-origin reverse proxy. Also check `ALLOWED_BOOK_ORIGINS` is the exact docs origin with no path/trailing slash. |
| `ALLOWED_BOOK_ORIGINS` rejected / CORS preflight fails | Origins are compared exactly. Include scheme and host only, no path; comma-separate multiple origins; redeploy after changing. |
| Render custom domain verification fails | Confirm the `gateway` CNAME targets Render's exact `<service>.onrender.com` hostname, Cloudflare proxy is **DNS only** (grey cloud), DNS has propagated, then click **Verify** again. |
| `https://gateway.example.com` shows certificate warning right after DNS | Render may still be issuing TLS. Wait a few minutes and retry; keep the record DNS-only during verification. |
| GitHub Pages DNS check passes but Enforce HTTPS is unavailable | Wait for GitHub's certificate provisioning (often 15–60 minutes). Retry enabling Enforce HTTPS afterward. |
| First sign-in or health check is very slow after idle | Render free instance (0.1 CPU / 512 MB) spins down. First request cold-starts in ~30–60 seconds. Upgrade to a paid instance to avoid cold starts. |
| Render deploy fails on start command | Use start command `bun apps/gateway/dist/server.js`; the root package has no `start` script. Build with `bun install --frozen-lockfile && bun run build` (or build the `@tahrir/gateway` package directly). Do not set `PORT`; the platform injects it. |
| Gateway refuses to start with `HOST`/token/preview errors | On public deployments use `NODE_ENV=production`, `HOST=0.0.0.0`, HTTPS `PUBLIC_GATEWAY_URL`, `COOKIE_SECURE=true`, `ENABLE_LOCAL_PREVIEW=false`, and OAuth credentials. Trusted token mode and Local Quarto are loopback-only by design. |
| Sign-in works, then user is signed out after ~8 hours | `Expire user access tokens` is enabled; access tokens last ~8 hours and current gateway does not refresh them. Sign in again. Do not set `SESSION_TTL_SECONDS` beyond the token lifetime. |
| Review button missing on a page | Check the loader is included in the rendered page, `review/manifest.json` and `review/tahrir-review.js` exist in the deployed output, and review UI was not stripped for a release build. Check `manifestUrl` resolves on the same origin as the book page. |
| PR creation blocked asking to switch branches | The page manifest recorded a non-default source branch or a release. Switch to the default branch/dev build and retry from that page. |
| PR would conflict with newer changes | Tahrir merges reviewer edits with the latest base-branch content and reports conflicts instead of overwriting upstream edits. Refresh/pull the latest chapter content, reapply the edit, and retry. |
| Fork-based PR creation fails | The reviewer needed a fork and `public_repo` (public) or `repo` (private) scope; for private repos use `OAUTH_SCOPE=read:user repo` if appropriate. Tahrir syncs forks with upstream before branching; resolve existing fork conflicts on GitHub and retry. |
