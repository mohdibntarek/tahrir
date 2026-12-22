import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import temml from 'temml';
import { headingSlug } from './fuzzy';
import type { NotebookCell, NotebookDocument, NotebookOutput } from './types';

const markdown = new MarkdownIt({ html: true, linkify: false, breaks: false });
const SAFE_URL = /^(https?:|mailto:|#|\/(?![/\\])|\.\/|\.\.\/)/i;
const MATH_TOKEN_PREFIX = 'TAHRIRMATHTOKEN';
const MATH_TOKEN_SUFFIX = 'ENDTOKEN';

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

function findUnescaped(text: string, needle: string, from: number): number {
  let pos = from;
  while ((pos = text.indexOf(needle, pos)) !== -1) {
    if (!isEscaped(text, pos)) return pos;
    pos += needle.length;
  }
  return -1;
}

function encodeMathToken(tex: string, displayMode: boolean): string {
  const bytes = new TextEncoder().encode(tex);
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `${MATH_TOKEN_PREFIX}${displayMode ? 'D' : 'I'}${hex}${MATH_TOKEN_SUFFIX}`;
}

function decodeMathToken(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

/**
 * Replaces TeX math spans with inert text tokens before Markdown-it runs.
 * Markdown-it would otherwise interpret TeX syntax (backslash escapes, setext
 * headings from standalone `=` lines, emphasis) and corrupt the math source.
 */
export function protectMathInMarkdown(source: string): string {
  let out = '';
  let i = 0;
  let lineStart = true;
  while (i < source.length) {
    if (lineStart) {
      const fence = /^( {0,3})(`{3,}|~{3,})/.exec(source.slice(i));
      if (fence) {
        const fenceChar = fence[2][0];
        const fenceLength = fence[2].length;
        const firstNewline = source.indexOf('\n', i + fence[0].length);
        let end = source.length;
        if (firstNewline !== -1) {
          const closeRe = new RegExp(`^ {0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLength},}\\s*$`);
          let lineBegin = firstNewline + 1;
          while (lineBegin <= source.length) {
            const nextNewline = source.indexOf('\n', lineBegin);
            const lineEnd = nextNewline === -1 ? source.length : nextNewline;
            if (closeRe.test(source.slice(lineBegin, lineEnd))) {
              end = nextNewline === -1 ? source.length : nextNewline + 1;
              break;
            }
            if (nextNewline === -1) break;
            lineBegin = nextNewline + 1;
          }
        }
        out += source.slice(i, end);
        i = end;
        lineStart = i === 0 || source[i - 1] === '\n';
        continue;
      }
    }
    const ch = source[i];
    if (ch === '`' && !isEscaped(source, i)) {
      let tickCount = 1;
      while (source[i + tickCount] === '`') tickCount += 1;
      const ticks = '`'.repeat(tickCount);
      let pos = i + tickCount;
      let close = -1;
      while ((pos = source.indexOf(ticks, pos)) !== -1) {
        if (source[pos - 1] !== '`' && source[pos + tickCount] !== '`') {
          close = pos;
          break;
        }
        pos += tickCount;
      }
      if (close !== -1) {
        const end = close + tickCount;
        out += source.slice(i, end);
        i = end;
        lineStart = out.endsWith('\n');
        continue;
      }
      out += ticks;
      i += tickCount;
      lineStart = false;
      continue;
    }
    if (ch === '$' && !isEscaped(source, i)) {
      if (source[i + 1] === '$') {
        const close = findUnescaped(source, '$$', i + 2);
        if (close !== -1) {
          out += encodeMathToken(source.slice(i + 2, close), true);
          i = close + 2;
          lineStart = false;
          continue;
        }
      } else {
        let j = i + 1;
        while (j < source.length && source[j] !== '\n') {
          if (source[j] === '$' && !isEscaped(source, j)) break;
          j += 1;
        }
        if (j < source.length && source[j] === '$' && j > i + 1) {
          out += encodeMathToken(source.slice(i + 1, j), false);
          i = j + 1;
          lineStart = false;
          continue;
        }
      }
    }
    out += ch;
    lineStart = ch === '\n';
    i += 1;
  }
  return out;
}

function sourceText(source: string | string[] | undefined): string {
  if (Array.isArray(source)) return source.join('');
  return typeof source === 'string' ? source : '';
}

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'textarea',
      'select',
      'option',
      'meta',
      'link',
      'base',
      'area',
      'map',
      'track',
    ],
    FORBID_ATTR: ['style', 'srcset', 'formaction', 'xlink:href', 'background', 'class', 'id', 'name', 'data-action', 'data-candidate'],
  });
}

