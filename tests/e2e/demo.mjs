#!/usr/bin/env bun
/**
 * Real-browser smoke test for the built demo book and embedded review window.
 * Requires: `bun run demo:build` and a local Chrome/Chromium binary.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const staticDir = resolve(root, 'examples/book/_book');
const port = Number(process.env.E2E_PORT ?? 8799);
const baseUrl = `http://localhost:${port}`;
const chromePath =
  process.env.CHROME_PATH ||
  (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : chromium.executablePath());

if (!existsSync(resolve(staticDir, 'review/manifest.json'))) {
  console.error('Demo book is not built. Run "bun run demo:build" first.');
  process.exit(1);
}
if (!existsSync(chromePath)) {
  console.error(
    `Chrome/Chromium not found at ${chromePath}. Set CHROME_PATH or run ./node_modules/.bin/playwright-core install chromium.`,
  );
  process.exit(1);
}

const server = spawn(process.execPath, ['apps/gateway/src/server.ts'], {
  cwd: root,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    PUBLIC_GATEWAY_URL: baseUrl,
    ALLOWED_BOOK_ORIGINS: baseUrl,
    STATIC_DIR: staticDir,
    COOKIE_SECURE: 'false',
    ENABLE_LOCAL_PREVIEW: 'true',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => {
  serverLog += String(chunk);
});
server.stderr.on('data', (chunk) => {
  serverLog += String(chunk);
});

async function waitForServer() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/healthz`);
      if (response.ok) return;
    } catch {
      // Server still starting.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error(`Gateway did not start.\n${serverLog}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(`${baseUrl}/chapter.html`, { waitUntil: 'networkidle' });
  await page.locator('.tahrir-fab').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.tahrir-fab').click();
  await page.locator('.tahrir-overlay').waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('.tahrir-editor:not([disabled])').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(() => {
    const host = document.querySelector('tahrir-review');
    const editor = host?.shadowRoot?.querySelector('.tahrir-editor');
    return Boolean(editor && editor.value.includes('# The review walkthrough') && host.shadowRoot.querySelectorAll('.tahrir-cell').length > 0);
  });

  const cellCount = await page.locator('.tahrir-cell').count();
  assert(cellCount >= 3, `expected preview cells, got ${cellCount}`);
  assert((await page.locator('.tahrir-preview').textContent()).includes('This is the first paragraph of the walkthrough.'), 'preview prose should render');
  const highlightState = await page.locator('.tahrir-editor').evaluate((editor) => {
    const root = editor.getRootNode();
    const highlight = root?.querySelector?.('.tahrir-editor-highlight');
    return {
      matches: highlight?.textContent === editor.value,
      spans: highlight?.querySelectorAll('span').length ?? 0,
    };
  });
  assert(highlightState.matches, 'syntax-highlight overlay must preserve exact qmd text');
  assert(highlightState.spans > 0, 'syntax-highlight overlay should contain highlighted spans');
  await page.locator('.tahrir-editor').focus();
  const focusedEditorBackground = await page.locator('.tahrir-editor').evaluate((el) => getComputedStyle(el).backgroundColor);
  assert(
    focusedEditorBackground === 'rgba(0, 0, 0, 0)' || focusedEditorBackground === 'transparent',
    `focused editor should keep a transparent background so highlight colors are not washed out, got ${focusedEditorBackground}`,
  );

  // Click prose in the read-only preview -> qmd editor selection should jump to the paragraph.
  await page.locator('.tahrir-markdown-body p').filter({ hasText: 'This is the first paragraph of the walkthrough.' }).click();
  const selected = await page.locator('.tahrir-editor').evaluate((editor) => editor.value.slice(editor.selectionStart, editor.selectionEnd));
  assert(selected.startsWith('This is the **first** paragraph of the walkthrough.'), `editor selected the wrong source: ${selected.slice(0, 80)}`);
  const status = await page.locator('.tahrir-status').textContent();
  assert(status.includes('Opened source at lines'), `expected match status, got: ${status}`);

  // Text selection/highlighting is disabled in the read-only ipynb preview pane.
  assert(
    (await page.locator('.tahrir-preview').evaluate((el) => getComputedStyle(el).userSelect)) === 'none',
    'preview pane should disable text selection',
  );

  // Clicking a code cell/output also maps to the qmd code chunk.
  await page.locator('.tahrir-code-source').first().click();
  const codeSelected = await page.locator('.tahrir-editor').evaluate((editor) => editor.value.slice(editor.selectionStart, editor.selectionEnd));
  assert(codeSelected.includes('import matplotlib.pyplot as plt'), 'clicking code cell should select the qmd code chunk');
  assert(codeSelected.includes('#| label: fig-plot'), 'qmd selection should include chunk options');

  // Edit source locally -> stale banner, unified issue submission, IndexedDB persistence across close and reload.
  const original = await page.locator('.tahrir-editor').inputValue();
  const edited = `${original}\nA browser smoke-test edit.\n`;
  await page.locator('.tahrir-editor').fill(edited);
  await page.locator('.tahrir-banner').waitFor({ state: 'visible' });
  assert((await page.locator('.tahrir-banner').textContent()).includes('Preview stale'), 'edited draft should mark preview stale');
  await page.locator('[data-action="submit-issue"]').waitFor({ state: 'visible' });
  assert((await page.locator('[data-action="submit-issue"]').isDisabled()) === false, 'submit issue button should be enabled after an edit');
  assert((await page.locator('[data-action="copy-issue"]').count()) === 0, 'copy issue button should be removed');

  // Submitting an issue must show a local preview first and allow cancelling.
  await page.locator('[data-action="submit-issue"]').click();
  await page.locator('.tahrir-submit-preview').waitFor({ state: 'visible' });
  assert((await page.locator('.tahrir-submit-preview-title-input').inputValue()).includes('Review suggestion'), 'issue preview title should contain the suggestion title');
  assert((await page.locator('.tahrir-submit-preview-body-input').inputValue()).includes('+A browser smoke-test edit.'), 'issue preview body should include the diff');
  assert(!(await page.locator('.tahrir-submit-preview-title-input').evaluate((el) => el.readOnly)), 'title should be editable by default');
  assert(!(await page.locator('.tahrir-submit-preview-body-input').evaluate((el) => el.readOnly)), 'body should be editable by default');
  assert((await page.locator('.tahrir-submit-preview-edit').count()) === 0, 'submission fields should not have pencil buttons');
  assert((await page.locator('.tahrir-submit-preview-diff').textContent()).includes('+A browser smoke-test edit.'), 'issue preview should show read-only source changes');
  await page.locator('.tahrir-submit-preview-actions [data-action="cancel-submit"]').click();
  await page.locator('.tahrir-submit-preview').waitFor({ state: 'hidden' });

  // The issue/PR dropdown offers highlighted-text issues only when qmd text is selected.
  await page.locator('.tahrir-editor').evaluate((editor) => {
    const phrase = 'This is the **first** paragraph';
    const start = editor.value.indexOf(phrase);
    editor.focus();
    editor.setSelectionRange(start, start + phrase.length);
    editor.dispatchEvent(new Event('select', { bubbles: true }));
  });
  await page.locator('[data-action="toggle-pr-menu"]').click();
  await page.locator('[data-action="submit-highlighted-issue"]').waitFor({ state: 'visible' });
  assert(!(await page.locator('[data-action="submit-highlighted-issue"]').isDisabled()), 'highlighted issue option should enable for a qmd selection');
  await page.locator('[data-action="submit-highlighted-issue"]').click();
  await page.locator('.tahrir-submit-preview').waitFor({ state: 'visible' });
  assert((await page.locator('.tahrir-submit-preview-title').textContent()) === 'Preview highlighted-text issue', 'highlighted selection should open the highlighted-text issue preview');
  assert((await page.locator('.tahrir-submit-preview-body-input').inputValue()).includes('> This is the **first** paragraph'), 'highlighted issue body should quote the selected qmd text');
  await page.locator('.tahrir-submit-preview-actions [data-action="cancel-submit"]').click();
  await page.locator('.tahrir-submit-preview').waitFor({ state: 'hidden' });

  // Ctrl+S saves and asks the trusted local preview endpoint to regenerate the read-only ipynb.
  await page.locator('.tahrir-editor').focus();
  await page.keyboard.press('Control+s');
  await page.waitForFunction(
    () => document.querySelector('tahrir-review')?.shadowRoot?.querySelector('.tahrir-preview')?.textContent?.includes('A browser smoke-test edit.'),
    null,
    { timeout: 20_000 },
  );
  await page.waitForFunction(
    () => document.querySelector('tahrir-review')?.shadowRoot?.querySelector('.tahrir-banner')?.textContent?.trim() === 'Preview up to date',
    null,
    { timeout: 5_000 },
  );
  assert((await page.locator('.tahrir-status').textContent()).includes('Preview updated'), 'Ctrl+S should report an updated preview');
  assert((await page.locator('.tahrir-editor').inputValue()) === edited, 'Ctrl+S should not lose the editor draft');

  await page.locator('.tahrir-header-actions [data-action="close"]').click();
  await page.locator('.tahrir-overlay').waitFor({ state: 'hidden' });
  await page.locator('.tahrir-fab').click();
  await page.locator('.tahrir-overlay').waitFor({ state: 'visible' });
  assert((await page.locator('.tahrir-editor').inputValue()) === edited, 'draft should survive closing and reopening the window');

  await page.waitForTimeout(500);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.tahrir-fab').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.tahrir-fab').click();
  await page.locator('.tahrir-editor:not([disabled])').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    (expected) => document.querySelector('tahrir-review')?.shadowRoot?.querySelector('.tahrir-editor')?.value === expected,
    edited,
    { timeout: 10_000 },
  );
  assert(true, 'draft restored from IndexedDB after page reload');

  // Reopening after reload refreshes the restored stale draft immediately.
  await page.waitForFunction(
    () => document.querySelector('tahrir-review')?.shadowRoot?.querySelector('.tahrir-preview')?.textContent?.includes('A browser smoke-test edit.'),
    null,
    { timeout: 20_000 },
  );
  await page.waitForFunction(
    () => document.querySelector('tahrir-review')?.shadowRoot?.querySelector('.tahrir-banner')?.textContent?.trim() === 'Preview up to date',
    null,
    { timeout: 5_000 },
  );

  // Chapter switching should load the analysis chapter and keep its own local state.
  await page.locator('.tahrir-chapter').selectOption('analysis');
  await page.waitForFunction(() => {
    const host = document.querySelector('tahrir-review');
    return host?.shadowRoot?.querySelector('.tahrir-editor')?.value.includes('# Analysis example');
  });
  assert((await page.locator('.tahrir-preview').textContent()).includes('sum: 39'), 'analysis chapter preview should render its code output');

  // The math chapter should render TeX through MathML and still support click-to-source.
  await page.goto(`${baseUrl}/math.html`, { waitUntil: 'networkidle' });
  await page.locator('.tahrir-fab').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.tahrir-fab').click();
  await page.locator('.tahrir-editor:not([disabled])').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(() => {
    const host = document.querySelector('tahrir-review');
    return host?.shadowRoot?.querySelector('.tahrir-editor')?.value.includes('# A page with math');
  });
  const mathCount = await page.locator('.tahrir-markdown-body math').count();
  assert(mathCount >= 4, `expected rendered MathML equations, got ${mathCount}`);
  assert((await page.locator('.tahrir-preview').textContent()).includes('Inline mathematics should survive the read-only preview.'), 'math chapter prose should render');

  await page.locator('.tahrir-markdown-body p').filter({ hasText: 'Inline mathematics should survive the read-only preview.' }).click();
  const mathParagraphSelected = await page.locator('.tahrir-editor').evaluate((editor) => editor.value.slice(editor.selectionStart, editor.selectionEnd));
  assert(mathParagraphSelected.startsWith('Inline mathematics should survive the read-only preview.'), 'clicking prose with inline math should open its qmd paragraph');

  await page.locator('.tahrir-math-display').first().click();
  const displayMathSelected = await page.locator('.tahrir-editor').evaluate((editor) => editor.value.slice(editor.selectionStart, editor.selectionEnd));
  assert(displayMathSelected.includes('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'), 'clicking display math should open the labelled qmd math block');

  // Opening a page on a section hash navigates both qmd source and the ipynb preview cell.
  await page.goto(`${baseUrl}/chapter.html#a-callout-becomes-a-blockquote`, { waitUntil: 'networkidle' });
  await page.locator('.tahrir-fab').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.tahrir-fab').click();
  await page.locator('.tahrir-editor:not([disabled])').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const host = document.querySelector('tahrir-review');
      const root = host?.shadowRoot;
      const editor = root?.querySelector('.tahrir-editor');
      const selected = editor?.value.slice(editor.selectionStart, editor.selectionEnd) ?? '';
      const activeHeading = root?.querySelector('.tahrir-cell-active h2');
      return selected.startsWith('## A callout becomes a blockquote') && activeHeading?.textContent?.includes('A callout becomes a blockquote');
    },
    null,
    { timeout: 10_000 },
  );
  assert(pageErrors.length === 0, `page errors: ${pageErrors.join('; ')}`);

  // Mobile layout shows one full-height pane at a time with accessible tabs.
  await page.setViewportSize({ width: 375, height: 700 });
  await page.locator('.tahrir-mobile-tabs').waitFor({ state: 'visible' });
  assert(await page.locator('.tahrir-source-pane').isVisible(), 'mobile source pane should be visible initially');
  assert(!(await page.locator('.tahrir-preview-pane').isVisible()), 'mobile preview pane should start hidden');
  await page.locator('#tahrir-mobile-preview-tab').click();
  assert(await page.locator('.tahrir-preview-pane').isVisible(), 'mobile preview pane should show after tab switch');
  assert(!(await page.locator('.tahrir-source-pane').isVisible()), 'mobile source pane should hide after tab switch');
  await page.locator('.tahrir-markdown-body p').first().click();
  assert(await page.locator('.tahrir-source-pane').isVisible(), 'tapping a preview cell should reveal the source pane on mobile');
  assert(!(await page.locator('.tahrir-preview-pane').isVisible()), 'mobile preview pane should hide after preview-to-source navigation');
  const mobileSelection = await page.locator('.tahrir-editor').evaluate((editor) => editor.value.slice(editor.selectionStart, editor.selectionEnd));
  assert(mobileSelection.length > 0, 'tapping a preview cell should select matching source');
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.screenshot({ path: resolve(root, 'examples/book/_book/review-window.png'), fullPage: false });
  console.log('Browser smoke test passed: open/close, read-only preview, click-to-source, local stale draft, reload persistence, chapter switch.');
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  if (serverLog) console.error(`\nGateway log:\n${serverLog}`);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
  await new Promise((resolveKill) => {
    const timer = setTimeout(() => {
      server.kill('SIGKILL');
      resolveKill();
    }, 2000);
    server.once('exit', () => {
      clearTimeout(timer);
      resolveKill();
    });
  });
}
