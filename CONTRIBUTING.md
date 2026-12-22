# Contributing to Tahrir

Thanks for helping improve Tahrir.

## Development setup

See [docs/development.md#prerequisites](docs/development.md#prerequisites) for Bun, Git, Quarto, Python demo requirements and Chrome/Chromium. Quick setup:

```bash
# If Bun is installed but not on PATH (the official installer uses ~/.bun/bin):
export PATH="$HOME/.bun/bin:$PATH"
bun install
bun run typecheck
bun run test
bun run build
bun run demo:build
bun run e2e
```

See [docs/development.md](docs/development.md) for architecture, tooling and
manual demo checks.

## Pull requests

- Keep changes focused and include tests for behavior changes.
- Update documentation when you change configuration, the review UI or the
  gateway API.
- Run `bun run typecheck`, `bun run test`, `bun run build`, `bun run demo:build`
  and `bun run e2e` before opening a PR.
- Do not commit generated build outputs (`dist/`, `examples/book/_book/`) or
  local environment files or machine-specific paths.
- For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a
  public issue.

## Code style

- Strict TypeScript for library, gateway and test code; repository tooling scripts under `scripts/*.mjs` are Bun ESM JavaScript.
- Use Vue single-file components for review-window UI and state.
- Keep the `.qmd` editor as the only editable source; the notebook preview
  remains read-only.
- Preserve the preview security model: no server-side drafts, no browser
  GitHub tokens, and opt-in code execution only.
