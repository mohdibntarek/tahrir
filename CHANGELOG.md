# Changelog

All notable changes to Tahrir are documented here. Versions follow [Semantic Versioning](https://semver.org/).

## [0.1.2] - 2026-12-22

### Added

- The review window displays the source branch or release and blocks PR creation/updates from non-default branches or releases until the reviewer switches to the default branch.
- Tahrir syncs forks with upstream and merges reviewer edits with the latest base-branch content before opening or updating a PR, reporting merge conflicts instead of overwriting newer changes.

### Changed

- Increased the desktop review window outer margin slightly.
- Review manifests record the source branch or release used to build the artifacts.

### Fixed

- Preserved TeX math before Markdown rendering so ipynb previews render matrices, row-break backslashes, and standalone `=` lines correctly.

## [0.1.1] - 2026-12-22

### Fixed

- Isolated `--to ipynb` chapter previews resolve relative figure and media paths from the book directory, so books with a `figures/` tree render previews correctly.
- The preview builder uses Bun through its shebang.

## [0.1.0] - 2026-12-22

### Added

- Embeddable Vue 3 Shadow DOM review window and floating **Review** button for Quarto books.
- Read-only sanitized `.ipynb` preview with MathML rendering, syntax-highlighted `.qmd` editor, click-to-source matching, section hash sync, and local IndexedDB drafts.
- Two preview code execution modes: **No code execution** (default) and localhost-only **Local Quarto**.
- Editable submission previews for draft pull requests, PR updates, stacked PRs, issues, highlighted-text issues and manual GitHub issue handoff.
- Stateless Bun/Hono gateway with GitHub OAuth and trusted localhost token sign-in, encrypted HttpOnly sessions, CSRF/origin enforcement, rate/body limits and allowlists.
- Cross-platform `local:review` setup with isolated loopback book/gateway origins and no-execute-by-default Quarto builds.
- Reusable `review-preview` and `ci-plan` GitHub Actions, static docs site generator with link/anchor validation, and `gh-pages` publisher.
- User and developer documentation at <https://mohdibntarek.github.io/tahrir/>, MIT license, third-party notices and security/contribution policies.

### Security

- Isolated local review: stripped existing book scripts, added per-run nonce CSP, separated loopback book/gateway origins, and added explicit `--local-auth` (auth env vars are stripped by default; no automatic `gh auth token`).
- Hardened manifest/config validation: same-origin manifest URLs, strict safe relative paths/URLs, shell-safe local-review commands, string/type checks, and per-project IndexedDB draft databases with key integrity, caps and pruning.
- Hardened gateway: auth/rate checks run before body reads, streaming byte-limited JSON parsing, fail-closed loopback socket checks, stricter Host/proxy-header validation, required same-site token login, OAuth callback rate limiting and single-use state replay protection, server-side redirect rejection/timeouts, best-effort logout token revocation, CSP/nonce OAuth completion pages, and fail-fast config validation (production HTTPS/secure cookies, URL origins, booleans).
- Anti-clickjacking: gateway responses send `X-Frame-Options: DENY` and `frame-ancestors 'none'`; static book pages allow same-origin framing only.
- Improved local preview hardening: isolated HOME/XDG/Jupyter/TMP directories, stripped secret env, hard kill deadline and byte/file limits, while documenting same-UID execution risk and Windows cleanup differences.
- Hardened preview builder/tooling: ambient `TAHRIR_ALLOW_PROJECT_HOOKS` removed, `_extensions` refusal under `--no-execute`, atomic review artifact swaps, rendered-HTML verification, mandatory third-party notices (including transitive deps), CI routing config protected from self-approval, pinned Quarto/Python/Chromium dependencies, and hardened docs publish base-path/CNAME/force-with-lease handling.
- Hardened client previews: whitelisted cell types, stripped track/background media attributes, rejected credential-bearing links, tied local preview endpoint to the gateway origin, and a second sanitization pass before preview markup is re-inserted.
- Sanitized preview HTML with data attributes/classes/ids stripped and hardened media/link handling.
- `/api/preview` requires a signed-in session, present allowed `Origin`, CSRF token and loopback request; reverse-proxy forwarding headers are rejected.
- Path containment, symlink rejection and strict Git ref validation in preview builders and local setup.
- No automatic GitHub CLI token loading in `local:review`; session secrets are validated or randomly generated per process.
- Disabled production source maps in review artifacts.
- Dependency advisories resolved: `zod` 4.x, `@hono/node-server` 2.x and `vitest` 4.x; `happy-dom` removed. `bun audit` reports no vulnerabilities.

### Accessibility & UX

- Strengthened modal focus/inert handling (window, FAB and page background), menu semantics with focusable `aria-disabled` items and Tab closing, keyboard mobile tab focus management, per-field validation errors, disabled/busy submission controls, blocked-popup fallback link, preview focus preservation on refresh, forced-colors focus indicators, diff highlighting, and quieter/durable draft saving.
- Links that open a new tab announce it to assistive technology.
- Fixed mobile preview-to-source navigation and made local-review docs/quick-start guidance clearer.
- Docs site: dark color scheme, forced-colors styles, larger sidebar text, and descriptive badge alt text.
- Audited accessibility improvements: focus trapping/inert backgrounds, keyboard preview cell activation, mobile pane tabs, ARIA menus/validation, contrast, forced-colors and reduced-motion support.

### Fixed

- Fonts and other static files are served with correct MIME types (`.woff`, `.ttf`, `.otf`, `.webp`, `.txt`).
- Fixed chapter-switch/draft races, async preview/pull response invalidation, request timeouts/cancellation, and cleanup when the custom element disconnects.
- Documentation accuracy for static previews, local setup, environment variables, setup prerequisites, token mode, HOST, preview, API response/limits, release/publishing, and GitHub integration. Complete third-party notices and a repaired heading outline in the GitHub integration guide.
- `serve-docs` handles directory URLs and is hardened.
