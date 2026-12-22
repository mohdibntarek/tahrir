# Tahrir documentation

Start with the [User documentation](user-guide.md) or [Developer documentation](development.md).

> **Status:** Tahrir is still in beta and under active development. Interfaces, APIs, manifests, preview behavior and UI may change between releases.

Tahrir embeds a local-first review window into a Quarto book page: editing, previews, navigation and drafts run client-side without an app server, while GitHub sign-in and automatic submissions are optional through the stateless gateway (and Local Quarto code execution is localhost-only). Reviewers edit `.qmd` source beside a read-only notebook preview, keep drafts in the browser, and submit either manually through GitHub or automatically through the gateway.

- [User guide](user-guide.md) — reviewer walkthrough: opening the window, editing qmd, source/preview navigation, drafts, previews, highlighted-text issues, PRs, issues and troubleshooting.
- [Embedding Tahrir in a Quarto book](embedding.md) — build artifacts, configuration reference, manifest, hosting modes and local-preview security.
- [Running the gateway](gateway.md) — quick local setup, environment variables, HTTP API with request/response details, deployment and security model.
- [Deploying Tahrir](deployment.md) — complete public deployment walkthrough: GitHub OAuth App, organization OAuth access approval, Render gateway on a 0.1 CPU / 512 MB free instance, environment variables, Cloudflare DNS, GitHub Pages custom domain/TLS, wiring loaders, end-to-end verification and troubleshooting.
- [GitHub integration](github.md) — OAuth/token login, PR/issue workflows, localhost clone setup, CI routing and preview-publishing Actions.
- [Development](development.md) — prerequisites, scripts, tests, source layout, release/tagging and docs publishing (`DOCS_BASE_PATH`, CNAME).

The root [README](../README.md) is the quick start. See [LICENSE](../LICENSE) for licensing and [SECURITY.md](../SECURITY.md) for vulnerability reporting.