function isSafePreviewMediaUrl(raw: string, allowDataImage: boolean): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (allowDataImage && /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);/i.test(value)) return true;
  try {
    const parsed = new URL(value, window.location.href);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function hardenPreviewMedia(root: ParentNode): void {
  root.querySelectorAll('[background]').forEach((el) => el.removeAttribute('background'));
  root.querySelectorAll('img, video, audio, source, track').forEach((media) => {
    const tag = media.tagName.toLowerCase();
    const allowDataImage = tag === 'img' || tag === 'source';
    for (const attr of ['src', 'poster']) {
      const value = media.getAttribute(attr);
      if (value !== null && !isSafePreviewMediaUrl(value, allowDataImage)) media.removeAttribute(attr);
    }
    media.setAttribute('referrerpolicy', 'no-referrer');
    if (tag === 'img') media.setAttribute('loading', 'lazy');
  });
}

export function renderMarkdownSafe(source: string): string {
  return sanitize(markdown.render(protectMathInMarkdown(source)));
}

/**
 * Second sanitization pass over already-rendered preview markup. The preview is
 * built as DOM and then serialized and re-inserted with v-html, which is a
 * round trip where mutation-XSS tricks could reappear. Re-sanitizing here keeps
 * the classes, ARIA attributes, data attributes and MathML the UI relies on,
 * but drops anything executable.
 */
export function sanitizePreviewMarkup(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'option', 'meta', 'link', 'base'],
    FORBID_ATTR: ['srcset', 'formaction'],
  });
}

function buildMathNode(tex: string, displayMode: boolean): HTMLElement | null {
  const trimmed = tex.trim();
  if (!trimmed) return null;
  try {
    const html = temml.renderToString(trimmed, { displayMode, throwOnError: false, trust: false });
    const template = document.createElement('template');
    template.innerHTML = html;
    const wrapper = document.createElement('span');
    wrapper.className = displayMode ? 'tahrir-math tahrir-math-display' : 'tahrir-math tahrir-math-inline';
    wrapper.dataset.tex = trimmed;
    wrapper.append(template.content);
    return wrapper;
  } catch {
    return null;
  }
}

/**
 * Renders TeX math written as `$...$` or `$$...$$` into safe MathML via Temml.
 * This runs after the Markdown HTML has been sanitized, and only touches text
 * nodes outside code, preformatted blocks and existing MathML.
 */
export function annotateHeadingAnchors(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((heading) => {
    const slug = headingSlug(heading.textContent ?? '');
    if (slug) heading.dataset.anchorId = slug;
  });
}

