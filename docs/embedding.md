# Embedding Tahrir in a Quarto book

Tahrir consists of a browser bundle (`@tahrir/review`), a static preview builder and an optional gateway. A static-only deployment uses the bundle, the builder output and manual GitHub handoff. Adding the gateway enables in-window GitHub login and automatic PR/issue creation.

**Quick links:** [Build artifacts](#1-build-the-review-artifacts) · [Manifest](#2-generate-the-manifest) · [Load the window](#3-load-the-review-window-on-chapter-pages) · [Configuration](#configuration-reference) · [Hosting modes](#hosting-modes) · [Local preview](#optional-local-preview-endpoint)

## 1. Build the review artifacts

The build script inspects the Quarto book, renders its HTML, generates a read-only `.ipynb` preview per qmd chapter and copies the browser bundle and manifest into the output directory.

```bash
bun run build
bun scripts/build-review-previews.mjs \
  --book-dir path/to/book \
  --static-dir path/to/book/_book
```

Options:

| Flag | Environment fallback | Description |
| --- | --- | --- |
| `--book-dir <dir>` | `examples/book` | Quarto book source directory containing `_quarto.yml`. |
| `--static-dir <dir>` | book `output-dir` or `_book` | Output directory for review artifacts. Omit to use the Quarto book `output-dir`. If set, it must resolve inside `--book-dir` (not the book directory itself), match the Quarto `output-dir` when rendering, and contain the rendered chapter HTML; symlink escapes are rejected. Relative paths outside the book fall back to resolution inside the book. |
| `--repo owner/name` | `TAHRIR_REPO`, then `GITHUB_REPOSITORY`, then git `origin` remote | Optional target repository recorded in the manifest for handoff links and gateway submissions. |
| `--branch <name>` | `TAHRIR_BRANCH`, PR base branch, GitHub event default branch, else `main` | Default branch recorded with the repository. |
| `--repo-prefix <dir>` | `TAHRIR_REPO_PREFIX`, else path of `--book-dir` inside the git checkout | Optional repository subdirectory containing the book (for example `examples/book`); prefixes manifest `qmdPath` targets so GitHub edits and submissions write to the right files. |
| `--review-dist <file>` | `packages/review/dist/tahrir-review.js` | Built browser bundle to copy. Source maps are not published. |
| `--skip-book-render` | — | Reuse existing book HTML and only regenerate `review/` artifacts. |
| `--no-execute` | `TAHRIR_NO_EXECUTE=true` | Disable Quarto code execution. Still refused when the project declares executable hooks/filters or `_extensions` unless `--allow-project-hooks` is also set. |
| `--allow-project-hooks` | — (CLI only) | Explicitly allow project `pre-render`/`post-render` hooks, filters and `_extensions` with `--no-execute`. Only use for books you trust. The ambient environment cannot enable this. |
| `--timeout-minutes <n>` | — | Overall wall-clock budget for inspect/render/preview generation (default `30`, range 1–120). |

Without `--no-execute` the builder runs Quarto normally (including code blocks); the `review-preview` GitHub Action defaults to `--no-execute`. Chapter paths are validated as a shell/URL-safe relative path subset (`[A-Za-z0-9._/-]`, no dot-prefixed/hidden segments), symlinked chapters/outputs are rejected, and duplicate slugs are made unique. Quarto receives a sanitized environment (no tokens/arbitrary env vars, platform-required Windows variables preserved, temporary files in the OS temp dir) and per-call/overall timeouts. Each rendered chapter HTML file is verified before publishing, `review/` is built in a staging directory and atomically swapped, and a missing `THIRD_PARTY_NOTICES` fails the build.

The builder needs Quarto on `PATH` and writes:

```text
<static-dir>/review/
  manifest.json
  tahrir-review.js
  THIRD_PARTY_NOTICES.txt
  qmd/<chapter>.qmd         # copies of editable sources
  preview/<chapter>.ipynb   # read-only generated previews
```

The input chapters are never modified. Generated previews are not written back into the book source.

### Preview generation limitation

Quarto does not support `--to ipynb` directly inside a book project. Tahrir therefore renders a temporary standalone copy of each `.qmd` chapter with `quarto render chapter.qmd --to ipynb` and passes the book directory on Pandoc's resource path. Relative figure and media paths resolve from the book directory; project-wide includes, shortcodes and other relative data paths may still not resolve in the isolated copy. Keep previewed chapters self-contained for reliable previews.

## 2. Generate the manifest

The manifest is written at `<static-dir>/review/manifest.json`:

```json
{
  "bookTitle": "My Book",
  "bookFolder": "examples/book",
  "repo": {
    "owner": "your-org",
    "name": "your-book",
    "defaultBranch": "main"
  },
  "chapters": [
    {
      "id": "chapter",
      "title": "The review walkthrough",
      "qmdPath": "chapter.qmd",
      "qmdUrl": "qmd/chapter.qmd",
      "ipynbUrl": "preview/chapter.ipynb",
      "htmlPath": "chapter.html"
    }
  ]
}
```

- `chapters` lists top-level book chapters and appendices. Sections inside a chapter are not listed separately.
- `id` is the slug used for drafts and chapter selection (unique; duplicates get `-2`, etc.); `title` comes from the first `#` heading in the qmd or the filename.
- `qmdPath` is the path relative to the repository root. The gateway uses it when committing files to GitHub.
- `bookFolder` is optional and records the book directory inside the repository (for example `examples/book`); the **Run locally** dialog uses it for `--folder`. The window validates manifest limits: at most 2000 chapters, unique safe relative ids/URLs/paths, titles up to 300 chars, safe repo names and Git branch names; invalid manifests fail initialization with a retry banner.
- `qmdUrl` and `ipynbUrl` resolve relative to the manifest URL and must be safe relative paths. The window validates chapter ids/paths/URLs, repo names and branch names before loading.
- `repo` is optional. Without it the window offers local editing and drafts only, not issue submission or automatic PRs.
- You can author the manifest yourself if you host the assets differently.

## 3. Load the review window on chapter pages

Add a configuration script and the bundle to the rendered book pages. The demo uses Quarto's `include-after-body` in `examples/book/_quarto.yml` and `examples/book/review-loader.html`:

```html
<script>
  window.TahrirReviewConfig = {
    projectId: "my-book",
    title: "Review: My Book",
    manifestUrl: "/review/manifest.json",
    // Empty/omitted for static-only manual handoff:
    gatewayUrl: window.location.origin,
    // Optional trusted local preview endpoint; omit on a static host:
    previewEndpoint: "/api/preview",
    labels: ["review", "tahrir"]
  };
</script>
<script src="/review/tahrir-review.js"></script>
```

The bundle registers the `<tahrir-review>` Web Component and automatically mounts it using `window.TahrirReviewConfig`. Programmatic usage is also available:

```js
window.TahrirReview.register();
window.TahrirReview.mount({
  projectId: "my-book",
  manifestUrl: "/review/manifest.json",
  gatewayUrl: window.location.origin,
});
```

### Configuration reference

| Field | Type | Description |
| --- | --- | --- |
| `projectId` | `string` | Required namespace for IndexedDB drafts. Use a stable unique value per book/project. |
| `manifestUrl` | `string` | URL of the review manifest. Relative URLs resolve against the page; it must resolve to the same origin as the book page. |
| `gatewayUrl` | `string \| null` | Optional gateway base URL (HTTP(S), no embedded credentials). Empty/omitted gives manual handoff only. A same-origin gateway is recommended. |
| `previewEndpoint` | `string \| null` | Optional endpoint that accepts `{ "qmd": "..." }` and returns an ipynb JSON document. It must be loopback HTTP(S) and match the configured gateway origin; otherwise Local Quarto is disabled. The bundled gateway exposes `/api/preview` only for trusted local Quarto rendering (`ENABLE_LOCAL_PREVIEW=true`) on localhost, and it requires a signed-in session, a matching `Origin` and `X-Tahrir-CSRF` token. Omit for static-only previews. Markdown-only edits are always rendered locally and never call this endpoint. |
| `title` | `string` | Optional window title. Defaults to the manifest's `bookTitle`. |
| `autoOpen` | `boolean` | Open the window on load instead of waiting for the **Review** button. |
| `repo` | `RepoConfig` | Optional override for the manifest's `repo`: `{ owner, name, defaultBranch? }`. |
| `feedbackRepo` | `RepoConfig` | Optional target repository for the footer **Report a problem** action. Defaults to `mohdibntarek/tahrir`. |
| `labels` | `string[]` | Labels for prefilled GitHub issue links. |

`window.TahrirReview.mount(config)` can be called after load. `autoOpen` and `?tahrir_review=1` open the window automatically.

For public/static deployments, the published page only needs the single self-contained `review/tahrir-review.js` IIFE bundle. All UI dependencies (Markdown, sanitization, math, diff) are bundled into it; it does not import CDN scripts, local files, Quarto, Node modules, or any local executable. Browser previews talk to the gateway over HTTP(S); local executables are only needed for the opt-in localhost clone setup and localhost Local Quarto preview.

## Hosting modes

### Static hosting (no gateway)

Serve the Quarto output directory from any static host. Omit `gatewayUrl` and `previewEndpoint`.

- Reviewers edit locally, keep IndexedDB drafts and use the unified **Submit as issue** action to preview and open the prefilled GitHub issue form.
- **Save & preview** (and automatic refresh when opening the window) rebuilds the read-only preview in the browser for Markdown-only edits, preserving unchanged code cell outputs. Edited code cells are cleared and show **Code not executed in this preview**. No code executes in the browser.
- This is the zero-service deployment mode. No OAuth app or server is required.

### Same-origin gateway

Run the gateway with `STATIC_DIR` pointing at the book output, or reverse-proxy it under the same origin as the book. Set `gatewayUrl` to that origin.

- The gateway serves the static book from `STATIC_DIR` (absolute directory; dotfiles and symlink escapes are rejected) and provides `/auth/*`, `/api/github/*` and optionally `/api/preview`.
- **Submit as issue** works in the footer alongside login and PR controls: it uses the gateway when signed in and falls back to the prefilled GitHub issue form otherwise.
- Without GitHub login credentials, login is reported as unconfigured and **Submit as issue** stays available as the manual fallback.
- `?tahrir_manual=1` at the page level can force gateway-less handoff while still using static assets.

### Cross-origin gateway

The gateway checks the page's `Origin` against `ALLOWED_BOOK_ORIGINS` and sets CORS headers for allowed origins. State-changing endpoints and `/api/preview` reject missing or disallowed `Origin` headers and require `X-Tahrir-CSRF`. Cookies are `SameSite=Lax`, so a cross-site browser setup will not send them reliably; prefer same-site hosting. Iframe isolation and the Storage Access API fallback are not implemented yet. A reverse proxy that mounts the gateway under a subpath can break the `/auth`-scoped OAuth state cookie; proxy `/api`, `/auth` and `/healthz` at the origin root (or use a same-origin static server). See [Running the gateway](gateway.md#deploying-on-a-non-localhostpublic-domain).

## Caching and deployment

- The gateway serves files under `/review/` with `Cache-Control: no-cache`. Static hosts should use similar or versioned caching for `review/` assets because the manifest and previews change on each build.
- Publish the whole output directory after `build-review-previews.mjs`; the manifest references the copied qmd, ipynb and bundle files. Source maps are disabled in production builds and are not copied into review artifacts.
- Regenerate the manifest after changing `TAHRIR_REPO` or the target branch.
- Rebuilding previews overwrites `<static-dir>/review/` but preserves the rest of the rendered site.
- For GitHub repositories, use the [`review-preview` action](../actions/review-preview/action.yml) or the example workflow in [GitHub integration](github.md#github-actions-preview-publishing).
- Docs publishing uses `DOCS_BASE_PATH` when set; otherwise project pages default to `/<repo>` while custom domains (`CNAME`) and `<owner>.github.io` repositories default to the site root. See [Development](development.md#release-and-docs-publishing).

## Optional local preview endpoint

`previewEndpoint` makes **Save & preview** fast for local reviewers by running Quarto on the localhost gateway. It executes code cells from the submitted qmd. Only enable `ENABLE_LOCAL_PREVIEW=true` on localhost for books you trust; the gateway refuses to start with it on a non-loopback host/public URL, requires a signed-in session + CSRF token + loopback request, and returns no raw renderer error details. Leave it off on public or multi-tenant gateways. See [Running the gateway](gateway.md#preview-security) for security details.
