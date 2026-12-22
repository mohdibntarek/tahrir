# Tahrir documentation

Start with [User documentation](user-guide.md) or [Developer documentation](development.md).

> **Status:** Tahrir is still in beta and under active development. Interfaces, APIs, manifests, preview behavior and UI may change between releases.

Tahrir adds a **closable, local-first review window** to Quarto books and static publications: editing, previews, navigation and drafts run client-side in the browser without an app server. A gateway for GitHub sign-in and automatic issue/PR submission is optional, and Local Quarto code execution is localhost-only. Reviewers edit `.qmd` source beside a read-only notebook preview, keep drafts in browser IndexedDB, and submit changes as GitHub issues or pull requests.

## Quick start by role

| I want to… | Start here |
| --- | --- |
| Review a book, edit qmd, or submit feedback | [User guide](user-guide.md) |
| Add Tahrir to my Quarto book | [Embedding in a Quarto book](embedding.md) |
| Deploy the GitHub gateway or configure OAuth/tokens | [Running the gateway](gateway.md) |
| Deploy publicly end to end (Render, OAuth App, DNS/TLS) | [Deploying Tahrir](deployment.md) |
| Set up PRs, issues, Actions or local clone review | [GitHub integration](github.md) |
| Develop, test or publish the docs | [Development](development.md) |

## Choose your path

- **Reviewers** — start with the [User guide](user-guide.md): opening the window, editing qmd, navigating source and preview, local drafts, static and Local Quarto previews, highlighted-text issues, PRs, issues and troubleshooting.
- **Book authors and maintainers** — see [Embedding Tahrir in a Quarto book](embedding.md), [Running the gateway](gateway.md), and [GitHub integration](github.md) for build flags, manifest format, deployment, OAuth, environments, HTTP API and security.
- **Contributors** — read [Development](development.md) for setup, scripts, tests, source layout, CI and release steps.

The root [README](../README.md) is the quick start. See [LICENSE](../LICENSE) for licensing, [SECURITY.md](../SECURITY.md) for vulnerability reporting, and [CHANGELOG.md](../CHANGELOG.md) for release notes.