export function enhanceMathInElement(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('pre, code, math, script, style, textarea, .tahrir-math')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

  const processInline = (text: string, fragment: DocumentFragment): boolean => {
    const re = /(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g;
    let changed = false;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text))) {
      if (match.index > last) fragment.append(document.createTextNode(text.slice(last, match.index)));
      const node = buildMathNode(match[1], false);
      if (node) {
        fragment.append(node);
        changed = true;
      } else {
        fragment.append(document.createTextNode(match[0]));
      }
      last = match.index + match[0].length;
    }
    if (last < text.length) fragment.append(document.createTextNode(text.slice(last)));
    return changed;
  };

  const processRawMath = (data: string, fragment: DocumentFragment): boolean => {
    const displayRe = /\$\$([\s\S]+?)\$\$/g;
    let changed = false;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = displayRe.exec(data))) {
      if (match.index > last) changed = processInline(data.slice(last, match.index), fragment) || changed;
      const math = buildMathNode(match[1], true);
      if (math) {
        fragment.append(math);
        changed = true;
      } else {
        fragment.append(document.createTextNode(match[0]));
      }
      last = match.index + match[0].length;
    }
    if (last < data.length) changed = processInline(data.slice(last), fragment) || changed;
    return changed;
  };

  const processMathText = (data: string, fragment: DocumentFragment): boolean => {
    const tokenRe = new RegExp(`${MATH_TOKEN_PREFIX}([DI])([0-9a-f]+)${MATH_TOKEN_SUFFIX}`, 'g');
    let changed = false;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(data))) {
      if (match.index > last) changed = processRawMath(data.slice(last, match.index), fragment) || changed;
      const math = buildMathNode(decodeMathToken(match[2]), match[1] === 'D');
      if (math) {
        fragment.append(math);
        changed = true;
      } else {
        fragment.append(document.createTextNode(match[0]));
      }
      last = match.index + match[0].length;
    }
    if (last < data.length) changed = processRawMath(data.slice(last), fragment) || changed;
    return changed;
  };

  for (const node of textNodes) {
    const data = node.data;
    if (!data.includes('$') && !data.includes(MATH_TOKEN_PREFIX)) continue;
    const fragment = document.createDocumentFragment();
    if (processMathText(data, fragment)) node.replaceWith(fragment);
  }
}

