// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountTahrirReview, type TahrirReviewElement } from '../src';
import { DraftStore, draftDatabaseName, draftKey } from '../src/storage';

const QMD = `# Chapter One

This is the **first** paragraph with a [link](https://example.com).

Second paragraph after the code.
`;

const NOTEBOOK = {
  nbformat: 4,
  nbformat_minor: 5,
  cells: [
    {
      id: 'md-1',
      cell_type: 'markdown',
      source: ['# Chapter One\n\n', 'This is the **first** paragraph with a [link](https://example.com).\n\n', 'Second paragraph after the code.'],
    },
    {
      id: 'cell-plot',
      cell_type: 'code',
      source: 'print("hello")',
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'hello\n' }],
      execution_count: 1,
    },
  ],
};

const QMD_WITH_CODE = `${QMD}
\`\`\`{python}
print("hello")
\`\`\`
`;

const NOTEBOOK_WITH_CODE = {
  ...NOTEBOOK,
  cells: [
    ...NOTEBOOK.cells,
    {
      id: 'cell-code',
      cell_type: 'code',
      source: 'print("hello")',
      outputs: [{ output_type: 'stream', name: 'stdout', text: 'hello\n' }],
      execution_count: 1,
    },
  ],
};

const MANIFEST = {
  bookTitle: 'Test Book',
  repo: { owner: 'alice', name: 'book', defaultBranch: 'main' },
  chapters: [
    {
      id: 'chapter',
      title: 'Chapter One',
      qmdPath: 'chapter.qmd',
      qmdUrl: 'qmd/chapter.qmd',
      ipynbUrl: 'preview/chapter.ipynb',
      htmlPath: 'chapter.html',
    },
  ],
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function textResponse(text: string, status = 200): Response {
  return new Response(text, { status, headers: { 'Content-Type': 'text/plain' } });
}

async function waitFor<T>(predicate: () => T | null | undefined | false, timeout = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function installStaticFetch(extra?: (url: string, init?: RequestInit) => Response | null | undefined) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const extraResponse = extra?.(url, init);
    if (extraResponse) return extraResponse;
    if (url.endsWith('/manifest.json')) return jsonResponse(MANIFEST);
    if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD);
    if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK);
    return new Response('Not found', { status: 404 });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function mount(extraConfig: Partial<Parameters<typeof mountTahrirReview>[0]> = {}): TahrirReviewElement {
  return mountTahrirReview({
    projectId: `test-${Math.random().toString(36).slice(2)}`,
    manifestUrl: new URL('/manifest.json', window.location.href).toString(),
    title: 'Review Test Book',
    ...extraConfig,
  });
}

async function openAndLoad(host: TahrirReviewElement): Promise<ShadowRoot> {
  const shadow = host.shadowRoot;
  if (!shadow) throw new Error('No shadow root');
  const fab = shadow.querySelector<HTMLButtonElement>('.tahrir-fab');
  await waitFor(() => {
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor');
    return Boolean(editor && !editor.disabled && editor.value.length > 0);
  });
  fab?.click();
  await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden);
  return shadow;
}

async function editAndWait(shadow: ShadowRoot, value: string): Promise<HTMLTextAreaElement> {
  const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor');
  if (!editor) throw new Error('Missing editor');
  editor.value = value;
  editor.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return editor;
}

beforeEach(() => {
  document.body.innerHTML = '';
  (window as unknown as { confirm: () => boolean }).confirm = () => true;
  vi.restoreAllMocks();
});

