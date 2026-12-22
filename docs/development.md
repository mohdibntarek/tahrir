# Development

## Prerequisites

- Bun 1.3 or newer (this workspace pins `bun@1.3.11`). In some environments Bun is at `~/.bun/bin/bun`:
  ```bash
  export PATH="$HOME/.bun/bin:$PATH"
  ```
- Git for repository/CI tooling and `local:review`.
- Quarto on `PATH` for building demo previews and local preview rendering.
- Python 3 with the hashed demo lock (`python3 -m pip install --require-hashes -r requirements-demo.txt`; regenerate with `uv pip compile requirements-demo.in --generate-hashes --python-version 3.12 -o requirements-demo.txt`; use your own book's runtime for other books).
- Google Chrome/Chromium at `/usr/bin/google-chrome`, or set `CHROME_PATH`, for the browser E2E smoke test. If Chrome is not installed, run `./node_modules/.bin/playwright-core install chromium` to fetch the Playwright-pinned Chromium.

## Setup and scripts

```bash
bun install
bun run test        # Vitest unit, DOM, storage, gateway tests
bun run typecheck   # strict TypeScript for review + gateway
bun run build       # build browser bundle + gateway
bun run demo:build  # render demo book + review previews
bun run demo:serve  # cross-platform local gateway + static demo on http://localhost:8787
bun run e2e         # real-browser smoke test (starts its own gateway/static server)
bun run docs:build  # build docs into .docs-site (default root base path; use DOCS_BASE_PATH for project Pages)
bun run docs:serve  # rebuild and preview docs at http://localhost:4173 (base path '')
bun run docs:publish # clean-tree, lease-checked publish to the gh-pages branch
```

Individual workspace scripts can be run with `bun run --filter '@tahrir/review' <script>` or `bun run --filter '@tahrir/gateway' <script>`. Run Vite/Vitest from the repository root or workspace directory as configured.

`demo:serve` uses `scripts/demo-serve.mjs` so the same command works on POSIX shells and Windows. It sets `STATIC_DIR`, `PUBLIC_GATEWAY_URL`, `ALLOWED_BOOK_ORIGINS` and `ENABLE_LOCAL_PREVIEW=true` on loopback without overriding the gateway's secure-cookie inference; Local Quarto still requires signing in with configured OAuth/token credentials. The demo uses the same-origin gateway by default; add `?tahrir_manual=1` to force pure manual handoff.

## Source layout

```text
packages/review/        Embeddable browser library + Web Component
  src/component.ts      Custom element wrapper mounting the Vue app into Shadow DOM
  src/ReviewWindow.vue  Vue single-file component: review UI, state, sync, previews, submissions
  src/qmd-highlight.ts  qmd Markdown/fenced-code syntax highlighting
  src/fuzzy.ts          qmd block parser + fuzzy cell→qmd matching
  src/ipynb.ts          Read-only ipynb rendering, sanitization and TeX-to-MathML
  src/markdown-preview.ts Markdown-only preview updates without executing code
  src/storage.ts        IndexedDB drafts
  src/handoff.ts        GitHub issue URLs, edit URLs, diffs and review payloads
  src/gateway.ts        Browser gateway client (session, CSRF, submissions, popup login)
  src/styles.ts         Shadow DOM styles (responsive, forced-colors, reduced-motion)
  src/types.ts          Public configuration, manifest, draft, notebook and Vue API types
  src/index.ts          Public package exports and auto-mount bootstrapping
  src/shims-vue.d.ts    TypeScript shim for .vue imports
  test/                 Vitest suites for fuzzy matching, markdown preview, ipynb, storage, handoff, component
apps/gateway/           Stateless Hono gateway
  src/app.ts            Routes, OAuth, CSRF/origin checks, allowlists, preview endpoint
  src/github.ts         GitHub REST operations: fork, branch, commit, PR, issue
  src/crypto.ts         AES-256-GCM cookie sealing and tokens
  src/config.ts         Environment configuration loading
  src/preview.ts        Trusted local Quarto preview renderer
  src/server.ts         HTTP entry point and optional static file server
  test/app.test.ts      OAuth, gateway, submission and security tests with mocked GitHub
examples/book/          Quarto demo book fixture (welcome, walkthrough, analysis, math)
examples/github/        Example workflow for preview publishing
actions/ci-plan/                Composite action: docs-only CI routing
actions/review-preview/         Composite action: build book + review artifacts (no-execute default)
scripts/ci-plan.mjs                 Docs-only CI change classifier
scripts/build-review-previews.mjs  Static preview builder for any Quarto book
scripts/local-review.mjs           Localhost clone/build/book+gateway server setup
scripts/build-docs.mjs             Markdown docs site generator + link/anchor validation
scripts/docs.css                   Docs site styles
scripts/serve-docs.mjs             Local docs preview server (rebuilds with basePath '')
scripts/publish-docs.mjs           Lease-checked gh-pages publisher (clean tree, preserves CNAME)
scripts/demo-serve.mjs             Cross-platform local demo server launcher
tests/e2e/demo.mjs      Headless Chrome demo smoke test
tests/unit/             Vitest tests for repository tooling scripts and docs generator
.github/workflows/ci.yml  Typecheck, tests, docs build, build, demo build and browser E2E in CI
docs/                   User, embedding, gateway, GitHub and development documentation
CHANGELOG.md            Release history
THIRD_PARTY_NOTICES     Bundled third-party dependency notices
```

## Testing approach

- **Unit and DOM tests** use Vitest with `@vitejs/plugin-vue`, jsdom and `fake-indexeddb`. They cover fuzzy matching, block parsing, notebook rendering and sanitization, math rendering, IndexedDB storage, handoff payloads, component behavior, gateway behavior, scripts and documentation builds.
- **Gateway tests** inject a mock `fetch` and fake sleep/timers so OAuth and GitHub flows run without live credentials or network access. Live GitHub OAuth and real PR creation are not exercised by automated tests.
- **E2E** starts the built gateway on a test port with the static demo book, launches local Chrome through Playwright Core and checks opening/closing, read-only preview, syntax highlighting, click-to-source, local stale drafts, reload persistence, `Ctrl+S` markdown-only preview refresh, unified and highlighted-text issue submission previews/cancel, chapter switching, section hash navigation and the math page. It writes a screenshot to `examples/book/_book/review-window.png`.
- **CI routing** in `.github/workflows/ci.yml` runs `actions/ci-plan` to classify changed files. Docs-only PRs skip the **Code CI** job while the lightweight **docs** job (docs build + docs tests) and the **Quarto book build** job still run; configure docs-only patterns in `.github/tahrir.yml` or `_quarto.yml` as documented in [GitHub integration](github.md#ci-routing-for-docs-only-prs).
- Keep new UI behavior covered by component tests; new gateway routes or security checks belong in `apps/gateway/test/app.test.ts`.

## Manual demo checks

After `bun run demo:build && bun run demo:serve`:

1. Open `http://localhost:8787/chapter.html` and click **Review**.
2. Edit source and confirm the yellow **Preview stale.** banner and stale editor info.
3. Press `Ctrl+S` / `⌘+S` and confirm the green **Preview up to date** banner and refreshed preview.
4. Click preview prose and confirm the matching qmd block is selected in the editor.
5. Open `math.html` and confirm inline/display equations render and clicking an equation selects its TeX source.
6. Reload and confirm the draft returns; use the footer **More ▾** split control to discard it (or pull a cached PR).
7. Check `?tahrir_manual=1` shows the unified **Submit as issue** fallback without gateway calls.
8. With OAuth credentials configured, sign in and exercise **Create PR**, **Submit as issue** and **Submit an issue about highlighted text** against a test repository.

## Release and docs publishing

1. Update package versions (`package.json`, `packages/review/package.json`, `apps/gateway/package.json`), `CHANGELOG.md`, and the pinned Tahrir action commit SHAs in `examples/github/review-book.yml` and `docs/github.md`.
2. Run `bun run typecheck`, `bun run test`, `bun run build`, `bun run demo:build`, `bun run e2e` and `DOCS_BASE_PATH=/<repo> bun run docs:build`.
   Also run `bun audit` and resolve any advisories before tagging; it must report no vulnerabilities.
3. Commit on `main`, then run `bun run docs:publish` from a clean working tree. The publisher requires Git identity config, verifies the remote branch SHA with `--force-with-lease`, preserves a `CNAME` from the existing `gh-pages` branch, and refuses dirty trees or non-GitHub origins.
   - `DOCS_BASE_PATH` overrides the generated base path (for example `/tahrir`).
   - Without an override, project sites use `/<repo>`; if the existing `gh-pages` branch has a `CNAME`, or the repository is `<owner>.github.io`, the publisher defaults to the site root (`''`) so custom-domain/root-site links work.
   - `docs:build` by default uses the root base path for local preview; `docs:serve` always rebuilds with base path `''`.
4. Create the matching release tag (for `0.1.0`, `git tag v0.1.0 && git push origin v0.1.0`) and GitHub release after CI/Pages verification.

## Troubleshooting

- **`quarto render --to ipynb` errors inside a book** — the builder and local preview render an isolated standalone copy with the book directory on Pandoc's resource path. Relative figures resolve, but project includes, shortcodes and other relative data paths may not; see [Embedding](embedding.md#preview-generation-limitation).
- **Preview stale after reload** — opening the window immediately refreshes a restored stale draft; Markdown-only edits rebuild locally, while changed code cells show **Code not executed in this preview** unless signed in and **Local Quarto** is selected on localhost.
- **`--no-execute` refuses a project** — the book declares Quarto `pre-render`/`post-render` hooks, filters, or `_extensions`. Remove them or explicitly pass `--allow-project-hooks` only for trusted books (the ambient environment cannot enable this).
- **E2E cannot find Chrome** — install Chrome or set `CHROME_PATH`.
- **Gateway starts in manual-only mode** — `GITHUB_CLIENT_ID` or `GITHUB_CLIENT_SECRET` is missing, or `ALLOWED_REPOS` is empty so submissions are rejected. Check `/healthz`.
- **OAuth callback fails** — `PUBLIC_GATEWAY_URL` must match the registered callback URL, and `return_to` must be in `ALLOWED_BOOK_ORIGINS`.
- **Sessions invalidate on restart** — set a stable `SESSION_SECRET` of at least 32 characters (`NODE_ENV=production` requires it; shorter configured values fail startup).
- **Local review sign-in** — `local:review` strips GitHub auth env vars by default and never auto-reads `gh auth token`; export `TAHRIR_GITHUB_TOKEN` or OAuth credentials and pass `--local-auth`. The book and gateway use separate loopback ports (`--port`, `--gateway-port`); the book is served with scripts removed and a nonce-based CSP.
- **Stale browser bundle** — run `bun run build` / `bun run demo:build`; `review/` files are served with `no-cache`, but hard-refresh if a cached page remains.