function validateUrl(raw: string): string | null {
  try {
    const url = new URL(raw, window.location.href);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function parseNotebook(input: unknown): NotebookDocument {
  let doc: unknown = input;
  if (typeof input === 'string') doc = JSON.parse(input);
  if (!doc || typeof doc !== 'object' || !Array.isArray((doc as { cells?: unknown }).cells)) {
    throw new Error('Invalid notebook: missing cells array');
  }
  const raw = doc as { cells: Array<Record<string, unknown>>; metadata?: Record<string, unknown>; nbformat?: number; nbformat_minor?: number };
  const cells: NotebookCell[] = raw.cells.map((cell) => ({
    id: typeof cell.id === 'string' ? cell.id : undefined,
    cell_type:
      cell.cell_type === 'markdown' || cell.cell_type === 'code' || cell.cell_type === 'raw'
        ? cell.cell_type
        : 'raw',
    source: sourceText(cell.source as string | string[] | undefined),
    metadata: (cell.metadata as Record<string, unknown> | undefined) ?? {},
    outputs: Array.isArray(cell.outputs) ? (cell.outputs as NotebookOutput[]) : [],
    execution_count: typeof cell.execution_count === 'number' ? cell.execution_count : null,
  }));
  return { cells, metadata: raw.metadata, nbformat: raw.nbformat, nbformat_minor: raw.nbformat_minor };
}

function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('');
  return typeof value === 'string' ? value : '';
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function appendTextOutput(parent: HTMLElement, text: string, className = 'tahrir-output-text'): void {
  const pre = document.createElement('pre');
  pre.className = className;
  pre.textContent = text;
  parent.append(pre);
}

function appendImageOutput(parent: HTMLElement, mime: string, raw: string): boolean {
  if (mime === 'image/svg+xml') {
    if (!raw.trim()) return false;
    const img = document.createElement('img');
    img.className = 'tahrir-output-image';
    img.alt = 'Notebook output';
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}`;
    parent.append(img);
    return true;
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) return false;
  const img = document.createElement('img');
  img.className = 'tahrir-output-image';
  img.alt = 'Notebook output';
  img.src = `data:${mime};base64,${raw.replace(/\s+/g, '')}`;
  parent.append(img);
  return true;
}

function appendOutput(parent: HTMLElement, output: NotebookOutput): void {
  const el = document.createElement('div');
  el.className = 'tahrir-output';
  const type = output.output_type ?? '';

  if (type === 'stream') {
    appendTextOutput(el, textOf(output.text));
  } else if (type === 'error') {
    const traceback = (output.traceback ?? []).map(stripAnsi).join('\n');
    appendTextOutput(el, `${traceback}${traceback ? '\n' : ''}${output.ename ?? 'Error'}: ${output.evalue ?? ''}`.trim(), 'tahrir-output-error');
  } else {
    const data = output.data ?? {};
    const html = textOf(data['text/html']);
    const md = textOf(data['text/markdown']);
    const plain = textOf(data['text/plain']);
    const latex = textOf(data['text/latex']);
    const javascript = textOf(data['application/javascript']);
    const jsonValue = data['application/json'];
    const images: Array<[string, string]> = [
      ['image/png', textOf(data['image/png'])],
      ['image/jpeg', textOf(data['image/jpeg'])],
      ['image/gif', textOf(data['image/gif'])],
      ['image/webp', textOf(data['image/webp'])],
      ['image/svg+xml', textOf(data['image/svg+xml'])],
    ];
    const image = images.find(([, value]) => value);
    let rendered = false;

    if (image && /^(image\/png|image\/jpeg|image\/gif|image\/webp|image\/svg\+xml)$/.test(image[0])) {
      rendered = appendImageOutput(el, image[0], image[1]);
    }
    if (!rendered && html) {
      const box = document.createElement('div');
      box.className = 'tahrir-output-html';
      box.innerHTML = sanitize(html);
      hardenPreviewMedia(box);
      el.append(box);
      rendered = true;
    }
    if (!rendered && md) {
      const box = document.createElement('div');
      box.className = 'tahrir-output-html';
      box.innerHTML = renderMarkdownSafe(md);
      hardenPreviewMedia(box);
      enhanceMathInElement(box);
      el.append(box);
      rendered = true;
    }
    if (!rendered && latex) {
      const box = document.createElement('div');
      box.className = 'tahrir-output-html';
      const math = buildMathNode(latex, true);
      if (math) {
        box.append(math);
        el.append(box);
      } else {
        appendTextOutput(el, latex);
      }
      rendered = true;
    }
    if (!rendered && javascript) {
      appendTextOutput(el, javascript);
      rendered = true;
    }
    if (!rendered && jsonValue !== undefined) {
      appendTextOutput(
        el,
        typeof jsonValue === 'string' ? jsonValue : JSON.stringify(jsonValue, null, 2),
      );
      rendered = true;
    }
    if (!rendered && plain) {
      appendTextOutput(el, plain);
      rendered = true;
    }
    if (!rendered) {
      const keys = Object.keys(data);
      if (keys.length > 0) {
        const box = document.createElement('div');
        box.className = 'tahrir-output-unsupported';
        box.textContent = `Output: ${keys.join(', ')}`;
        for (const key of keys) {
          const value = data[key];
          const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
          appendTextOutput(box, `[${key}]\n${text}`);
        }
        el.append(box);
      } else {
        appendTextOutput(el, type || 'unknown');
      }
    }
  }
  parent.append(el);
}

/**
 * Renders an ipynb JSON document as a read-only cell view. It deliberately
 * ignores any executable payload: no kernel, no contenteditable, no scripts.
 */
export function renderNotebook(
  container: HTMLElement,
  doc: NotebookDocument,
  options: { codeNotExecuted?: boolean } = {},
): void {
  container.replaceChildren();
  doc.cells.forEach((cell, index) => {
    const cellType = cell.cell_type === 'markdown' || cell.cell_type === 'code' ? cell.cell_type : 'raw';
    const article = document.createElement('article');
    article.className = `tahrir-cell ${cellType === 'markdown' ? 'tahrir-markdown-cell' : cellType === 'code' ? 'tahrir-code-cell' : 'tahrir-raw-cell'}`;
    article.dataset.cellIndex = String(index);
    article.tabIndex = 0;
    article.setAttribute('role', 'group');

    const meta = document.createElement('div');
    meta.className = 'tahrir-cell-meta';
    if (cellType === 'code') {
      const label = cell.id ? ` · ${cell.id}` : '';
      meta.textContent = `Code${label}`;
    } else if (cellType === 'markdown') {
      meta.textContent = 'Markdown';
    } else {
      meta.textContent = 'Raw';
    }
    article.append(meta);

    if (cellType === 'markdown') {
      const body = document.createElement('div');
      body.className = 'tahrir-cell-body tahrir-markdown-body';
      body.innerHTML = renderMarkdownSafe(sourceText(cell.source));
      // Remove any accidentally preserved scripts/event handlers (defense in depth).
      body.querySelectorAll('script, style, iframe, object, embed').forEach((node) => node.remove());
      hardenPreviewMedia(body);
      annotateHeadingAnchors(body);
      enhanceMathInElement(body);
      article.append(body);
    } else if (cellType === 'code') {
      const code = document.createElement('pre');
      code.className = 'tahrir-code-source';
      const codeEl = document.createElement('code');
      codeEl.textContent = sourceText(cell.source);
      code.append(codeEl);
      article.append(code);
      const cellOutputs = Array.isArray(cell.outputs) ? cell.outputs : [];
      if (options.codeNotExecuted && cellOutputs.length === 0) {
        const notice = document.createElement('div');
        notice.className = 'tahrir-code-not-executed';
        notice.textContent = 'Code not executed in this preview';
        article.append(notice);
      }
      if (cellOutputs.length > 0) {
        const outputs = document.createElement('div');
        outputs.className = 'tahrir-cell-outputs';
        for (const output of cellOutputs) appendOutput(outputs, output);
        article.append(outputs);
      }
    } else {
      const raw = document.createElement('pre');
      raw.className = 'tahrir-raw-cell';
      raw.textContent = sourceText(cell.source);
      article.append(raw);
    }

    const previewLabel = (meta.textContent || cellType).trim();
    const snippet = (sourceText(cell.source) || article.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    article.setAttribute('aria-label', `${previewLabel}${snippet ? `: ${snippet}` : ''}`);

    // Links inside preview must not navigate the book page accidentally.
    article.querySelectorAll('a[href], area[href]').forEach((link) => {
      const href = link.getAttribute('href') ?? '';
      if (!SAFE_URL.test(href)) {
        link.removeAttribute('href');
        return;
      }
      if (!href.startsWith('#') && !href.startsWith('mailto:')) {
        try {
          const parsed = new URL(href, window.location.href);
          if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
            link.removeAttribute('href');
            return;
          }
        } catch {
          link.removeAttribute('href');
          return;
        }
      }
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    });

    container.append(article);
  });
  if (doc.cells.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'tahrir-empty';
    empty.textContent = 'This notebook preview has no cells.';
    container.append(empty);
  }
}

function closestBlockText(target: Element): string | null {
  const block = target.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, table, pre');
  if (!block) return null;
  const text = block.textContent?.trim() ?? '';
  return text.length > 0 ? text : null;
}

/**
 * Returns the text that should be fuzzy-matched for a click inside a cell.
 * For prose clicks this is the visible paragraph; for code cells and outputs
 * it is the code source, which is what maps back to the qmd code chunk.
 */
export function notebookMatchText(cell: NotebookCell, clicked: Element | null): string {
  if (cell.cell_type !== 'markdown') return sourceText(cell.source);
  if (clicked) {
    // MathML textContent loses TeX structure (fractions, roots, subscripts), so
    // display-math clicks use the original TeX kept on the wrapper.
    const displayMath = clicked.closest('.tahrir-math-display');
    const tex = displayMath?.getAttribute('data-tex');
    if (tex) return tex;
    const blockText = closestBlockText(clicked);
    if (blockText) return blockText;
  }
  return sourceText(cell.source);
}

export { validateUrl };
