#!/usr/bin/env bun
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoUrl = 'https://github.com/mohdibntarek/tahrir';
const siteOrigin = 'https://mohdibntarek.github.io';

function normalizeBasePath(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed || trimmed === '/') return '';
  const normalized = `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
  if (!/^\/[A-Za-z0-9._~/-]*$/.test(normalized) || normalized.includes('//') || normalized.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error(`DOCS_BASE_PATH must be a safe path such as /tahrir (got: ${trimmed})`);
  }
  return normalized;
}

export const DOC_PAGES = [
  {
    id: 'home',
    source: 'docs/index.md',
    route: '/',
    title: 'Tahrir documentation',
    kind: 'home',
  },
  {
    id: 'user',
    source: 'docs/user-guide.md',
    route: '/user/',
    title: 'User documentation',
    kind: 'user',
  },
  {
    id: 'developer',
    source: 'docs/development.md',
    route: '/developer/',
    title: 'Developer documentation',
    kind: 'developer',
  },
  {
    id: 'embedding',
    source: 'docs/embedding.md',
    route: '/developer/embedding/',
    title: 'Embedding in a Quarto book',
    kind: 'developer',
  },
  {
    id: 'gateway',
    source: 'docs/gateway.md',
    route: '/developer/gateway/',
    title: 'Running the gateway',
    kind: 'developer',
  },
  {
    id: 'github',
    source: 'docs/github.md',
    route: '/developer/github/',
    title: 'GitHub integration',
    kind: 'developer',
  },
  {
    id: 'deployment',
    source: 'docs/deployment.md',
    route: '/developer/deployment/',
    title: 'Deploying Tahrir',
    kind: 'developer',
  },
];

const DOC_ROUTES = new Map([
  ['index.md', '/'],
  ['README.md', '/'],
  ['user-guide.md', '/user/'],
  ['development.md', '/developer/'],
  ['embedding.md', '/developer/embedding/'],
  ['gateway.md', '/developer/gateway/'],
  ['github.md', '/developer/github/'],
  ['deployment.md', '/developer/deployment/'],
]);

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

export function slugifyHeading(text) {
  return text
    .toLowerCase()
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function rewriteHref(href, page, basePath = '') {
  if (!href) return href;
  if (/^(?:[a-z]+:)?\/\//i.test(href) || href.startsWith('#') || href.startsWith('mailto:')) return href;
  const [rawPath, hash = ''] = href.split('#');
  const suffix = hash ? `#${hash}` : '';
  if (!rawPath) return href;
  if (rawPath.startsWith('../')) {
    const repoPath = normalize(join(dirname(page.source), rawPath)).replace(/\\/g, '/');
    const clean = repoPath.replace(/^\.\.\//, '');
    const cleanFile = clean.split('?')[0];
    if (!existsSync(join(rootDir, cleanFile))) {
      throw new Error(`Broken repository link in ${page.source}: ${href}`);
    }
    const isFile = /\.[a-z0-9]+$/i.test(cleanFile);
    return `${repoUrl}/${isFile ? 'blob' : 'tree'}/main/${clean}${suffix}`;
  }
  const resolved = normalize(join(dirname(page.source), rawPath)).replace(/\\/g, '/');
  if (resolved.startsWith('docs/')) {
    const local = resolved.slice('docs/'.length);
    const route = DOC_ROUTES.get(local);
    if (route) return `${basePath}${route}${suffix}`;
  }
  if (/\.md$/i.test(rawPath)) {
    const route = DOC_ROUTES.get(rawPath.replace(/^\.\//, ''));
    if (route) return `${basePath}${route}${suffix}`;
  }
  if (!rawPath.startsWith('/')) {
    const direct = join(rootDir, resolved);
    if (!existsSync(direct)) {
      throw new Error(`Broken relative link in ${page.source}: ${href}`);
    }
  }
  return href;
}

function createMarkdown() {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks: false });
  md.core.ruler.push('tahrir_heading_ids', (state) => {
    const seen = new Map();
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].type !== 'heading_open') continue;
      const inline = tokens[i + 1];
      const base = slugifyHeading(inline?.content ?? '') || 'section';
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      const id = count === 0 ? base : `${base}-${count}`;
      tokens[i].attrSet('id', id);
    }
  });
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = token.attrGet('href');
    let external = false;
    if (href) {
      const rewritten = rewriteHref(href, env.page, env.basePath ?? '');
      token.attrSet('href', rewritten);
      if (/^https?:\/\//i.test(rewritten) && !rewritten.startsWith(env.siteOrigin)) {
        token.attrSet('target', '_blank');
        token.attrSet('rel', 'noopener noreferrer');
        external = true;
      }
    }
    env.linkStack = env.linkStack ?? [];
    env.linkStack.push(external);
    return self.renderToken(tokens, idx, options);
  };
  md.renderer.rules.link_close = (tokens, idx, options, env, self) => {
    const external = env.linkStack?.pop() ?? false;
    const rendered = self.renderToken(tokens, idx, options);
    if (!external) return rendered;
    return rendered.replace(/<\/a>\s*$/, '<span class="sr-only"> (opens in a new tab)</span></a>');
  };
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>';
  md.renderer.rules.table_close = () => '</table></div>';
  return md;
}

