# Tahrir user guide

Tahrir adds a review window to a published Quarto book page. Use it to suggest corrections, open issues or propose pull requests without leaving the page. The left pane edits the chapter's `.qmd` source; the right pane shows a read-only notebook preview generated from that source. Nothing is sent to GitHub until you confirm a submission.

## Quick start

1. Open any page of a Tahrir-enabled book and click the floating **Review** button in the bottom-right corner.
2. Edit the `.qmd` source on the left, or click a paragraph/code/output in the preview to find its source.
3. Autosave keeps a local draft; press **Save & preview** (or `Ctrl+S` / `⌘+S`) to refresh the read-only preview.
4. Use **Create PR** / **Update PR** or **Submit as issue** in the footer, and choose **Submit an issue about highlighted text** from the PR/issue dropdown, to submit feedback. You always review and edit the title/body in a preview dialog before anything is sent.

**Helpful links:** [Save and preview](#save-and-preview) · [Drafts and resetting](#local-drafts-and-resetting) · [Submitting feedback](#submitting-feedback) · [Keyboard and accessibility](#keyboard-and-accessibility) · [Troubleshooting](#troubleshooting-and-faq) · [Run Tahrir on localhost](#troubleshooting-and-faq)

**On a phone or small window?** Below 700 px, use the **Source / Preview** tabs above the panes; tapping a preview item switches back to the source pane automatically.

## The review window

### Opening, closing and switching chapters

- Click **Review** to open the window. Close it with the **×** button, `Escape`, or a click on the backdrop.
- Focus returns to **Review** when the window closes, and the page scroll position is preserved.
- If the book has more than one chapter, use the chapter dropdown in the header to switch chapters. Your local drafts are kept separately per chapter.
- On narrow screens (below 700 px, including 320/375 px phones) a **Source / Preview** tab bar shows one full-height pane at a time; above that width the panes are side by side (stacked between 700 and 900 px).

### Layout

The window has three main areas:

- **Header** — book title, chapter selector, GitHub account status and close button.
- **Split panes** — editable qmd source on the left and read-only notebook preview on the right.
- **Footer** — status message, submission result link, preview code execution mode selector, PR/issue actions, **More** menu, and repo/feedback links.

### Published page vs. review window

Tahrir does not change the published book page itself. Normal text selection and the browser's standard right-click menu continue to work on the page. Inside the review window, text selection is disabled in the read-only preview pane, while the qmd editor supports normal selection and keyboard editing.

## Editing qmd source

The left pane is a syntax-highlighted `.qmd` editor. It highlights Markdown headings, emphasis, links, math, fenced code chunks and supported code languages while preserving normal textarea editing, selection, copy/paste and keyboard focus navigation. `Tab` moves focus to the next control (it does not insert spaces); indent with spaces directly.

- Only the `.qmd` source is editable. The notebook preview is read-only and cannot be edited.
- Edits are autosaved quietly as a local draft in your browser's IndexedDB for this project and chapter. They are not written to GitHub automatically. Invalid, mismatched or drafts older than 90 days are rejected and removed.
- The status strip above the panes shows whether the preview matches your edits:
  - **Preview stale.** — the local draft differs from the source used to build the preview.
  - **Preview up to date** — the preview matches the saved source.

### Save and preview

- **Save & preview**, `Ctrl+S` or `⌘+S` saves the local draft and refreshes the read-only preview.
- **Markdown-only edits** rebuild the preview locally in the browser without executing code; unchanged code cells keep their existing outputs.
- **Executable code-block edits** require a signed-in localhost gateway with **Local Quarto** selected. If **No code execution** is selected (the default), editing a code block immediately invalidates and removes its existing output from the preview and shows **Code not executed in this preview** until you sign in, explicitly choose **Local Quarto**, and refresh.
- **Code execution mode selector** — the default is **No code execution**. Code blocks without outputs show **Code not executed in this preview** under the code block. After signing in on localhost, choose **Local Quarto** to opt into rendering code blocks with Quarto on the gateway machine. **Local Quarto** only works in the localhost setup, requires an authenticated session, and is hidden/refused on public/static deployments. Choose **No code execution** to return to local-only previews.
- **Auto preview** — opening the review window refreshes a stale preview immediately (silently for assistive technology). While the window is open, stale previews also refresh automatically every 10 seconds; editing or pressing **Save & preview** resets the countdown. Closing the window stops the timer.
- Quarto never runs inside your browser.

## Navigating between source and preview

Tahrir keeps the source and preview synchronized in both directions.

- **Preview → source:** click prose, a heading, a code cell, an output or display math in the preview, or focus a preview cell and press `Enter` or `Space`. The best-matching qmd block opens in the editor, and the status bar reports the line range and match score. If no block matches confidently, the status bar reports **Source unavailable: no match found.**
- **Source → preview:** double-click text in the qmd editor to scroll and activate the matching preview block. A single click only moves the cursor. Selecting text in the editor also highlights the matching preview cell.
- **Section hashes:** opening the page at a section/subsection URL fragment (for example `chapter.html#a-callout-becomes-a-blockquote`) navigates both the source and preview to that heading. Hash changes while the window is open follow along.
- Matching tolerates Markdown markup, cross-references, footnotes, emphasis, link targets and code-chunk options.

## Local drafts and resetting

- Drafts include the edited text, published base text, a thread id and submission references. They survive closing and reloading the page in the same browser profile and origin.
- The footer **More** split control has:
  - **Pull PR #n** as the default action once a PR is cached for this page, otherwise **Discard draft**.
  - An arrow menu containing both **Pull PR #n** (when a PR exists) and **Discard draft**.
- **Discard draft** removes the local draft for the current chapter and reloads the published source and preview.
- **Pull PR #n** fetches the latest `.qmd` content from the cached PR branch, updates the editor and cached submission text, and refreshes the preview when available. If you have local edits after the last submission, it asks before replacing them.
- Drafts are local only: they are not a cloud backup and are not visible to other reviewers. Clearing site data removes them.

## Submitting feedback

Submission controls appear in the footer. The available actions depend on whether a gateway with GitHub login is configured and on whether you have local changes or a cached PR.

### Sign in with GitHub

1. Click **Sign in with GitHub**.
2. Authorize the GitHub OAuth app in the popup.
3. The popup closes and the footer shows your GitHub login.
4. Use **Sign out** to clear the gateway session; local drafts remain in your browser.

If login is not configured or the gateway is unavailable, you can still edit locally and use manual issue handoff.

### Review before submitting

Every issue or PR opens a **Preview** dialog inside Tahrir first. It shows:

- the action (create/update/new/stacked PR or issue), repository, branch/base and file path;
- **Title** and **Body**, directly editable with GitHub-style Markdown syntax highlighting and no pencil buttons; not focused by default (initial focus starts on **Cancel** for safety; validation errors focus the offending field);
- **Source changes**, an always-read-only diff. For PRs, the committed `.qmd` lines always come from the editor and cannot be changed in this dialog.

Nothing is sent until you click **Confirm & submit**. **Cancel**, the × button, the backdrop or `Escape` closes the dialog without submitting.

### Creating and updating PRs

- **Create PR** — creates a review branch and opens a pull request for the edited `.qmd` file. Depending on repository permissions, the gateway pushes to the upstream repository or creates/uses your fork. Reviewers without upstream write access see **Create fork** or a **Fork: owner/repo** link once their fork exists.
- **Update PR #n** — after a PR has been cached for this page, subsequent edits push commits to the same PR branch. It is disabled until you make a new edit.
- **▾ PR options menu** — opens additional actions next to **Create PR** / **Update PR #n**:
  - **Open new PR** — appears once a PR is cached; opens another independent PR from the base branch instead of updating the cached PR.
  - **New stacked PR** — appears once a PR is cached and only for upstream/same-repository PRs; opens a PR on top of the previous review branch. Fork-based reviewers see an explanation and alternatives.
  - **Submit as issue** — creates a GitHub issue with the editable review title and body.
  - **Submit an issue about highlighted text** — creates a feedback issue quoting the currently highlighted qmd selection, with chapter, page and source line references and a **What's wrong with this passage?** section (no diff). This option is disabled until some qmd text is selected in the editor.
- **Pull PR #n** — lives in the footer **More** split control alongside **Discard draft**.

After creating or updating a PR or issue, the footer keeps a clickable **Open PR #n** / **Open issue #n** link so you can confirm the result on GitHub. The active PR and link are restored after closing or reloading the window.

### Submitting an issue

**Submit as issue** works in both modes:

- With a signed-in gateway, it creates the issue through the gateway API.
- Without a signed-in gateway, it opens a prefilled GitHub issue form in a new tab containing the edited title/body, review diff and configured labels.

### Highlighted-text issues

To report a problem with a specific passage:

1. Highlight text in the left qmd editor.
2. Open the **Create PR** / **Update PR #n** split-button dropdown (or the footer issue dropdown in manual mode).
3. Choose **Submit an issue about highlighted text**.
4. Review and edit the quoted passage issue in the preview dialog, then confirm. The issue preview includes the highlighted quote, chapter, page, source file/line reference and a **What's wrong with this passage?** prompt.

### Manual handoff

When no gateway session is signed in, the footer offers **Submit as issue** and, in gateway-less/manual mode with a configured repository, **Open qmd on GitHub**. In signed-in gateway mode the footer keeps **Open GitHub repo** and the PR/result links. The issue preview opens a prefilled GitHub issue form; no gateway or sign-in inside the review window is required.

### Report a problem with Tahrir

The footer shows **Report a problem** and **Powered by Tahrir**. **Report a problem** opens a prefilled GitHub issue for the Tahrir repository with page, project, book, chapter and browser context. You can edit the title and body before opening the issue.

## Keyboard and accessibility

- `Ctrl+S` / `⌘+S` saves the local draft and refreshes the preview.
- `Escape` closes the submission dialog, a menu, or the review window (restoring focus).
- `Tab` moves focus normally through controls; focus is trapped inside the review window and dialogs, with background content inert/focus-guarded. Use spaces for indentation in the qmd editor.
- Preview cells are keyboard-focusable; `Enter`/`Space` opens their source. Menus support arrow/Home/End navigation and `Escape` returns focus to the menu button.
- Buttons and status messages expose labels and `aria-expanded`/`role` attributes for assistive technology; validation errors and submission results are announced, and automatic preview refreshes stay quiet.

## Privacy and security notes

- Drafts and cached state live in your browser's IndexedDB on this site origin.
- GitHub login uses an encrypted `HttpOnly` session cookie managed by the gateway; your GitHub token is never exposed to the page JavaScript.
- Code blocks are not executed by default. Only choose **Local Quarto** on localhost when you trust the book and want code output refreshed.
- Published site pages are not modified by Tahrir's review UI, and Tahrir does not override the page context menu.

## Troubleshooting and FAQ

**Preview unavailable.** The chapter's `.ipynb` preview could not be loaded. You can still edit and submit; rebuild previews to restore it.

**Preview is still stale after reload.** Opening the window immediately refreshes a restored stale draft; Markdown-only edits rebuild locally, while changed code cells stay unexecuted unless you sign in and choose **Local Quarto** on localhost.

**Code changes do not show output.** If you are running on localhost with Quarto installed, choose **Local Quarto** in the dropdown. On public/static deployments only **No code execution** is available; code blocks show **Code not executed in this preview**.

**I cannot submit a PR.** You need to be signed in with GitHub through the configured gateway. If repository policy blocks forks, fork the repository on GitHub manually and retry, or use **Submit as issue**.

**The highlighted-text option is disabled.** Highlight some text in the left qmd editor first; the option enables only while a qmd selection exists.

**A PR link disappeared.** The active PR is cached in this browser's local draft. Check the footer result link or the configured repository; clearing site data removes the local cache.

**My draft exists only on another browser/device.** Drafts are browser-local and do not sync across devices.

**Where do authors configure Tahrir?** See [Embedding Tahrir in a Quarto book](embedding.md), [Running the gateway](gateway.md) and [GitHub integration](github.md).

**How do I run Tahrir on localhost?** Click **Run locally** at the top of the review window for cross-platform (Windows, macOS, Linux) instructions with minimal dependencies (Bun, Quarto, Git; no Node/npm/Docker). The instructions automatically fill in the book repository from this page (including when the book lives in a repository subfolder) and suggest a shallow clone (`--depth 1`) for both Tahrir and the book repository. `local:review` serves the book and gateway on separate loopback ports, strips existing book scripts and uses a strict nonce CSP, strips GitHub auth env vars unless `--local-auth` is passed, never auto-reads `gh auth token`, and refuses executable Quarto project hooks/filters/`_extensions` during `--no-execute` builds unless explicitly trusted. See [GitHub integration](github.md#localhost-clone-setup-opt-in) for all flags and environment fallbacks. **Local Quarto** only works in that localhost setup and requires sign-in; it runs on the gateway machine, not in the browser, and is not available on public/static deployments.
