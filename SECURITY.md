# Security policy

## Reporting a vulnerability

Please do not open public issues for security vulnerabilities. Use GitHub's
private vulnerability reporting for `mohdibntarek/tahrir`:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Include reproduction steps, affected versions/commits, and any relevant
   configuration or logs. Do not include real GitHub tokens, OAuth secrets,
   session secrets, or private book content.

You can expect an initial acknowledgement within a few days. Please allow time
for a fix and coordinated disclosure before publishing details.

## Supported versions

Tahrir is pre-1.0. Security fixes land on the `main` branch and go out in the
next release. Only the latest tagged release (currently `v0.1.1`) and `main`
receive fixes; older tags do not.

## Deployment security notes

- Keep `ENABLE_LOCAL_PREVIEW=false` on public or multi-tenant gateways.
  Local Quarto preview is localhost-only and the gateway refuses to enable it
  on a non-loopback host.
- Prefer OAuth sign-in for public deployments. Token sign-in mode is strictly
  loopback-only and is refused on non-loopback hosts or public URLs.
- Use HTTPS, a stable `SESSION_SECRET` of at least 32 characters, strict
  `ALLOWED_BOOK_ORIGINS`, and a minimal `ALLOWED_REPOS` allowlist.
- Local preview (`ENABLE_LOCAL_PREVIEW=true`) executes book code as the gateway
  user with filesystem/network access; only review trusted books locally and
  prefer a disposable container/VM for stronger isolation. Local review strips
  book scripts/CSP-isolates the page by default and requires `--local-auth` to
  pass GitHub credentials.
- Report vulnerabilities in dependencies through private reporting as well so
  they can be triaged and patched promptly.
