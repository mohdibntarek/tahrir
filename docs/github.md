# GitHub integration

Tahrir supports GitHub in three complementary ways:

1. **Gateway login and automatic review PRs/issues** — reviewers sign in with GitHub and create, update or stack pull requests or submit issues from the review window.
2. **Zero-service handoff + Actions** — a static book opens a prefilled GitHub issue; maintainers apply accepted suggestions manually from the issue, and GitHub Actions can render and publish read-only review previews.
3. **GitHub Actions preview publishing** — a reusable action renders the Quarto book and its read-only review artifacts in CI without executing code by default.

The gateway remains stateless and never stores drafts. **Submit as issue** falls back to the prefilled GitHub issue form when login is unavailable, so the issue path stays available alongside automatic PRs.

**Quick links:** [Localhost clone setup](#localhost-clone-setup-opt-in) · [OAuth gateway](#gateway-login-and-automatic-prs) · [Token mode](#trusted-token-mode-local-single-user) · [CI routing](#ci-routing-for-docs-only-prs) · [Preview-publishing Actions](#github-actions-preview-publishing)

## Localhost clone setup (opt-in)

For a fully local review of a public repository on **Windows, macOS or Linux**, install Bun 1.3+, Quarto and Git (no Node.js, npm or Docker required). Install the runtime used by the book (for example Python 3 + `python3 -m pip install -r requirements-demo.txt` for the demo book) before opting into code execution. Clone Tahrir first and install its dependencies, then run from the Tahrir repository root in PowerShell, Windows Terminal/CMD or a Unix shell:

```bash
git clone --depth 1 https://github.com/mohdibntarek/tahrir.git
cd tahrir
bun install
bun run local:review -- --repo owner/name [--folder path/to/book]
```

In-window GitHub sign-in is opt-in and disabled by default: export `TAHRIR_GITHUB_TOKEN` or GitHub OAuth credentials and pass `--local-auth`; manual issue handoff works without it. Only use `--local-auth` with books you trust. The local book server strips all existing scripts from built HTML, injects only the nonce-tagged Tahrir bundle, and enforces a strict CSP (scripts require the per-run nonce; connections are limited to the book and gateway loopback origins). Still, only review repositories you trust, especially with `--local-execution`.

The command shallow-clones (or updates with a shallow fetch, verifying the cached clone's origin matches) the repository into `~/.cache/tahrir/`, builds the Quarto book and review artifacts, injects the standalone `/review/tahrir-review.js` bundle into the built HTML, and serves the book on `http://localhost:8787` with the gateway on a separate loopback origin, `http://localhost:8788` (override with `--gateway-port`). **Local code execution is off by default**: the book is built with `quarto render --no-execute`, previews render locally in the browser without executing code blocks, and the default code execution mode is **No code execution**. The builder refuses `--no-execute` when the Quarto project declares `pre-render`/`post-render` hooks, filters, or an `_extensions` directory unless `--allow-project-hooks` is passed—only allow those for books you trust. Passing `--local-execution` explicitly opts in to running code blocks locally (install the book's Python/R/Julia runtime if needed); **Local Quarto** then appears in the code execution mode selector, still not selected by default and still requiring signed-in `--local-auth` access. Public/static deployments do not need this script or any local dependency: the published page only loads the self-contained browser bundle and talks to the gateway over HTTPS. **Local Quarto only works in this localhost setup** where Quarto runs on the gateway machine; it never runs in the browser and is not available on public/static deployments.

`local:review` options and environment fallbacks:

| Option | Env fallback | Description |
| --- | --- | --- |
| `--repo owner/name` | `GITHUB_REPOSITORY` | Required public GitHub repository to clone. |
| `--folder path` | — | Optional book subdirectory; otherwise a single Quarto book is auto-detected (pass `--folder` when multiple exist). Only safe relative paths without shell/URL special characters are accepted. |
| `--branch name` | `TAHRIR_BRANCH` | Branch to clone (default `main`); validated as a Git ref. |
| `--port n` | — | Book origin port (default `8787`; 1–65534). |
| `--gateway-port n` | — | Gateway port (default `port + 1`; must differ from `--port`). |
| `--repo-dir path` | — | Cache/clone directory (default `~/.cache/tahrir/<owner-name>`); existing clones must match `--repo`. |
| `--local-execution` | `TAHRIR_LOCAL_EXECUTION=true` | Allow Quarto code-block execution and enable the Local Quarto endpoint (localhost only). |
| `--local-auth` | `TAHRIR_LOCAL_AUTH=true` | Pass ambient GitHub token/OAuth env vars to the local gateway for in-window sign-in. |
| `--no-build` | — | Reuse existing HTML/review artifacts; the manifest must match repo/branch/folder and assets. |
| `--no-open` | — | Do not open the browser automatically. |

## Gateway login and automatic PRs

### OAuth App mode (multi-user)

Register a GitHub OAuth App with callback URL `${PUBLIC_GATEWAY_URL}/auth/callback`, then configure:

```bash
export GITHUB_CLIENT_ID="..."
export GITHUB_CLIENT_SECRET="..."
export SESSION_SECRET="$(openssl rand -base64 32)"
export PUBLIC_GATEWAY_URL="http://localhost:8787"
export ALLOWED_BOOK_ORIGINS="http://localhost:8787"
export ALLOWED_REPOS="your-org/your-book"
export TAHRIR_REPO="your-org/your-book"
export COOKIE_SECURE=false   # true behind HTTPS
export OAUTH_SCOPE="read:user public_repo"
```

When the book page points at this gateway, **Sign in with GitHub** opens the OAuth popup. The GitHub token is exchanged server-side and kept only in an encrypted `HttpOnly` cookie. The window offers **Create PR**, **Submit as issue** and **Submit an issue about highlighted text** (enabled when qmd source text is selected). Once a PR is cached, **Update PR #n** appears, the PR dropdown adds **Open new PR** and **New stacked PR** (upstream-placement PRs only), and **Pull PR #n** becomes the default action of the footer **More** split control alongside **Discard draft**.

Reviewers with write access push review branches to the upstream repository. Reviewers without write access get a fork automatically, can also click a dedicated **Create fork** button (or open an existing fork link), push the branch there and open a fork-based PR; stacked PRs are shown behind the arrow menu with an explanation of the upstream-write requirement and alternatives. Submission errors are displayed in the preview dialog and footer with scope guidance (`public_repo` for public repositories, `repo` for private repositories) and fork-policy/manual fallback instructions. File paths are limited to safe `.qmd` paths and branches must match `review/<login>/...`.

See [Running the gateway](gateway.md) for the full environment reference, HTTP API and security model.

### Trusted token mode (local / single-user)

If you do not want to register an OAuth App for a trusted local or self-hosted instance, set a server-side GitHub token instead:

```bash
export TAHRIR_GITHUB_TOKEN="$(gh auth token)"
# leave GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET unset
```

The gateway's `/auth/login` then signs the popup in as the token owner without an OAuth redirect. `/healthz` reports `authMode: "token"`. The token still stays server-side inside the encrypted session cookie and is never sent to the browser. Token sign-in is strictly loopback-only: the server refuses token-only mode on a non-loopback host or public URL (there is no unsafe override), `/auth/login` requires a loopback request and same-site navigation, and `scripts/local-review.mjs` strips auth env vars unless `--local-auth` is passed and never reads `gh auth token` automatically.

> **Security:** anyone who can reach a gateway in token mode can act as the token owner. Use it only on a trusted local/self-hosted deployment, never on a public or multi-tenant gateway. Prefer OAuth for shared deployments.

## Repository metadata in the manifest

The preview builder records the target repository in `review/manifest.json`. Resolution order:

```text
--repo owner/name
TAHRIR_REPO
GITHUB_REPOSITORY        # set automatically in GitHub Actions
git remote origin         # local checkout fallback
```

The book folder is detected automatically from the local git checkout: if the Quarto book lives in `docs/book` inside the repository, manifest `qmdPath` entries are prefixed with `docs/book`. Override with `--repo-prefix` / `TAHRIR_REPO_PREFIX` or the `repo-prefix` action input when needed. For example, this repository's demo book lives in `examples/book`, so submissions edit `examples/book/chapter.qmd` in `mohdibntarek/tahrir`.

The default branch is resolved from `--branch`, then `TAHRIR_BRANCH`, then the pull-request base branch (`GITHUB_BASE_REF`), then `repository.default_branch` in the GitHub event payload, and finally `main`; branch names are validated as safe Git refs. The manifest is used for prefilled issue links and gateway submissions.

## CI routing for docs-only PRs

By default, docs-only pull requests skip the full code CI job while the lightweight **docs build/test** job and the **Quarto book build** job still run. Configure which changed paths are considered docs-only in standard places:

- In `_quarto.yml` for a Quarto book repo:
  ```yaml
  tahrir:
    ci:
      docs-only:
        - docs/**
        - README.md
        - CHANGELOG.md
        - LICENSE
        - "**/*.md"
  ```
- Or in `.github/tahrir.yml` (or `.github/tahrir.yaml` / `.github/tahrir.json`) for repositories without a root `_quarto.yml`:
  ```yaml
  ci:
    docs-only:
      - docs/**
      - README.md
      - "**/*.md"
  ```

Defaults match `docs/**`, `README.md`, `CHANGELOG.md`, `LICENSE` and `**/*.md` when no configuration file is present. A PR is docs-only when **every** changed file matches the patterns; pushes with no detected changed files run full CI. Routing/CI configuration files (`_quarto.yml`, `_quarto.yaml`, `.github/tahrir.*`, `.github/workflows/**`, `actions/**`, `scripts/ci-plan.mjs`) are always classified as code so a PR cannot edit its own docs-only rules to skip code CI. The classifier supports `*`, `**`, and `?` globs (no gitignore negation/character classes) and rejects a non-array `docs-only` config value.

Use the reusable [`ci-plan` action](../actions/ci-plan/action.yml) in a workflow with separate code and book jobs. Pin third-party actions and the Tahrir action to reviewed commit SHAs or release tags rather than moving branches:

```yaml
jobs:
  changes:
    runs-on: ubuntu-latest
    outputs:
      docs-only: ${{ steps.plan.outputs.docs-only }}
      run-code: ${{ steps.plan.outputs.run-code }}
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - id: plan
        uses: mohdibntarek/tahrir/actions/ci-plan@v0.1.2
        with:
          book-dir: .   # auto-detects _quarto.yml or .github/tahrir.yml

  test:
    needs: changes
    if: needs.changes.outputs.run-code != 'false'
    runs-on: ubuntu-latest
    steps:
      # full code tests/typecheck/build here

  book:
    name: Quarto book build
    needs: changes
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          persist-credentials: false
      # Quarto book build + review previews here
```

For docs-only PRs, `changes` sets `docs-only=true` and `run-code=false`; the code `test` job is skipped, while the lightweight `docs` job (documentation build + docs tests) and the `book` job still run. When code or `.qmd` files change, all jobs run. The repository's own CI (`.github/workflows/ci.yml`) uses this routing; its book job is named **Quarto book build**.

The action supports explicit `config`, `book-dir`, `base-ref` and `head-ref` inputs and outputs `docs-only`, `run-code`, `changed-count` and `code-files`. The classifier script is [`scripts/ci-plan.mjs`](../scripts/ci-plan.mjs) and can be run locally:

```bash
bun scripts/ci-plan.mjs --config examples/book/_quarto.yml \
  --files "docs/github.md,README.md" --json
```

## GitHub Actions: preview publishing

Use the composite action from this repository in your book repository:

```yaml
name: Build book and Tahrir review previews

on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
        with:
          persist-credentials: false
      # Install your book's Python/R/language dependencies first.
      - name: Build Tahrir review previews
        id: tahrir
        uses: mohdibntarek/tahrir/actions/review-preview@v0.1.2
        with:
          book-dir: .
          # Omit static-dir to use the Quarto book output-dir.
          # Code execution is disabled by default; opt in only for trusted branches.
      - name: Upload built book and review artifacts
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
        with:
          name: book-preview
          path: ${{ steps.tahrir.outputs.static-dir }}
```

The action:

- sets up Bun and Quarto (pinned action revisions/dependencies);
- builds `@tahrir/review` from the Tahrir repository revision referenced by the action;
- runs `scripts/build-review-previews.mjs` against your book with a sanitized environment (no workflow secrets/tokens passed to Quarto) and an overall wall-clock timeout;
- renders with `--no-execute` by default and refuses projects with executable hooks/filters (or `_extensions`) unless `allow-project-hooks: true`;
- writes rendered HTML, `review/manifest.json`, qmd copies, read-only `.ipynb` previews, the browser bundle and `THIRD_PARTY_NOTICES.txt` into `static-dir` (no source maps).

Inputs: `book-dir` (default `.`), `static-dir` (default empty = Quarto book `output-dir`; if set, relative paths resolve inside `book-dir` and must match the rendered `output-dir` unless `skip-book-render: true`), `repo` (defaults to `GITHUB_REPOSITORY`), `branch`, `repo-prefix`, `skip-book-render` (`true`/`false`, default `false`), `execute-code` (`true`/`false`, default `false`), `allow-project-hooks` (`true`/`false`, default `false`), `timeout-minutes` (default `15`, builder maximum 120), `bun-version` (default `1.3.11`). Output: `static-dir` (resolved built output path). The builder validates rendered HTML files exist and swaps `review/` atomically only after success, preserving the previous artifacts on failure.

**Untrusted pull requests:** the default no-execute render still processes untrusted Markdown/Quarto documents in the runner. Run PR preview jobs without repository secrets, with `permissions: contents: read`, and do not enable `execute-code` or `allow-project-hooks` for fork PRs. For stronger isolation, render in a separate job/container or only publish previews after merge.

To deploy the built book to GitHub Pages, adapt the workflow to upload the output directory with `actions/upload-pages-artifact` and deploy with `actions/deploy-pages` in a job with `pages: write` and `id-token: write`. The resulting static site uses manual handoff unless you also host the gateway same-origin.

A copyable workflow is in [`examples/github/review-book.yml`](../examples/github/review-book.yml). The repository's own CI (`.github/workflows/ci.yml`) runs typecheck, tests, docs build, build, demo build and the browser E2E smoke test.

## Manual issue handoff on static books

Without a gateway session, **Submit as issue** previews the issue and opens a prefilled GitHub issue form containing the suggestion diff. Any reader with a GitHub account can do this on a static published book—there is no gateway, OAuth setup, token or forking required from the reader.

Maintainers apply suggestions manually by editing the `.qmd` file from the issue; there is no automatic issue-to-PR workflow in this repository. For direct in-window login and automatic PR creation, deploy the gateway described in [Running the gateway](gateway.md).

## What is not included

- No GitHub App is created automatically; service-originated issue synchronization and webhook workers are not implemented yet.
- Native GitHub Stacks API registration beyond pull-request base chaining is not implemented.
- The gateway's OAuth flow is designed for a same-site deployment; cross-site iframe isolation, Storage Access API fallback and a full-page gateway app are not implemented yet.