afterEach(() => {
  document.querySelectorAll<TahrirReviewElement>('tahrir-review').forEach((host) => host.close());
  window.history.replaceState({}, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Tahrir review window', () => {
  it('opens and closes over the book page without navigation and renders read-only preview cells', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const overlay = shadow.querySelector<HTMLElement>('.tahrir-overlay');
    expect(overlay?.hidden).toBe(false);
    expect(shadow.querySelector('.tahrir-ref-chip')?.textContent).toContain('Branch: main');
    expect(shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value).toBe(QMD);
    expect(shadow.querySelector('.tahrir-editor-info')?.textContent).toBe('5 lines · unchanged');
    expect(shadow.querySelectorAll('.tahrir-cell')).toHaveLength(2);
    expect(shadow.querySelector('textarea.tahrir-editor')).toBeTruthy();
    expect(shadow.querySelectorAll('.tahrir-preview textarea, .tahrir-preview input, .tahrir-preview [contenteditable="true"]')).toHaveLength(0);
    expect(shadow.querySelector('.tahrir-preview')?.textContent).toContain('This is the first paragraph with a link.');
    expect(window.location.pathname).toBe('/');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(overlay?.hidden).toBe(true);
    shadow.querySelector<HTMLButtonElement>('.tahrir-fab')?.click();
    expect(overlay?.hidden).toBe(false);
    shadow.querySelector<HTMLButtonElement>('.tahrir-header-actions [data-action="close"]')?.click();
    expect(overlay?.hidden).toBe(true);
  });

  it('clicking preview prose opens the correct qmd source block in the editor', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const paragraphs = shadow.querySelectorAll<HTMLElement>('.tahrir-markdown-body p');
    expect(paragraphs).toHaveLength(2);
    paragraphs[0].click();
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor');
    expect(editor).toBeTruthy();
    expect(editor?.value.slice(editor.selectionStart, editor.selectionEnd)).toBe(NOTEBOOK.cells[0].source ? 'This is the **first** paragraph with a [link](https://example.com).' : '');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Opened source at lines 3–3');

    paragraphs[1].click();
    expect(editor?.value.slice(editor.selectionStart, editor.selectionEnd)).toBe('Second paragraph after the code.');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('lines 5–5');

    const codeSource = shadow.querySelector<HTMLElement>('.tahrir-code-source');
    codeSource?.click();
    expect(editor?.value.slice(editor.selectionStart, editor.selectionEnd)).toBe('Second paragraph after the code.');
  });

  it('saves local edits in IndexedDB, shows stale preview, and restores after remount', async () => {
    installStaticFetch();
    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const host = mount({ projectId });
    const shadow = await openAndLoad(host);
    const changed = `${QMD}\nA new locally edited paragraph.\n`;
    await editAndWait(shadow, changed);
    expect(shadow.querySelector('.tahrir-banner')?.hidden).toBe(false);
    expect(shadow.querySelector('.tahrir-banner')?.textContent).toContain('Preview stale');
    await new Promise((resolve) => setTimeout(resolve, 450));
    const saved = await new DraftStore(draftDatabaseName(projectId)).get(draftKey(projectId, 'chapter'));
    expect(saved?.text).toBe(changed);
    expect(saved?.baseText).toBe(QMD);
    expect(shadow.querySelector('.tahrir-status')?.textContent).not.toContain('Saved at');

    host.remove();
    const second = mount({ projectId });
    const secondShadow = await openAndLoad(second);
    expect(secondShadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value).toBe(changed);
    expect(secondShadow.querySelector('.tahrir-banner')?.hidden).toBe(false);
  });

  it('updates markdown-only edits locally without calling the code preview renderer and preserves code outputs', async () => {
    const previewRequests: Array<{ qmd: string }> = [];
    installStaticFetch((url, init) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      if (url.endsWith('/api/preview') && init?.method === 'POST') {
        previewRequests.push(JSON.parse(String(init.body)));
        return jsonResponse(NOTEBOOK_WITH_CODE);
      }
      return null;
    });
    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const host = mount({ projectId, previewEndpoint: 'http://localhost:8788/api/preview' });
    const shadow = await openAndLoad(host);
    const changed = QMD_WITH_CODE.replace('Second paragraph after the code.', 'Markdown-only change rendered without code execution.');
    await editAndWait(shadow, changed);
    const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() =>
      shadow.querySelector('.tahrir-preview')?.textContent?.includes('Markdown-only change rendered without code execution.'),
    );
    expect(previewRequests).toHaveLength(0);
    // Heading IDs/attributes are qmd metadata, not visible preview text.
    expect(shadow.querySelector('.tahrir-preview')?.textContent).not.toContain('{#');
    expect(shadow.querySelector('.tahrir-code-source')?.textContent).toContain('print("hello")');
    expect(shadow.querySelector('.tahrir-output-text')?.textContent).toContain('hello');
    const banner = shadow.querySelector('.tahrir-banner');
    expect(banner?.classList.contains('is-ok')).toBe(true);
    expect(banner?.textContent).toBe('Preview up to date');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Preview updated (Markdown only)');
    const saved = await new DraftStore(draftDatabaseName(projectId)).get(draftKey(projectId, 'chapter'));
    expect(saved?.text).toBe(changed);
  });

  it('lets the reviewer choose Local Quarto and shows the rendered result when finished', async () => {
    const previewRequests: Array<{ qmd: string }> = [];
    installStaticFetch((url, init) => {
      if (url === 'http://localhost:8788/healthz') {
        return jsonResponse({
          ok: true,
          oauthConfigured: true,
          localPreview: true,
        });
      }
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      if (url.endsWith('/api/preview') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { qmd: string };
        previewRequests.push(body);
        return jsonResponse({
          cells: [{ cell_type: 'markdown', source: `Rendered locally for ${body.qmd.includes('print("hello') ? 'code edit' : 'original'}.` }],
          nbformat: 4,
          nbformat_minor: 5,
        });
      }
      return null;
    });
    const host = mount({
      gatewayUrl: 'http://localhost:8788',
      previewEndpoint: 'http://localhost:8788/api/preview',
    });
    const shadow = host.shadowRoot!;
    await waitFor(() => shadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    shadow.querySelector<HTMLButtonElement>('.tahrir-fab')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden);
    await waitFor(() => shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value);
    const providerSelect = shadow.querySelector<HTMLSelectElement>('.tahrir-provider-select');
    expect(providerSelect?.hidden).toBe(false);
    expect(Array.from(providerSelect?.options ?? []).map((option) => option.textContent)).toEqual([
      'No code execution',
      'Local Quarto',
    ]);
    expect(providerSelect?.value).toBe('none');

    const codeChanged = QMD_WITH_CODE.replace('print("hello")', 'print("hello world")');
    await editAndWait(shadow, codeChanged);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor(() => shadow.querySelector('.tahrir-preview')?.textContent?.includes('print("hello world")'));
    expect(previewRequests).toHaveLength(0);
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('without executing code');

    const secondCodeEdit = codeChanged.replace('print("hello world")', 'print("hello again")');
    await editAndWait(shadow, secondCodeEdit);
    if (providerSelect) {
      providerSelect.value = 'local';
      providerSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await waitFor(() => shadow.querySelector('.tahrir-preview')?.textContent?.includes('Rendered locally for code edit.'));
    expect(previewRequests).toHaveLength(1);
    expect(previewRequests.at(-1)?.qmd).toBe(secondCodeEdit);
    expect('provider' in (previewRequests.at(-1) ?? {})).toBe(false);
    expect(providerSelect?.value).toBe('local');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Compute: Local Quarto');
  });

  it('keeps code execution off by default and only uses Local Quarto when selected', async () => {
    const previewRequests: Array<{ qmd: string }> = [];
    const editedNotebook = {
      ...NOTEBOOK_WITH_CODE,
      cells: [
        ...NOTEBOOK_WITH_CODE.cells,
        {
          id: 'cell-code-2',
          cell_type: 'code',
          source: 'print("hello world")',
          outputs: [{ output_type: 'stream', name: 'stdout', text: 'hello world\n' }],
          execution_count: 2,
        },
      ],
    };
    installStaticFetch((url, init) => {
      if (url === 'http://localhost:8788/healthz') {
        return jsonResponse({ ok: true, oauthConfigured: true, localPreview: true });
      }
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      if (url.endsWith('/api/preview') && init?.method === 'POST') {
        previewRequests.push(JSON.parse(String(init.body)));
        return jsonResponse(editedNotebook);
      }
      return null;
    });
    const codeChanged = QMD_WITH_CODE.replace('print("hello")', 'print("hello world")');

    const noGateway = mount({ previewEndpoint: 'http://localhost:8788/api/preview' });
    const noGatewayShadow = await openAndLoad(noGateway);
    expect(noGatewayShadow.querySelector<HTMLSelectElement>('.tahrir-provider-select')?.hidden).toBe(true);
    await editAndWait(noGatewayShadow, codeChanged);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor(() => noGatewayShadow.querySelector('.tahrir-status')?.textContent?.includes('without executing code'));
    expect(previewRequests).toHaveLength(0);
    expect(noGatewayShadow.querySelector('.tahrir-preview')?.textContent).toContain('print("hello world")');
    expect(noGatewayShadow.querySelector('.tahrir-code-not-executed')?.textContent).toBe('Code not executed in this preview');
    expect(noGatewayShadow.querySelector('.tahrir-banner')?.textContent).toContain('Preview up to date');
    noGateway.remove();

    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const host = mount({
      projectId,
      gatewayUrl: 'http://localhost:8788',
      previewEndpoint: 'http://localhost:8788/api/preview',
    });
    const shadow = await openAndLoad(host);
    const localSelect = await waitFor(() => {
      const select = shadow.querySelector<HTMLSelectElement>('.tahrir-provider-select');
      return select && !select.hidden ? select : null;
    });
    await editAndWait(shadow, codeChanged);
    expect(shadow.querySelector('.tahrir-banner')?.hidden).toBe(false);
    localSelect.value = 'local';
    localSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => shadow.querySelector('.tahrir-preview')?.textContent?.includes('hello world'));
    expect(previewRequests).toHaveLength(1);
    expect(previewRequests[0].qmd).toBe(codeChanged);
    const banner = shadow.querySelector('.tahrir-banner');
    expect(banner?.hidden).toBe(false);
    expect(banner?.classList.contains('is-ok')).toBe(true);
    expect(banner?.textContent).toBe('Preview up to date');
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('Saved. Preview updated.'));
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Saved. Preview updated.');
    await new Promise((resolve) => setTimeout(resolve, 400));
    const saved = await new DraftStore(draftDatabaseName(projectId)).get(draftKey(projectId, 'chapter'));
    expect(saved?.text).toBe(codeChanged);
    expect(shadow.querySelector('[data-action="create-pr"]')).toBeTruthy();
    expect(shadow.querySelector('[data-action="export"]')).toBeNull();
    expect(shadow.querySelector('[data-action="import"]')).toBeNull();
    expect(shadow.querySelector('[data-action="copy-issue"]')).toBeNull();
  });

  it('auto-refreshes the stale preview after 10 seconds and resets the timer after a manual preview', async () => {
    const previewRequests: Array<{ qmd: string }> = [];
    let failPreview = false;
    const editedNotebook = {
      ...NOTEBOOK,
      cells: [
        {
          ...NOTEBOOK.cells[0],
          source: ['# Chapter One\n\n', 'This is the **first** paragraph with a [link](https://example.com).\n\n', 'Auto preview refreshed.\n'],
        },
        NOTEBOOK.cells[1],
      ],
    };
    installStaticFetch((url, init) => {
      if (url === 'http://localhost:8788/healthz') {
        return jsonResponse({ ok: true, oauthConfigured: true, localPreview: true });
      }
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      if (url.endsWith('/api/preview') && init?.method === 'POST') {
        previewRequests.push(JSON.parse(String(init.body)));
        if (failPreview) return jsonResponse({ error: 'render failed' }, 500);
        return jsonResponse(editedNotebook);
      }
      return null;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const host = mount({
      projectId,
      gatewayUrl: 'http://localhost:8788',
      previewEndpoint: 'http://localhost:8788/api/preview',
    });
    const shadow = host.shadowRoot!;
    for (let i = 0; i < 100 && !shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value; i += 1) {
      await vi.advanceTimersByTimeAsync(10);
    }
    shadow.querySelector<HTMLButtonElement>('.tahrir-fab')?.click();
    await vi.advanceTimersByTimeAsync(1);

    const flush = async () => {
      for (let i = 0; i < 10; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(0);
      }
    };
    await flush();
    const localSelect = shadow.querySelector<HTMLSelectElement>('.tahrir-provider-select')!;
    expect(localSelect.hidden).toBe(false);
    localSelect.value = 'local';
    localSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    previewRequests.length = 0;
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    const changed = QMD_WITH_CODE.replace('print("hello")', 'print("hello world")');
    editor.value = changed;
    editor.dispatchEvent(new Event('input', { bubbles: true }));

    await vi.advanceTimersByTimeAsync(9_900);
    await flush();
    expect(previewRequests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    expect(previewRequests).toHaveLength(1);
    expect(previewRequests[0].qmd).toBe(changed);
    expect(shadow.querySelector('.tahrir-preview')?.textContent).toContain('Auto preview refreshed.');

    // A manual preview at 6s resets the countdown; the old 10s deadline must not fire.
    const changedAgain = changed.replace('print("hello world")', 'print("hello again")');
    editor.value = changedAgain;
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(6_000);
    failPreview = true;
    shadow.querySelector<HTMLButtonElement>('[data-action="preview"]')?.click();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(previewRequests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_100);
    await flush();
    expect(previewRequests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(6_000);
    await flush();
    expect(previewRequests).toHaveLength(3);
    expect(previewRequests[2].qmd).toBe(changedAgain);
  });

  it('does not allow highlighting text in the ipynb preview pane', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const preview = shadow.querySelector<HTMLElement>('.tahrir-preview');
    expect(preview).toBeTruthy();
    const selectEvent = new Event('selectstart', { bubbles: true, cancelable: true });
    preview?.dispatchEvent(selectEvent);
    expect(selectEvent.defaultPrevented).toBe(true);
    expect(shadow.querySelector('.tahrir-selection-banner')).toBeNull();
    expect(shadow.querySelector('[data-action="report-selection"]')).toBeNull();
    expect(shadow.querySelector('style')?.textContent).toContain('user-select: none');
  });

  it('navigates source and ipynb preview to the section or subsection in the page hash', async () => {
    const qmd = '# Chapter One {#sec-one}\n\nIntro paragraph.\n\n## Second section\n\nSecond paragraph after the code.\n';
    const notebook = {
      nbformat: 4,
      nbformat_minor: 5,
      cells: [
        {
          cell_type: 'markdown',
          source: ['# Chapter One\n\n', 'Intro paragraph.\n\n', '## Second section\n\n', 'Second paragraph after the code.'],
        },
      ],
    };
    installStaticFetch((url) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(qmd);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(notebook);
      return null;
    });
    window.history.replaceState({}, '', '/chapter.html#second-section');
    const host = mount();
    const shadow = await openAndLoad(host);
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    await waitFor(() => editor.value.slice(editor.selectionStart, editor.selectionEnd) === '## Second section');
    expect(shadow.querySelector('.tahrir-markdown-body h2')?.getAttribute('data-anchor-id')).toBe('second-section');
    expect(shadow.querySelector('.tahrir-cell-active h2')?.textContent).toBe('Second section');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Opened section “Second section”');

    window.history.replaceState({}, '', '/chapter.html#sec-one');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => editor.value.slice(editor.selectionStart, editor.selectionEnd) === '# Chapter One {#sec-one}');
    expect(shadow.querySelector('.tahrir-cell-active h1')?.textContent).toBe('Chapter One');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Opened section “Chapter One”');
  });

  it('leaves the standard page right-click context menu untouched', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = host.shadowRoot!;
    await waitFor(() => shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value);
    const pageParagraph = document.createElement('p');
    pageParagraph.textContent = 'Second paragraph after the code.';
    document.body.append(pageParagraph);
    const contextEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 120 });
    pageParagraph.dispatchEvent(contextEvent);
    expect(contextEvent.defaultPrevented).toBe(false);
    expect(shadow.querySelector('.tahrir-page-menu')).toBeNull();
  });

  it('offers a Report a problem action for Tahrir itself and Powered by Tahrir footer text', async () => {
    installStaticFetch();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({}) as Window);
    const host = mount();
    const shadow = await openAndLoad(host);
    expect(shadow.querySelector('.tahrir-footer-brand')?.textContent).toContain('Powered by Tahrir');
    expect(shadow.querySelector('a.tahrir-powered-link')?.getAttribute('href')).toBe('https://github.com/mohdibntarek/tahrir');
    const report = shadow.querySelector<HTMLButtonElement>('[data-action="report-tahrir-issue"]');
    expect(report?.textContent).toBe('Report a problem');
    report?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(shadow.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Report a Tahrir problem');
    expect(shadow.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('mohdibntarek/tahrir');
    const titleInput = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const bodyInput = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    expect(titleInput?.value).toBe('Problem with Tahrir review window');
    expect(bodyInput?.value).toContain('### Tahrir problem report');
    expect(bodyInput?.value).toContain('### What happened?');
    expect(bodyInput?.value).toContain(window.location.href);
    if (titleInput && bodyInput) {
      titleInput.value = 'Window freezes while typing';
      bodyInput.value = '### Tahrir problem report\n\nTyping in the editor freezes.';
    }
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    expect(openSpy).toHaveBeenCalledTimes(1);
    const opened = new URL(String(openSpy.mock.calls[0]?.[0]));
    expect(opened.origin).toBe('https://github.com');
    expect(opened.pathname).toBe('/mohdibntarek/tahrir/issues/new');
    expect(opened.searchParams.get('title')).toBe('Window freezes while typing');
    expect(opened.searchParams.get('body')).toContain('Typing in the editor freezes.');
    expect(opened.searchParams.get('labels')).toBeNull();
  });

  it('unifies issue submission: manual fallback previews and opens the prefilled GitHub issue form', async () => {
    installStaticFetch();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => ({}) as Window);
    const host = mount();
    const shadow = await openAndLoad(host);
    const changed = `${QMD}\nA handoff paragraph.\n`;
    await editAndWait(shadow, changed);
    const issueButton = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]'));
    expect(issueButton.disabled).toBe(false);
    expect(issueButton.textContent).toBe('Submit as issue');
    expect(shadow.querySelector('[data-action="copy-issue"]')).toBeNull();
    expect(shadow.querySelector('a.tahrir-btn[target="_blank"]')?.textContent).toContain('Open qmd on GitHub');

    issueButton.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(openSpy).not.toHaveBeenCalled();
    expect(shadow.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Preview issue');
    expect(shadow.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('alice/book');
    const manualTitle = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const manualBody = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    expect(manualTitle?.value).toContain('Review suggestion: Chapter One');
    expect(manualBody?.value).toContain('+A handoff paragraph.');
    expect(shadow.querySelector('.tahrir-submit-preview-diff')?.textContent).toContain('+A handoff paragraph.');
    // Preview fields are editable immediately but are not focused by default.
    expect(manualTitle?.readOnly).toBe(false);
    expect(manualBody?.readOnly).toBe(false);
    expect(shadow.querySelector('[aria-label="Edit title"]')).toBeNull();
    expect(shadow.querySelector('[aria-label="Edit body"]')).toBeNull();
    expect(shadow.activeElement).not.toBe(manualTitle);
    expect(shadow.activeElement).not.toBe(manualBody);
    if (manualTitle && manualBody) {
      manualTitle.value = 'Edited issue title';
      manualBody.value = 'Edited issue body';
    }
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    expect(openSpy).toHaveBeenCalledTimes(1);
    const opened = new URL(String(openSpy.mock.calls[0]?.[0]));
    expect(opened.origin).toBe('https://github.com');
    expect(opened.pathname).toBe('/alice/book/issues/new');
    expect(opened.searchParams.get('title')).toBe('Edited issue title');
    expect(opened.searchParams.get('body')).toBe('Edited issue body');
    expect(openSpy.mock.calls[0]?.[1]).toBe('_blank');
    expect(openSpy.mock.calls[0]?.[2]).toBe('noopener,noreferrer');
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden).toBe(true);
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Opened GitHub issue form');
  });

  it('shows a non-default branch and asks the reviewer to switch before creating a PR', async () => {
    const manifest = { ...MANIFEST, branch: 'feature/test' };
    const submissions: string[] = [];
    installStaticFetch((url, init) => {
      if (url.endsWith('/manifest.json')) return jsonResponse(manifest);
      if (url === 'http://localhost:8788/healthz') return jsonResponse({ ok: true, oauthConfigured: true });
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url === 'http://localhost:8788/api/github/submissions') {
        submissions.push(String(init?.body ?? ''));
        return jsonResponse({});
      }
      return null;
    });
    const host = mount({ projectId: `test-${Math.random().toString(36).slice(2)}`, gatewayUrl: 'http://localhost:8788' });
    const shadow = await openAndLoad(host);
    await waitFor(() => shadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    expect(shadow.querySelector('.tahrir-ref-chip')?.textContent).toContain('Branch: feature/test');
    await editAndWait(shadow, `${QMD}\nBranch edit.\n`);
    const createButton = await waitFor(() => {
      const button = shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]');
      return button && !button.disabled ? button : null;
    });
    createButton.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('Switch to main first'));
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden).toBe(true);
    expect(submissions).toHaveLength(0);
  });

  it('shows a release page and blocks PR creation until switching to the default branch', async () => {
    const manifest = { ...MANIFEST, release: 'v0.17.2' };
    const submissions: string[] = [];
    installStaticFetch((url, init) => {
      if (url.endsWith('/manifest.json')) return jsonResponse(manifest);
      if (url === 'http://localhost:8788/healthz') return jsonResponse({ ok: true, oauthConfigured: true });
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url === 'http://localhost:8788/api/github/submissions') {
        submissions.push(String(init?.body ?? ''));
        return jsonResponse({});
      }
      return null;
    });
    const host = mount({ projectId: `test-${Math.random().toString(36).slice(2)}`, gatewayUrl: 'http://localhost:8788' });
    const shadow = await openAndLoad(host);
    await waitFor(() => shadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    expect(shadow.querySelector('.tahrir-ref-chip')?.textContent).toContain('Release: v0.17.2');
    await editAndWait(shadow, `${QMD}\nRelease edit.\n`);
    const createButton = await waitFor(() => {
      const button = shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]');
      return button && !button.disabled ? button : null;
    });
    createButton.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('from release v0.17.2'));
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden).toBe(true);
    expect(submissions).toHaveLength(0);
  });

  it('does not expose PR buttons without a gateway and shows gateway PR modes when signed in', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const mock = installStaticFetch((url, init) => {
      requests.push({ url, init });
      if (url === 'http://localhost:8788/healthz') {
        return jsonResponse({ ok: true, oauthConfigured: true, localPreview: true });
      }
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url === 'http://localhost:8788/api/github/submissions') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode: string; prNumber?: number; branch?: string };
        if (body.mode === 'issue') {
          return jsonResponse({
            mode: 'issue',
            owner: 'alice',
            repo: 'book',
            issueNumber: 42,
            issueUrl: 'https://github.com/alice/book/issues/42',
          });
        }
        const isNewPr = body.mode === 'create_pr' && body.branch?.endsWith('/3');
        const prNumber = isNewPr ? 9 : (body.prNumber ?? 7);
        return jsonResponse({
          mode: body.mode,
          placement: 'upstream',
          owner: 'alice',
          repo: 'book',
          branch: body.branch ?? `review/alice/thread/${prNumber}`,
          prNumber,
          prUrl: `https://github.com/alice/book/pull/${prNumber}`,
        });
      }
      return null;
    });
    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const host = mount({ projectId, gatewayUrl: 'http://localhost:8788' });
    const shadow = await waitFor(() => host.shadowRoot);
    await waitFor(() => shadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    shadow.querySelector<HTMLButtonElement>('.tahrir-fab')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden);
    await waitFor(() => {
      const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor');
      return Boolean(editor && !editor.disabled && editor.value);
    });
    expect(shadow.querySelector<HTMLButtonElement>('[data-action="sign-in"]')).toBeNull();
    const changed = `${QMD}\nFirst gateway edit.\n`;
    await editAndWait(shadow, changed);
    const createButton = await waitFor(() => {
      const button = shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]');
      return button && !button.disabled ? button : null;
    });
    expect(createButton.disabled).toBe(false);
    // Issue submission lives in the Create PR split-button dropdown.
    expect(shadow.querySelector('[data-action="submit-issue"]')).toBeNull();
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    const issueSubmit = shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]');
    expect(issueSubmit?.textContent).toBe('Submit as issue');
    expect(shadow.querySelectorAll('[data-action="submit-issue"]')).toHaveLength(1);
    expect(shadow.querySelector('[data-action="copy-issue"]')).toBeNull();
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();

    shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]')?.click();
    const preview = await waitFor(() => {
      const dialog = shadow.querySelector<HTMLElement>('.tahrir-submit-preview');
      return dialog && !dialog.hidden ? dialog : null;
    });
    expect(preview.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Preview pull request');
    expect(preview.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('alice/book');
    expect(preview.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('chapter.qmd');
    const createTitleInput = preview.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const createBodyInput = preview.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    expect(createTitleInput?.value).toContain('Review suggestion: Chapter One');
    expect(createBodyInput?.value).toContain('+First gateway edit.');
    expect(preview.querySelector('.tahrir-submit-preview-diff')?.textContent).toContain('+First gateway edit.');
    expect(createTitleInput?.readOnly).toBe(false);
    expect(createBodyInput?.readOnly).toBe(false);
    expect(preview.querySelector('[aria-label="Edit title"]')).toBeNull();
    expect(preview.querySelector('[aria-label="Edit body"]')).toBeNull();
    expect(shadow.activeElement).not.toBe(createTitleInput);
    expect(shadow.activeElement).not.toBe(createBodyInput);
    // Opening the preview must not submit anything yet.
    expect(requests.some((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions'))).toBe(false);
    // Cancelling closes the preview without submitting.
    shadow.querySelector<HTMLButtonElement>('[data-action="cancel-submit"]:not([aria-label])')?.click();
    expect(preview.hidden).toBe(true);
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Submission cancelled');

    shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    const editedTitle = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const editedBody = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    // A fresh preview is still directly editable and has no pencil buttons.
    expect(editedTitle?.readOnly).toBe(false);
    expect(editedBody?.readOnly).toBe(false);
    expect(shadow.querySelector('[aria-label="Edit title"]')).toBeNull();
    if (editedTitle && editedBody) {
      editedTitle.value = 'Edited PR title';
      editedBody.value = 'Edited PR body';
    }
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('PR #7 opened'));
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden).toBe(true);
    const createdLink = shadow.querySelector<HTMLAnchorElement>('.tahrir-result a');
    expect(createdLink?.textContent).toBe('Open PR #7 (opens in a new tab)');
    expect(createdLink?.href).toBe('https://github.com/alice/book/pull/7');
    const createCall = requests.find((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions'));
    expect(createCall?.init?.headers).toMatchObject({ 'X-Tahrir-CSRF': 'csrf-token' });
    const createBody = JSON.parse(String(createCall?.init?.body));
    expect(createBody.mode).toBe('create_pr');
    expect(createBody.repo).toBe('alice/book');
    expect(createBody.title).toBe('Edited PR title');
    expect(createBody.body).toBe('Edited PR body');
    // The actual PR source lines are fixed; only title and body are edited.
    expect(createBody.files[0]).toMatchObject({ path: 'chapter.qmd', content: changed });
    expect(shadow.querySelector('[data-action="update-pr"]')?.textContent).toContain('Update PR #7');
    // New PR options live behind the split-button arrow menu.
    expect(shadow.querySelector('[data-action="stack-pr"]')).toBeNull();
    expect(shadow.querySelector('[data-action="new-pr"]')).toBeNull();
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    expect(shadow.querySelector('[data-action="new-pr"]')?.textContent).toBe('Open new PR');
    expect(shadow.querySelector('[data-action="stack-pr"]')?.textContent).toBe('New stacked PR');
    expect(shadow.querySelector('[data-action="pull-pr"]')?.textContent).toBe('Pull PR #7');
    expect(shadow.querySelector('[data-action="submit-issue"]')?.textContent).toBe('Submit as issue');
    expect(shadow.querySelector('[data-action="toggle-pr-menu"]')?.getAttribute('aria-expanded')).toBe('true');
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    expect(shadow.querySelector('[data-action="new-pr"]')).toBeNull();

    const updateButton = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="update-pr"]'));
    // No new edit since submission: update is disabled until the reviewer edits again.
    expect(updateButton.disabled).toBe(true);
    const changedAgain = `${changed}Second gateway edit.\n`;
    await editAndWait(shadow, changedAgain);
    const enabledUpdate = await waitFor(() => {
      const button = shadow.querySelector<HTMLButtonElement>('[data-action="update-pr"]');
      return button && !button.disabled ? button : null;
    });
    enabledUpdate.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(shadow.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Preview update to PR #7');
    expect(shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input')?.value).toContain('+Second gateway edit.');
    expect(shadow.querySelector('.tahrir-submit-preview-diff')?.textContent).toContain('+Second gateway edit.');
    const updateTitleInput = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const updateBodyInput = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    if (updateTitleInput && updateBodyInput) {
      updateTitleInput.value = 'Edited update title';
      updateBodyInput.value = 'Edited update body';
    }
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('PR #7 updated'));
    expect(shadow.querySelector<HTMLAnchorElement>('.tahrir-result a')?.textContent).toBe('Open PR #7 (opens in a new tab)');
    expect(shadow.querySelector<HTMLAnchorElement>('.tahrir-result a')?.href).toBe('https://github.com/alice/book/pull/7');
    const postCalls = requests.filter((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions'));
    expect(postCalls).toHaveLength(2);
    const updateBody = JSON.parse(String(postCalls[1].init?.body));
    expect(updateBody).toMatchObject({ mode: 'update_pr', placement: 'upstream', prNumber: 7, title: 'Edited update title', body: 'Edited update body' });
    expect(updateBody.files[0]).toMatchObject({ path: 'chapter.qmd', content: changedAgain });

    // "Submit as issue" also requires previewing and confirming first, from the PR dropdown.
    const changedThird = `${changedAgain}Third gateway edit for issue.\n`;
    await editAndWait(shadow, changedThird);
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    const issueButton = await waitFor(() => {
      const button = shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]');
      return button && !button.disabled ? button : null;
    });
    issueButton.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(shadow.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Preview issue');
    expect(shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input')?.value).toContain('+Third gateway edit for issue.');
    expect(shadow.querySelector('.tahrir-submit-preview-diff')?.textContent).toContain('+Third gateway edit for issue.');
    expect(requests.filter((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions'))).toHaveLength(2);
    const issueTitleInput = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const issueBodyInput = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    if (issueTitleInput && issueBodyInput) {
      issueTitleInput.value = 'Edited issue title';
      issueBodyInput.value = 'Edited issue body';
    }
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('Issue #42 created'));
    const issueCall = requests.filter((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions')).at(-1);
    const issueBody = JSON.parse(String(issueCall?.init?.body));
    expect(issueBody).toMatchObject({ mode: 'issue', title: 'Edited issue title', body: 'Edited issue body', files: [] });
    const issueResultLink = shadow.querySelector<HTMLAnchorElement>('.tahrir-result a');
    expect(issueResultLink?.textContent).toBe('Open issue #42 (opens in a new tab)');
    expect(issueResultLink?.href).toBe('https://github.com/alice/book/issues/42');
    expect(mock).toHaveBeenCalled();

    // The arrow menu can explicitly open a new PR instead of updating the cached one.
    const changedFourth = `${changedThird}Fourth gateway edit for a new PR.\n`;
    await editAndWait(shadow, changedFourth);
    const arrow = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]'));
    arrow.click();
    const newPrOption = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="new-pr"]'));
    expect(newPrOption.disabled).toBe(false);
    newPrOption.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(shadow.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Preview new pull request');
    expect(shadow.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('Open a new draft pull request');
    expect(shadow.querySelector('.tahrir-submit-preview-actions [data-action="confirm-submit"]')?.textContent).toBe('Confirm & open new PR');
    expect(requests.filter((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions'))).toHaveLength(3);
    const newTitleInput = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input');
    const newBodyInput = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input');
    if (newTitleInput && newBodyInput) {
      newTitleInput.value = 'Edited new PR title';
      newBodyInput.value = 'Edited new PR body';
    }
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('PR #9 opened'));
    const newPrCall = requests.filter((request) => request.init?.method === 'POST' && request.url.endsWith('/submissions')).at(-1);
    const newPrBody = JSON.parse(String(newPrCall?.init?.body));
    expect(newPrBody.mode).toBe('create_pr');
    expect(newPrBody.baseBranch).toBeUndefined();
    expect(newPrBody.branch).toMatch(/\/3$/);
    expect(newPrBody.title).toBe('Edited new PR title');
    expect(newPrBody.body).toBe('Edited new PR body');
    expect(newPrBody.files[0]).toMatchObject({ path: 'chapter.qmd', content: changedFourth });
    expect(shadow.querySelector('[data-action="update-pr"]')?.textContent).toContain('Update PR #9');
    expect(shadow.querySelector<HTMLAnchorElement>('.tahrir-result a')?.textContent).toBe('Open PR #9 (opens in a new tab)');
    expect(shadow.querySelector<HTMLAnchorElement>('.tahrir-result a')?.href).toBe('https://github.com/alice/book/pull/9');

    // The active PR and its link are cached in IndexedDB and restored after remounting the page.
    host.remove();
    const restored = mount({ projectId, gatewayUrl: 'http://localhost:8788' });
    const restoredShadow = await openAndLoad(restored);
    await waitFor(() => restoredShadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    expect(restoredShadow.querySelector('[data-action="update-pr"]')?.textContent).toContain('Update PR #9');
    expect(restoredShadow.querySelector('[data-action="create-pr"]')).toBeNull();
    expect(restoredShadow.querySelector<HTMLAnchorElement>('.tahrir-result a')?.textContent).toBe('Open PR #9 (opens in a new tab)');
    expect(restoredShadow.querySelector<HTMLAnchorElement>('.tahrir-result a')?.href).toBe('https://github.com/alice/book/pull/9');
  });

  it('shows Create fork for reviewers without write access and reports actionable submission errors', async () => {
    let forkCreated = false;
    let failUpdate = false;
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    installStaticFetch((url, init) => {
      requests.push({ url, init });
      if (url === 'http://localhost:8788/healthz') {
        return jsonResponse({ ok: true, oauthConfigured: true, localPreview: true });
      }
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'bob', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({
          repo: 'alice/book',
          canPush: false,
          fork: forkCreated
            ? { owner: 'bob', repo: 'book', fullName: 'bob/book', htmlUrl: 'https://github.com/bob/book' }
            : null,
        });
      }
      if (url === 'http://localhost:8788/api/github/fork') {
        forkCreated = true;
        return jsonResponse({
          owner: 'bob',
          repo: 'book',
          fullName: 'bob/book',
          htmlUrl: 'https://github.com/bob/book',
          created: true,
        });
      }
      if (url === 'http://localhost:8788/api/github/submissions') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { mode: string; prNumber?: number; branch?: string };
        if (failUpdate) {
          return jsonResponse({ error: 'GitHub could not create a fork (Resource not accessible by personal access token).' }, 502);
        }
        return jsonResponse({
          mode: body.mode,
          placement: 'fork',
          owner: 'alice',
          repo: 'book',
          branch: body.branch ?? 'review/bob/thread/1',
          prNumber: body.prNumber ?? 8,
          prUrl: 'https://github.com/alice/book/pull/8',
        });
      }
      return null;
    });
    const host = mount({ gatewayUrl: 'http://localhost:8788' });
    const shadow = host.shadowRoot!;
    await waitFor(() => shadow.querySelector('.tahrir-account')?.textContent?.includes('bob'));
    await waitFor(() => shadow.querySelector('[data-action="create-fork"]'));
    shadow.querySelector<HTMLButtonElement>('.tahrir-fab')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden);
    await waitFor(() => shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value);
    expect(shadow.querySelector('[data-action="create-pr"]')).toBeTruthy();
    const forkButton = shadow.querySelector<HTMLButtonElement>('[data-action="create-fork"]')!;
    expect(forkButton.textContent).toBe('Create fork');
    forkButton.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('Fork ready: bob/book'));
    const forkCall = requests.find((request) => request.url === 'http://localhost:8788/api/github/fork');
    expect(forkCall?.init?.headers).toMatchObject({ 'X-Tahrir-CSRF': 'csrf-token' });
    expect(shadow.querySelector<HTMLAnchorElement>('.tahrir-submit-group a.tahrir-btn')?.textContent).toContain('Fork: bob/book');
    expect(shadow.querySelector('[data-action="create-fork"]')).toBeNull();

    await editAndWait(shadow, `${QMD}\nFork-based edit.\n`);
    shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('PR #8 opened'));
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    expect(shadow.querySelector('[data-action="stack-pr"]')).toBeNull();
    expect(shadow.querySelector('.tahrir-pr-menu-note')?.textContent).toContain('needs write access');
    expect(shadow.querySelector('.tahrir-pr-menu-note')?.textContent).toContain('Update PR or Submit as issue');
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();

    await editAndWait(shadow, `${QMD}\nFork-based edit two.\n`);
    const updateButton = await waitFor(() => {
      const button = shadow.querySelector<HTMLButtonElement>('[data-action="update-pr"]');
      return button && !button.disabled ? button : null;
    });
    failUpdate = true;
    updateButton.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    const errorBox = await waitFor(() => {
      const el = shadow.querySelector<HTMLElement>('.tahrir-submit-preview-error');
      return el && !el.hidden ? el : null;
    });
    expect(errorBox.textContent).toContain('could not create a fork');
    expect(errorBox.textContent).toContain('public_repo');
    expect(errorBox.textContent).toContain('Create fork');
    expect(shadow.querySelector('.tahrir-status')?.textContent).not.toContain('public_repo');
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden).toBe(false);
  });

  it('pulls updated PR content into the reviewer and caches it', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    installStaticFetch((url, init) => {
      requests.push({ url, init });
      if (url === 'http://localhost:8788/healthz') {
        return jsonResponse({ ok: true, oauthConfigured: true, localPreview: true });
      }
      if (url === 'http://localhost:8788/auth/session') {
        return jsonResponse({ authenticated: true, login: 'alice', csrfToken: 'csrf-token', scopes: 'public_repo' });
      }
      if (url === 'http://localhost:8788/api/github/repository?repo=alice%2Fbook') {
        return jsonResponse({ repo: 'alice/book', canPush: true, fork: null });
      }
      if (url === 'http://localhost:8788/api/github/submissions') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return jsonResponse({
          mode: body.mode,
          placement: 'upstream',
          owner: 'alice',
          repo: 'book',
          branch: body.branch ?? 'review/alice/thread/1',
          prNumber: 7,
          prUrl: 'https://github.com/alice/book/pull/7',
        });
      }
      if (url === 'http://localhost:8788/api/github/pull') {
        return jsonResponse({
          prNumber: 7,
          branch: 'review/alice/thread/1',
          baseBranch: 'main',
          headOwner: 'alice',
          headRepo: 'book',
          commitSha: 'abc1234def',
          files: [{ path: 'chapter.qmd', content: '# Chapter One\n\nPulled from PR.\n' }],
        });
      }
      return null;
    });
    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const host = mount({ projectId, gatewayUrl: 'http://localhost:8788' });
    const shadow = host.shadowRoot!;
    await waitFor(() => shadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    shadow.querySelector<HTMLButtonElement>('.tahrir-fab')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden);
    await waitFor(() => shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value);
    await editAndWait(shadow, `${QMD}\nInitial PR edit.\n`);
    const createButton = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="create-pr"]'));
    createButton.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('PR #7 opened'));

    // Pull PR is the default action of the shared More split menu once a PR exists.
    const pullButton = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="pull-pr"]'));
    expect(pullButton.textContent).toBe('Pull PR #7');
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-more-menu"]')?.click();
    const moreMenu = shadow.querySelector<HTMLElement>('.tahrir-more-menu');
    expect(moreMenu?.querySelector('[data-action="pull-pr"]')?.textContent).toBe('Pull PR #7');
    expect(moreMenu?.querySelector('[data-action="discard"]')?.textContent).toBe('Discard draft');
    moreMenu?.querySelector<HTMLButtonElement>('[data-action="pull-pr"]')?.click();
    await waitFor(() => shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value === '# Chapter One\n\nPulled from PR.\n');
    const pullCall = requests.find((request) => request.url === 'http://localhost:8788/api/github/pull');
    expect(pullCall?.init?.headers).toMatchObject({ 'X-Tahrir-CSRF': 'csrf-token' });
    expect(JSON.parse(String(pullCall?.init?.body))).toEqual({
      repo: 'alice/book',
      prNumber: 7,
      paths: ['chapter.qmd'],
    });
    await waitFor(() => shadow.querySelector('.tahrir-status')?.textContent?.includes('Pulled PR #7 (abc1234)'));
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Preview needs a refresh');
    expect(shadow.querySelectorAll('.tahrir-result a')).toHaveLength(1);
    expect(shadow.querySelector('.tahrir-status a')).toBeNull();
    expect(shadow.querySelector('.tahrir-banner')?.textContent).toContain('Preview stale');
    expect(shadow.querySelector<HTMLButtonElement>('[data-action="update-pr"]')?.disabled).toBe(true);
    const saved = await new DraftStore(draftDatabaseName(projectId)).get(draftKey(projectId, 'chapter'));
    expect(saved?.text).toBe('# Chapter One\n\nPulled from PR.\n');
    expect(saved?.submissions.at(-1)?.submittedText).toBe('# Chapter One\n\nPulled from PR.\n');

    host.remove();
    const restored = mount({ projectId, gatewayUrl: 'http://localhost:8788' });
    const restoredShadow = await openAndLoad(restored);
    await waitFor(() => restoredShadow.querySelector('.tahrir-account')?.textContent?.includes('alice'));
    expect(restoredShadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value).toBe('# Chapter One\n\nPulled from PR.\n');
    expect(restoredShadow.querySelector('[data-action="pull-pr"]')?.textContent).toBe('Pull PR #7');
    expect(restoredShadow.querySelector('[data-action="discard"]')).toBeNull();
    restoredShadow.querySelector<HTMLButtonElement>('[data-action="toggle-more-menu"]')?.click();
    expect(restoredShadow.querySelector('.tahrir-more-menu [data-action="pull-pr"]')?.textContent).toBe('Pull PR #7');
    expect(restoredShadow.querySelector('.tahrir-more-menu [data-action="discard"]')?.textContent).toBe('Discard draft');
  });


  it('immediately invalidates changed code-block outputs when no code execution is selected', async () => {
    installStaticFetch((url) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    expect(shadow.querySelector('.tahrir-output-text')?.textContent).toContain('hello');
    expect(shadow.querySelector('.tahrir-code-not-executed')).toBeNull();
    const changed = QMD_WITH_CODE.replace('print("hello")', 'print("hello world")');
    await editAndWait(shadow, changed);
    expect(shadow.querySelector('.tahrir-output-text')).toBeNull();
    expect(shadow.querySelector('.tahrir-cell-outputs')).toBeNull();
    expect(shadow.querySelector('.tahrir-code-not-executed')?.textContent).toBe('Code not executed in this preview');
    expect(shadow.querySelector('.tahrir-banner')?.textContent).toContain('Preview stale');
  });

  it('refreshes a stale preview immediately when the review window is opened', async () => {
    installStaticFetch((url) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    const changed = QMD_WITH_CODE.replace('print("hello")', 'print("hello on open")');
    await editAndWait(shadow, changed);
    expect(shadow.querySelector('.tahrir-banner')?.textContent).toContain('Preview stale');
    host.close();
    expect(shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden).toBe(true);
    host.open();
    await waitFor(() => shadow.querySelector('.tahrir-preview')?.textContent?.includes('print("hello on open")'));
    await waitFor(() => shadow.querySelector('.tahrir-banner')?.textContent?.trim() === 'Preview up to date');
    expect(shadow.querySelector('.tahrir-code-not-executed')?.textContent).toBe('Code not executed in this preview');
  });

  it('syntax-highlights the qmd source while keeping textarea editing and exact text', async () => {
    installStaticFetch((url) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(NOTEBOOK_WITH_CODE);
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    const highlight = shadow.querySelector<HTMLElement>('.tahrir-editor-highlight')!;
    expect(highlight.getAttribute('aria-hidden')).toBe('true');
    expect(highlight.textContent).toBe(editor.value);
    expect(highlight.querySelector('.hljs-section')?.textContent).toContain('Chapter One');
    expect(highlight.querySelector('.hljs-meta')?.textContent).toContain('#');
    expect(highlight.querySelector('.hljs-strong')?.textContent).toContain('**first**');
    expect(highlight.querySelector('.hljs-link')?.textContent).toContain('[link]');
    expect(highlight.querySelector('.hljs-built_in')?.textContent).toContain('print');
    expect(highlight.querySelectorAll('span').length).toBeGreaterThan(3);
    const changed = `${QMD_WITH_CODE}\nHighlighted edit.\n`;
    await editAndWait(shadow, changed);
    expect(highlight.textContent).toBe(changed);
  });

  it('navigates the preview on left-pane double-click, not single click', async () => {
    const qmd = '# Chapter One\n\nFirst paragraph here.\n\nSecond paragraph after the code.\n';
    const notebook = {
      nbformat: 4,
      nbformat_minor: 5,
      cells: [
        {
          cell_type: 'markdown',
          source: ['# Chapter One\n\n', 'First paragraph here.'],
        },
        {
          cell_type: 'markdown',
          source: ['Second paragraph after the code.'],
        },
        {
          cell_type: 'code',
          source: 'print("hello")',
          outputs: [],
          execution_count: null,
        },
      ],
    };
    installStaticFetch((url) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(qmd);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(notebook);
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    const firstOffset = qmd.indexOf('First paragraph here.');
    editor.setSelectionRange(firstOffset, firstOffset);
    editor.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(shadow.querySelector('.tahrir-cell-active')).toBeNull();
    expect(shadow.querySelector('.tahrir-status')?.textContent).not.toContain('Synced preview');

    const secondPhrase = 'Second paragraph after the code.';
    const secondOffset = qmd.indexOf(secondPhrase);
    editor.setSelectionRange(secondOffset, secondOffset + secondPhrase.length);
    editor.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(shadow.querySelector('.tahrir-cell-active')?.textContent).toContain(secondPhrase);
    expect(shadow.querySelector('.tahrir-status')?.textContent).toContain('Synced preview to highlighted source text');

    expect(shadow.querySelector('.tahrir-sync-preview')).toBeNull();
    expect(shadow.querySelector('.tahrir-sync-source')).toBeNull();

    const cells = shadow.querySelectorAll<HTMLElement>('.tahrir-preview .tahrir-cell');
    cells[1].click();
    expect(shadow.querySelector('.tahrir-cell-active')?.textContent).toContain(secondPhrase);
  });

  it('places highlighted-text issue submission in the issue/PR dropdown and enables it only for a qmd selection', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    expect(shadow.querySelector('[data-action="discard"]')?.textContent).toBe('Discard draft');
    expect(shadow.querySelector('[data-action="pull-pr"]')).toBeNull();
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    let item = shadow.querySelector<HTMLButtonElement>('[data-action="submit-highlighted-issue"]');
    expect(item?.textContent).toBe('Submit an issue about highlighted text');
    expect(item?.getAttribute('aria-disabled')).toBe('true');
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();

    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    const phrase = 'Second paragraph after the code.';
    const start = editor.value.indexOf(phrase);
    editor.setSelectionRange(start, start + phrase.length);
    editor.dispatchEvent(new Event('select', { bubbles: true }));
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    item = shadow.querySelector<HTMLButtonElement>('[data-action="submit-highlighted-issue"]');
    expect(item?.getAttribute('aria-disabled')).toBe('false');
    item?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(shadow.querySelector('.tahrir-submit-preview-title')?.textContent).toBe('Preview highlighted-text issue');
    expect(shadow.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('Open prefilled GitHub issue form');
    expect(shadow.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('Source lines');
    const body = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input')?.value ?? '';
    expect(body).toContain('### Highlighted passage');
    expect(body).toContain(`> ${phrase}`);
    expect(body).toContain("### What's wrong with this passage?");
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview-diff-field')?.hidden).toBe(true);
    expect(shadow.querySelector('[aria-label="Edit title"]')).toBeNull();
    expect(shadow.querySelector('[aria-label="Edit body"]')).toBeNull();
  });

  it('syntax-highlights submission title and body with GitHub-style Markdown', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    await editAndWait(shadow, `${QMD}\nSyntax highlight edit.\n`);
    const issueButton = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]'));
    issueButton.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    const titleInput = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input')!;
    const bodyInput = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input')!;
    expect(titleInput.getAttribute('aria-describedby')).toBe('tahrir-submit-preview-title-error');
    expect(titleInput.getAttribute('aria-required')).toBe('true');
    expect(bodyInput.getAttribute('aria-invalid')).toBe('false');
    const titleHighlight = shadow.querySelector<HTMLElement>('.tahrir-submit-preview-title-highlight')!;
    const bodyHighlight = shadow.querySelector<HTMLElement>('.tahrir-submit-preview-body-highlight')!;
    expect(titleHighlight.getAttribute('aria-hidden')).toBe('true');
    expect(bodyHighlight.getAttribute('aria-hidden')).toBe('true');
    expect(titleHighlight.textContent).toBe(titleInput.value);
    expect(bodyHighlight.textContent).toBe(bodyInput.value);
    expect(bodyHighlight.querySelector('.hljs-section')?.textContent).toContain('Suggested edit');
    expect(
      Array.from(bodyHighlight.querySelectorAll('.hljs-addition')).some((el) =>
        el.textContent?.includes('+Syntax highlight edit.'),
      ),
    ).toBe(true);

    titleInput.value = '**Bold** title with `code`';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(titleHighlight.textContent).toBe(titleInput.value);
    expect(titleHighlight.querySelector('.hljs-strong')?.textContent).toBe('**Bold**');
    expect(titleHighlight.querySelector('.hljs-code')?.textContent).toBe('`code`');

    bodyInput.value = '## Heading\n\n- item with `code`\n\n```python\nprint("hi")\n```';
    bodyInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(bodyHighlight.textContent).toBe(bodyInput.value);
    expect(bodyHighlight.querySelector('.hljs-section')?.textContent).toContain('Heading');
    expect(bodyHighlight.querySelector('.hljs-bullet')?.textContent).toBe('-');
    expect(bodyHighlight.querySelector('.hljs-built_in')?.textContent).toBe('print');
    expect(bodyHighlight.querySelector('.hljs-string')?.textContent).toContain('"hi"');
  });

  it('fills the localhost command with the book repository and subfolder automatically', async () => {
    installStaticFetch((url) => {
      if (url.endsWith('/manifest.json')) {
        return jsonResponse({
          ...MANIFEST,
          bookFolder: 'books/demo',
          chapters: [{ ...MANIFEST.chapters[0], qmdPath: 'books/demo/chapter.qmd' }],
        });
      }
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    shadow.querySelector<HTMLButtonElement>('[data-action="open-local-help"]')?.click();
    const dialog = shadow.querySelector<HTMLElement>('.tahrir-local-help');
    expect(dialog?.textContent).toContain('bun run local:review -- --repo alice/book --folder books/demo');
    expect(dialog?.textContent).toContain('bun run local:review -- --repo alice/book --folder books/demo --local-execution');
    expect(dialog?.textContent).toContain('Book repository: alice/book');
    expect(dialog?.textContent).toContain('book folder: books/demo');
  });

  it('offers a footer link to open the book repository on GitHub', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const repoLink = shadow.querySelector<HTMLAnchorElement>('.tahrir-repo-link');
    expect(repoLink?.textContent).toBe('Open GitHub repo (opens in a new tab)');
    expect(repoLink?.href).toBe('https://github.com/alice/book');
    expect(repoLink?.target).toBe('_blank');
    expect(repoLink?.rel).toBe('noopener noreferrer');
  });

  it('shows localhost setup instructions and clarifies that Local Quarto is localhost-only', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const trigger = shadow.querySelector<HTMLButtonElement>('[data-action="open-local-help"]');
    expect(trigger?.textContent).toBe('Run locally');
    expect(trigger?.closest('.tahrir-header-actions')).toBeTruthy();
    expect(shadow.querySelector('.tahrir-footer-brand [data-action="open-local-help"]')).toBeNull();
    trigger?.click();
    const dialog = shadow.querySelector<HTMLElement>('.tahrir-local-help');
    expect(dialog?.hidden).toBe(false);
    expect(dialog?.textContent).toContain('Windows, macOS and Linux');
    expect(dialog?.textContent).toContain('No Node.js, npm or Docker');
    expect(dialog?.textContent).toContain('powershell -c');
    expect(dialog?.textContent).toContain('git clone --depth 1 https://github.com/mohdibntarek/tahrir.git');
    expect(dialog?.textContent).toContain('shallow-clones that book repository');
    expect(dialog?.textContent).toContain('bun run local:review -- --repo alice/book');
    expect(dialog?.textContent).toContain('Book repository: alice/book');
    expect(dialog?.textContent).toContain('--port 8788');
    expect(dialog?.textContent).toContain('bun run local:review -- --repo alice/book --local-execution');
    expect(dialog?.textContent).toContain('Local Quarto only works in this localhost setup.');
    expect(dialog?.textContent).toContain('never in your browser');
    expect(dialog?.textContent).toContain('not available on public/static deployments');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(dialog?.hidden).toBe(true);
  });

  it('keeps manual handoff available when the gateway has no GitHub login configured', async () => {
    installStaticFetch((url) => {
      if (url === 'http://localhost:8788/healthz') return jsonResponse({ ok: true, oauthConfigured: false });
      return null;
    });
    const host = mount({ gatewayUrl: 'http://localhost:8788' });
    await waitFor(() => host.shadowRoot?.querySelector('.tahrir-account')?.textContent?.includes('GitHub login not configured'));
    const shadow = await openAndLoad(host);
    expect(shadow.querySelector('.tahrir-account')?.textContent).toContain('GitHub login not configured');
    expect(shadow.querySelector('[data-action="sign-in"]')).toBeNull();
    await editAndWait(shadow, `${QMD}\nManual handoff with login unconfigured.\n`);
    const issueButton = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]'));
    expect(issueButton.disabled).toBe(false);
    expect(issueButton.textContent).toBe('Submit as issue');
    expect(shadow.querySelector('[data-action="create-pr"]')).toBeNull();
    expect(shadow.querySelector('[data-action="copy-issue"]')).toBeNull();
    issueButton.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    expect(shadow.querySelector('.tahrir-submit-preview-meta')?.textContent).toContain('Open prefilled GitHub issue form');
  });

  it('activates preview cells with Enter/Space and ignores spoofed preview actions', async () => {
    const maliciousNotebook = {
      ...NOTEBOOK_WITH_CODE,
      cells: [
        {
          cell_type: 'markdown',
          source:
            '# Chapter One\n\n' +
            '<div class="tahrir-overlay" data-action="close" data-candidate="0">spoof button</div>\n\n' +
            'This is the **first** paragraph with a [link](https://example.com).',
        },
        NOTEBOOK_WITH_CODE.cells[2],
      ],
    };
    installStaticFetch((url) => {
      if (url.endsWith('/qmd/chapter.qmd')) return textResponse(QMD_WITH_CODE);
      if (url.endsWith('/preview/chapter.ipynb')) return jsonResponse(maliciousNotebook);
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    expect(shadow.querySelectorAll('.tahrir-preview [data-action]')).toHaveLength(0);
    expect(shadow.querySelectorAll('.tahrir-preview .tahrir-overlay')).toHaveLength(0);

    const cell = shadow.querySelector<HTMLElement>('.tahrir-preview .tahrir-cell')!;
    cell.focus();
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    expect(editor.value.slice(editor.selectionStart, editor.selectionEnd)).toContain('This is the **first** paragraph');
    expect(shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden).toBe(false);

    const codeCell = shadow.querySelectorAll<HTMLElement>('.tahrir-preview .tahrir-cell')[1];
    codeCell.focus();
    codeCell.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(editor.value.slice(editor.selectionStart, editor.selectionEnd)).toContain('print("hello")');
    const spoof = shadow.querySelector<HTMLElement>('.tahrir-markdown-body div');
    spoof?.click();
    expect(shadow.querySelector<HTMLElement>('.tahrir-overlay')?.hidden).toBe(false);
  });

  it('traps focus in the Run locally dialog, makes the window background inert and restores focus', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const trigger = shadow.querySelector<HTMLButtonElement>('[data-action="open-local-help"]')!;
    trigger.focus();
    trigger.click();
    const dialog = shadow.querySelector<HTMLElement>('.tahrir-local-help')!;
    const win = shadow.querySelector<HTMLElement>('.tahrir-window')!;
    expect(dialog.hidden).toBe(false);
    expect(win.hasAttribute('inert')).toBe(true);
    expect(dialog.hasAttribute('inert')).toBe(false);
    await waitFor(() => Boolean(shadow.activeElement?.matches('button[data-action="close-local-help"]')));
    const fab = shadow.querySelector<HTMLElement>('.tahrir-fab')!;
    fab.focus();
    await waitFor(() => Boolean(shadow.activeElement?.closest('.tahrir-local-help')));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitFor(() => dialog.hidden);
    expect(win.hasAttribute('inert')).toBe(false);
    await waitFor(() => shadow.activeElement === trigger);
  });

  it('restores the previous chapter on a failed chapter load and retries the failed chapter', async () => {
    let failSecond = true;
    const qmdSecond = '# Second chapter\n\nSecond chapter text.\n';
    const notebookSecond = {
      nbformat: 4,
      nbformat_minor: 5,
      cells: [{ cell_type: 'markdown', source: '# Second chapter\n\nSecond chapter text.' }],
    };
    const manifest = {
      ...MANIFEST,
      chapters: [
        MANIFEST.chapters[0],
        {
          id: 'second',
          title: 'Second chapter',
          qmdPath: 'second.qmd',
          qmdUrl: 'qmd/second.qmd',
          ipynbUrl: 'preview/second.ipynb',
          htmlPath: 'second.html',
        },
      ],
    };
    installStaticFetch((url) => {
      if (url.endsWith('/manifest.json')) return jsonResponse(manifest);
      if (url.endsWith('/qmd/second.qmd')) {
        return failSecond ? new Response('nope', { status: 500 }) : textResponse(qmdSecond);
      }
      if (url.endsWith('/preview/second.ipynb')) return jsonResponse(notebookSecond);
      return null;
    });
    const host = mount();
    const shadow = await openAndLoad(host);
    const select = shadow.querySelector<HTMLSelectElement>('.tahrir-chapter')!;
    select.value = 'second';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => shadow.querySelector('.tahrir-banner')?.textContent?.includes('Unable to load chapter'));
    expect(shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value).toBe(QMD);
    expect(shadow.querySelector<HTMLSelectElement>('.tahrir-chapter')?.value).toBe('chapter');
    expect(shadow.querySelector('[data-action="retry-init"]')).toBeTruthy();
    failSecond = false;
    shadow.querySelector<HTMLButtonElement>('[data-action="retry-init"]')?.click();
    await waitFor(() => shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value === qmdSecond);
    expect(shadow.querySelector<HTMLSelectElement>('.tahrir-chapter')?.value).toBe('second');
  });

  it('rejects and clears stale drafts before loading', async () => {
    installStaticFetch();
    const projectId = `test-${Math.random().toString(36).slice(2)}`;
    const key = draftKey(projectId, 'chapter');
    const oldDate = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    await new DraftStore(draftDatabaseName(projectId)).put({
      key,
      projectId,
      chapterId: 'chapter',
      qmdPath: 'chapter.qmd',
      text: 'STALE DRAFT TEXT',
      baseText: 'base',
      updatedAt: oldDate,
      threadId: 'abcd1234',
      submissions: [],
    });
    const host = mount({ projectId });
    const shadow = await openAndLoad(host);
    expect(shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')?.value).toBe(QMD);
    for (let i = 0; i < 50 && (await new DraftStore(draftDatabaseName(projectId)).get(key)); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(await new DraftStore(draftDatabaseName(projectId)).get(key)).toBeUndefined();
  });

  it('shows only one sign-in control when gateway login is available', async () => {
    installStaticFetch((url) => {
      if (url === 'http://localhost:8788/healthz') return jsonResponse({ ok: true, oauthConfigured: true });
      if (url === 'http://localhost:8788/auth/session') return jsonResponse({ authenticated: false });
      return null;
    });
    const host = mount({ gatewayUrl: 'http://localhost:8788' });
    await waitFor(() => host.shadowRoot?.querySelector('.tahrir-account')?.textContent?.includes('Not signed in'));
    const shadow = await openAndLoad(host);
    expect(shadow.querySelectorAll('[data-action="sign-in"]')).toHaveLength(1);
    expect(shadow.querySelector('.tahrir-account [data-action="sign-in"]')).toBeNull();
  });

  it('keeps modal focus inside the open window and does not hijack plain Tab in the editor', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const fab = shadow.querySelector<HTMLElement>('.tahrir-fab')!;
    fab.focus();
    await waitFor(() => Boolean(shadow.activeElement?.closest('.tahrir-window')));
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    editor.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    editor.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(editor.value).toBe(QMD);
  });

  it('focuses Cancel initially and keeps the preview open with a fallback link when popup is blocked', async () => {
    installStaticFetch();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const host = mount();
    const shadow = await openAndLoad(host);
    await editAndWait(shadow, `${QMD}\nBlocked popup edit.\n`);
    shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    const cancel = shadow.querySelector<HTMLButtonElement>('.tahrir-submit-preview-actions [data-action="cancel-submit"]');
    await waitFor(() => shadow.activeElement === cancel);
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    const fallback = await waitFor(() => shadow.querySelector<HTMLAnchorElement>('.tahrir-preview-fallback'));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(fallback.href).toContain('https://github.com/alice/book/issues/new');
    expect(shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden).toBe(false);
    expect(shadow.querySelector('.tahrir-submit-preview-error')?.textContent).toContain('blocked');
  });

  it('restores focus to the menu trigger after cancelling a menu-launched preview', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    const editor = shadow.querySelector<HTMLTextAreaElement>('.tahrir-editor')!;
    const phrase = 'Second paragraph after the code.';
    const start = editor.value.indexOf(phrase);
    editor.setSelectionRange(start, start + phrase.length);
    editor.dispatchEvent(new Event('select', { bubbles: true }));
    shadow.querySelector<HTMLButtonElement>('[data-action="toggle-pr-menu"]')?.click();
    const item = await waitFor(() => shadow.querySelector<HTMLButtonElement>('[data-action="submit-highlighted-issue"]'));
    item.focus();
    item.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    shadow.querySelector<HTMLButtonElement>('.tahrir-submit-preview-actions [data-action="cancel-submit"]')?.click();
    await waitFor(() => shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    await waitFor(() => shadow.activeElement === shadow.querySelector('[aria-controls="tahrir-pr-menu"]'));
  });

  it('reports validation errors per field without marking both inputs invalid', async () => {
    installStaticFetch();
    const host = mount();
    const shadow = await openAndLoad(host);
    await editAndWait(shadow, `${QMD}\nValidation edit.\n`);
    shadow.querySelector<HTMLButtonElement>('[data-action="submit-issue"]')?.click();
    await waitFor(() => !shadow.querySelector<HTMLElement>('.tahrir-submit-preview')?.hidden);
    const title = shadow.querySelector<HTMLInputElement>('.tahrir-submit-preview-title-input')!;
    const body = shadow.querySelector<HTMLTextAreaElement>('.tahrir-submit-preview-body-input')!;
    const statusBefore = shadow.querySelector('.tahrir-status')?.textContent;
    title.value = '   ';
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() => shadow.querySelector('#tahrir-submit-preview-title-error')?.textContent === 'Title is required.');
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(body.getAttribute('aria-invalid')).toBe('false');
    expect(shadow.querySelector('.tahrir-status')?.textContent).toBe(statusBefore);
    title.value = 'Valid title';
    title.dispatchEvent(new Event('input', { bubbles: true }));
    body.value = 'x'.repeat(20001);
    shadow.querySelector<HTMLButtonElement>('[data-action="confirm-submit"]')?.click();
    await waitFor(() =>
      shadow.querySelector('#tahrir-submit-preview-body-error')?.textContent?.includes('at most 20000'),
    );
    expect(title.getAttribute('aria-invalid')).toBe('false');
    expect(body.getAttribute('aria-invalid')).toBe('true');
  });

  it('marks page background inert while open and supports mobile tab arrow focus', async () => {
    installStaticFetch();
    const sibling = document.createElement('main');
    sibling.textContent = 'Book page';
    document.body.append(sibling);
    const host = mount();
    const shadow = await openAndLoad(host);
    expect(sibling.hasAttribute('inert')).toBe(true);
    const mobileTabs = shadow.querySelector<HTMLElement>('.tahrir-mobile-tabs')!;
    mobileTabs.style.display = 'flex';
    const sourceTab = shadow.querySelector<HTMLButtonElement>('#tahrir-mobile-source-tab')!;
    sourceTab.focus();
    sourceTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await waitFor(() => shadow.activeElement === shadow.querySelector('#tahrir-mobile-preview-tab'));
    expect(shadow.querySelector('#tahrir-mobile-preview-tab')?.getAttribute('aria-selected')).toBe('true');
    shadow.querySelector<HTMLButtonElement>('[data-action="close"]')?.click();
    expect(sibling.hasAttribute('inert')).toBe(false);
    sibling.remove();
  });
});