function pageHref(route) {
  return route;
}

function navLink(item, page, basePath) {
  const active = item.id === page.id;
  return `<a href="${basePath}${pageHref(item.route)}" class="${active ? 'is-active' : ''}"${active ? ' aria-current="page"' : ''}>${escapeHtml(item.title)}</a>`;
}

function renderShell(page, content, allPages, basePath = '') {
  const userPages = allPages.filter((item) => item.kind === 'user');
  const developerPages = allPages.filter((item) => item.kind === 'developer');
  const sidebar = `<aside class="sidebar">
      <nav class="sidebar-nav" aria-label="Documentation">
        <div class="sidebar-section">
          <p class="sidebar-heading">User documentation</p>
          ${userPages.map((item) => navLink(item, page, basePath)).join('\n          ')}
        </div>
        <div class="sidebar-section">
          <p class="sidebar-heading">Developer documentation</p>
          ${developerPages.map((item) => navLink(item, page, basePath)).join('\n          ')}
        </div>
        <div class="sidebar-note">
          Tahrir is MIT-licensed. <a href="${repoUrl}" target="_blank" rel="noopener noreferrer">View source on GitHub<span class="sr-only"> (opens in a new tab)</span></a>.
        </div>
      </nav>
    </aside>`;
  const mainClass = page.kind === 'home' ? 'home' : '';
  const description = `${page.title} — Tahrir, a local-first review window for Quarto books and static publications.`;
  const userActive = page.kind === 'user' ? ' class="is-active" aria-current="page"' : '';
  const developerCurrent =
    page.kind === 'developer' ? (page.id === 'developer' ? 'page' : 'location') : null;
  const developerActive = developerCurrent ? ` class="is-active" aria-current="${developerCurrent}"` : '';
  const brandCurrent = page.kind === 'home' ? ' aria-current="page"' : '';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#0b7a5a">
  <meta name="description" content="${escapeHtml(description)}">
  <title>${escapeHtml(page.title)} · Tahrir</title>
  <link rel="stylesheet" href="${basePath}/assets/docs.css">
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <header class="site-header">
    <a class="site-brand" href="${basePath}/"${brandCurrent}><span class="site-brand-dot" aria-hidden="true"></span>Tahrir</a>
    <nav class="site-nav" aria-label="Primary">
      <a href="${basePath}/user/"${userActive}>User docs</a>
      <a href="${basePath}/developer/"${developerActive}>Developer docs</a>
      <a class="external" href="${repoUrl}" target="_blank" rel="noopener noreferrer">GitHub <span aria-hidden="true">↗</span><span class="sr-only"> (opens in a new tab)</span></a>
    </nav>
  </header>
  <div class="layout">
    ${sidebar}
    <main id="main-content" class="${mainClass}" tabindex="-1"><article class="docs-content">${content}</article></main>
  </div>
  <footer class="site-footer">
    Tahrir documentation · <a href="${repoUrl}" target="_blank" rel="noopener noreferrer">GitHub repository<span class="sr-only"> (opens in a new tab)</span></a> · <a href="${repoUrl}/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT License<span class="sr-only"> (opens in a new tab)</span></a>
  </footer>
</body>
</html>
`;
}

function renderHome(md, pages, page, basePath = '') {
  const source = readFileSync(join(rootDir, page.source), 'utf8');
  const intro = md.render(source, { page, basePath, siteOrigin, linkStack: [] });
  const user = pages.find((item) => item.id === 'user');
  const cards = `<div class="doc-cards">
    <section class="doc-card">
      <h2>User documentation</h2>
      <p>Reviewer guide for opening the window, editing qmd, navigating source and preview, drafts, previews, highlighted-text issues, PRs and troubleshooting.</p>
      <div class="card-links">
        <a class="card-link" href="${basePath}${pageHref(user.route)}">Open user guide</a>
      </div>
    </section>
    <section class="doc-card">
      <h2>Developer documentation</h2>
      <p>Architecture, embedding in Quarto books, gateway deployment, GitHub integration, tests and local development workflow.</p>
      <div class="card-links">
        <a class="card-link" href="${basePath}/developer/">Start developing</a>
        <a class="card-secondary" href="${basePath}/developer/embedding/">Embedding</a>
        <a class="card-secondary" href="${basePath}/developer/gateway/">Gateway</a>
        <a class="card-secondary" href="${basePath}/developer/github/">GitHub</a>
      </div>
    </section>
  </div>`;
  return `${intro}\n${cards}`;
}

function extractIds(html) {
  const ids = new Set();
  for (const match of html.matchAll(/\bid=["']([^"']+)["']/g)) ids.add(match[1]);
  return ids;
}

function validateBuiltLinks(outDir, builtPages, basePath) {
  const routeToFile = new Map();
  const routeIds = new Map();
  for (const page of builtPages) {
    const file = page.route === '/' ? join(outDir, 'index.html') : join(outDir, page.route.replace(/^\/|\/$/g, ''), 'index.html');
    routeToFile.set(page.route, file);
    routeIds.set(page.route, extractIds(readFileSync(file, 'utf8')));
  }
  const broken = [];
  for (const page of builtPages) {
    const html = readFileSync(routeToFile.get(page.route), 'utf8');
    for (const match of html.matchAll(/\bhref=["']([^"']+)["']/g)) {
      const rawHref = match[1].replace(/&amp;/g, '&');
      if (!rawHref || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(rawHref)) continue;
      if (rawHref.startsWith('#')) {
        const anchor = rawHref.slice(1);
        if (anchor && !routeIds.get(page.route).has(anchor)) broken.push(`${page.route} -> ${rawHref}`);
        continue;
      }
      if (basePath && !rawHref.startsWith(`${basePath}/`) && rawHref !== basePath) continue;
      const internal = basePath ? rawHref.slice(basePath.length) || '/' : rawHref;
      if (!internal.startsWith('/')) continue;
      const [pathPart, anchor = ''] = internal.split('#');
      if (pathPart.startsWith('/assets/')) {
        const asset = resolve(outDir, `.${pathPart}`);
        if (!asset.startsWith(`${resolve(outDir)}${sep}`) || !existsSync(asset)) broken.push(`${page.route} -> ${rawHref}`);
        continue;
      }
      const route = pathPart.endsWith('/') ? pathPart : pathPart.endsWith('.html') ? pathPart.replace(/[^/]*$/, '').replace(/\/?$/, '/') || '/' : `${pathPart}/`;
      if (!routeToFile.has(route)) {
        broken.push(`${page.route} -> ${rawHref}`);
        continue;
      }
      if (anchor && !routeIds.get(route).has(anchor)) broken.push(`${page.route} -> ${rawHref}`);
    }
  }
  if (broken.length > 0) throw new Error(`Broken internal documentation links:\n${broken.join('\n')}`);
}

export function buildDocs(options = {}) {
  const outDir = resolve(options.outDir ?? join(rootDir, '.docs-site'));
  const basePath = normalizeBasePath(options.basePath ?? process.env.DOCS_BASE_PATH ?? '');
  const pages = DOC_PAGES;
  const md = createMarkdown();
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'assets'), { recursive: true });
  copyFileSync(join(rootDir, 'scripts', 'docs.css'), join(outDir, 'assets', 'docs.css'));

  for (const page of pages) {
    const sourcePath = join(rootDir, page.source);
    let content;
    if (page.kind === 'home') {
      content = renderHome(md, pages, page, basePath);
    } else {
      const source = readFileSync(sourcePath, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
      content = md.render(source, { page, basePath, siteOrigin, linkStack: [] });
    }
    const html = renderShell(page, content, pages, basePath);
    const routeDir = page.route === '/' ? outDir : join(outDir, page.route.replace(/^\/|\/$/g, ''));
    mkdirSync(routeDir, { recursive: true });
    writeFileSync(join(routeDir, 'index.html'), html);
  }
  validateBuiltLinks(outDir, pages, basePath);
  return { outDir, pages };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = buildDocs();
  console.log(`Built Tahrir docs in ${result.outDir} (${result.pages.length} pages)`);
}
