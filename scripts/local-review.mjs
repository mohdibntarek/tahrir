#!/usr/bin/env bun
/**
 * Localhost review setup for a public book repository.
 *
 * Clones (or updates) the book repository and folder, builds the Quarto book
 * with `--no-execute` by default, injects the standalone browser review bundle
 * into the built HTML, serves the book from one loopback origin and starts the
 * gateway on a separate loopback origin (same-site cookie isolation).
 *
 * Code-block execution is NOT enabled by default. Markdown-only edits render
 * locally in the browser without executing code. Pass `--local-execution` to
 * explicitly opt in to running the cloned book's code blocks with local Quarto.
 *
 * Usage:
 *   bun scripts/local-review.mjs --repo owner/name [--folder path/to/book]
 *     [--branch main] [--port 8787] [--gateway-port 8788]
 *     [--repo-dir ~/.cache/tahrir/owner-name]
 *     [--local-execution] [--no-build] [--no-open]
 */
import { execFileSync, spawn } from 'node:child_process';
import { isSafeRelativePath, isSafeRepoName, validGitBranchName } from './build-review-previews.mjs';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');

export { isSafeRelativePath, validGitBranchName } from './build-review-previews.mjs';

export function parseLocalReviewArgs(argv, env = process.env) {
  const raw = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) raw[name] = true;
    else {
      raw[name] = next;
      i += 1;
    }
  }
  const repo = typeof raw.repo === 'string' ? raw.repo : (env.GITHUB_REPOSITORY ?? '');
  const repoParts = typeof repo === 'string' ? repo.split('/') : [];
  if (repoParts.length !== 2 || !isSafeRepoName(repoParts[0]) || !isSafeRepoName(repoParts[1])) {
    throw new Error('--repo owner/name is required');
  }
  const folder =
    typeof raw.folder === 'string' ? raw.folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
  if (folder && !isSafeRelativePath(folder)) throw new Error('--folder must be a safe relative path inside the repository');
  const branch = typeof raw.branch === 'string' ? raw.branch.trim() : (env.TAHRIR_BRANCH ?? 'main').trim();
  if (!validGitBranchName(branch)) throw new Error('--branch must be a valid git branch name');
  const portText = typeof raw.port === 'string' ? raw.port : '8787';
  if (!/^\d+$/.test(portText)) throw new Error('--port must be an integer between 1 and 65535');
  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65534) {
    throw new Error('--port must be an integer between 1 and 65534');
  }
  const gatewayPortText = typeof raw['gateway-port'] === 'string' ? raw['gateway-port'] : String(port + 1);
  if (!/^\d+$/.test(gatewayPortText)) throw new Error('--gateway-port must be an integer between 1 and 65535');
  const gatewayPort = Number(gatewayPortText);
  if (!Number.isSafeInteger(gatewayPort) || gatewayPort < 1 || gatewayPort > 65535 || gatewayPort === port) {
    throw new Error('--gateway-port must be an integer between 1 and 65535 and different from --port');
  }
  const repoDir =
    typeof raw['repo-dir'] === 'string'
      ? resolve(raw['repo-dir'].replace(/^~/, homedir()))
      : join(homedir(), '.cache', 'tahrir', repo.replace(/[^A-Za-z0-9_.-]+/g, '-'));
  if (resolve(repoDir) === resolve('/')) throw new Error('--repo-dir must not be the filesystem root');
  return {
    repo,
    folder,
    branch,
    port,
    gatewayPort,
    repoDir,
    localExecution: Boolean(raw['local-execution']) || env.TAHRIR_LOCAL_EXECUTION === 'true',
    localAuth: Boolean(raw['local-auth']) || env.TAHRIR_LOCAL_AUTH === 'true',
    noBuild: Boolean(raw['no-build']),
    noOpen: Boolean(raw['no-open']),
  };
}

function globSafeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function buildLocalLoaderConfig(options) {
  const config = {
    projectId: `tahrir-local-${options.projectId ?? options.repo.replace('/', '-')}`,
    title: options.title ?? 'Review this book',
    manifestUrl: '/review/manifest.json',
    gatewayUrl: options.gatewayUrl ?? '/',
    previewEndpoint: options.previewEndpoint ?? '/api/preview',
  };
  return config;
}

/**
 * Injects/overrides the review window config immediately before an existing
 * tahrir-review.js script tag, or appends config + bundle before </body>.
 * Re-running the script replaces prior config/bundle tags instead of duplicating them.
 */
export function injectReviewLoader(html, config, nonce = '') {
  const nonceAttr = nonce ? ` nonce="${String(nonce).replace(/[^A-Za-z0-9+/_=-]/g, '')}"` : '';
  const configTag = `<script${nonceAttr}>window.TahrirReviewConfig = ${globSafeJson(config)};</script>`;
  const libraryTag = `<script src="/review/tahrir-review.js"${nonceAttr}></script>`;
  const libraryRe = /<script\b[^>]*\bsrc=["'][^"']*tahrir-review\.js["'][^>]*>\s*<\/script>/gi;
  const configRe = /<script\b[^>]*>\s*window\.TahrirReviewConfig\s*=[\s\S]*?<\/script>\s*/gi;
  let result = String(html).replace(configRe, '');
  let injected = false;
  result = result.replace(libraryRe, (tag) => {
    if (injected) return '';
    injected = true;
    return `${configTag}\n${tag}`;
  });
  if (injected) return result;
  const combined = `${configTag}\n${libraryTag}`;
  if (/<\/body>/i.test(result)) return result.replace(/<\/body>/i, `${combined}\n</body>`);
  return `${result}\n${combined}`;
}

export function prepareLocalBookHtml(html, config, nonce) {
  let cleaned = String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '');
  return injectReviewLoader(cleaned, config, nonce);
}

function localBookCsp(nonce, gatewayOrigin) {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "media-src 'self' https:",
    "font-src 'self' data:",
    `connect-src 'self' ${gatewayOrigin}`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function runGit(args, options = {}) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: options.timeout ?? 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function runBuilder(args, options = {}) {
  const env = { ...process.env };
  for (const key of [
    'TAHRIR_ALLOW_PROJECT_HOOKS',
    'TAHRIR_NO_EXECUTE',
    'TAHRIR_REPO',
    'TAHRIR_BRANCH',
    'TAHRIR_REPO_PREFIX',
    'GITHUB_REPOSITORY',
    'GITHUB_BASE_REF',
    'GITHUB_EVENT_PATH',
    'GITHUB_TOKEN',
    'GH_TOKEN',
  ]) {
    delete env[key];
  }
  return execFileSync('bun', args, {
    cwd: options.cwd ?? repoRoot,
    encoding: 'utf8',
    stdio: 'inherit',
    env,
    timeout: options.timeout ?? 20 * 60_000,
  });
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    timeout: options.timeout ?? 20 * 60_000,
    ...options,
  });
}

function hasFile(dir, name) {
  const target = join(dir, name);
  try {
    const info = lstatSync(target);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

function isInside(parent, child) {
  const normalizedParent = parent.endsWith(sep) ? parent.slice(0, -1) : parent;
  return child === normalizedParent || child.startsWith(`${normalizedParent}${sep}`);
}

function assertInsideReal(rootReal, candidate, label) {
  const resolved = resolve(candidate);
  if (!isInside(rootReal, resolved)) throw new Error(`${label} must stay inside ${rootReal}`);
  if (existsSync(resolved)) {
    const info = lstatSync(resolved);
    if (info.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link`);
    if (!isInside(rootReal, realpathSync(resolved))) throw new Error(`${label} resolves outside ${rootReal}`);
  } else {
    let current = resolved;
    while (!existsSync(current)) {
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const realAncestor = realpathSync(current);
    if (!isInside(rootReal, realAncestor)) throw new Error(`${label} resolves outside ${rootReal}`);
  }
  return resolved;
}

export function findQuartoBookDir(repoDir, folder) {
  const rootAbs = resolve(repoDir);
  if (!existsSync(rootAbs)) throw new Error(`Repository directory not found: ${rootAbs}`);
  const rootReal = realpathSync(rootAbs);
  if (!lstatSync(rootReal).isDirectory()) throw new Error(`Repository path is not a directory: ${rootAbs}`);
  if (folder) {
    if (!isSafeRelativePath(folder)) throw new Error('--folder must be a safe relative path');
    const candidate = resolve(rootAbs, folder);
    if (!isInside(rootAbs, candidate)) throw new Error(`--folder escapes the repository: ${folder}`);
    if (!existsSync(candidate)) throw new Error(`No _quarto.yml found in ${folder || repoDir}`);
    if (lstatSync(candidate).isSymbolicLink()) throw new Error(`--folder must not be a symbolic link: ${folder}`);
    const realCandidate = realpathSync(candidate);
    if (!isInside(rootReal, realCandidate) || !lstatSync(realCandidate).isDirectory()) {
      throw new Error(`--folder must resolve to a directory inside the repository: ${folder}`);
    }
    if (!hasFile(realCandidate, '_quarto.yml') && !hasFile(realCandidate, '_quarto.yaml')) {
      throw new Error(`No _quarto.yml found in ${folder || repoDir}`);
    }
    return candidate;
  }
  if (hasFile(rootReal, '_quarto.yml') || hasFile(rootReal, '_quarto.yaml')) return rootAbs;
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith('.') || ['node_modules', '_book', 'site_libs'].includes(entry)) continue;
      const full = join(dir, entry);
      let info;
      try {
        info = lstatSync(full);
      } catch {
        continue;
      }
      if (info.isSymbolicLink() || !info.isDirectory()) continue;
      const realFull = realpathSync(full);
      if (!isInside(rootReal, realFull)) continue;
      if (hasFile(realFull, '_quarto.yml') || hasFile(realFull, '_quarto.yaml')) found.push(full);
      else walk(full, depth + 1);
    }
  };
  walk(rootAbs, 0);
  if (found.length === 1) return found[0];
  if (found.length === 0) throw new Error(`No Quarto book found in ${repoDir}. Pass --folder path/to/book.`);
  throw new Error(`Multiple Quarto books found: ${found.map((dir) => relative(repoDir, dir)).join(', ')}. Pass --folder.`);
}

function parseGitHubRepoUrl(url) {
  const value = String(url ?? '').trim();
  let match = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) match = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(value);
  if (!match) match = /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

function ensureRepository(options) {
  const url = `https://github.com/${options.repo}.git`;
  if (existsSync(options.repoDir)) {
    const info = lstatSync(options.repoDir);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`--repo-dir must be a regular directory: ${options.repoDir}`);
  }
  if (existsSync(join(options.repoDir, '.git'))) {
    let remote = '';
    try {
      remote = runGit(['-C', options.repoDir, 'remote', 'get-url', 'origin'], { capture: true }).trim();
    } catch {
      remote = '';
    }
    if (parseGitHubRepoUrl(remote) !== options.repo.toLowerCase()) {
      throw new Error(
        `Existing clone in ${options.repoDir} does not point at https://github.com/${options.repo}. Remove that cache directory or pass a different --repo-dir.`,
      );
    }
    console.log(`Updating existing clone in ${options.repoDir}…`);
    runGit(['-C', options.repoDir, 'fetch', '--depth=1', 'origin', options.branch]);
    runGit(['-C', options.repoDir, 'checkout', '-q', '--detach', 'FETCH_HEAD']);
    return;
  }
  console.log(`Cloning ${options.repo} (${options.branch}) into ${options.repoDir}…`);
  runGit(['clone', '--depth=1', '--branch', options.branch, '--single-branch', '--', url, options.repoDir]);
}

function quartoInspectEnv() {
  const tempDir = tmpdir();
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME || homedir() || tempDir,
    TMPDIR: tempDir,
    TMP: tempDir,
    TEMP: tempDir,
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: process.env.LC_ALL ?? process.env.LANG ?? 'C.UTF-8',
    QUARTO_LOG_LEVEL: 'error',
  };
  if (process.platform === 'win32') {
    for (const key of [
      'SystemRoot',
      'SystemDrive',
      'ComSpec',
      'PATHEXT',
      'windir',
      'ProgramFiles',
      'ProgramFiles(x86)',
      'ProgramData',
      'NUMBER_OF_PROCESSORS',
      'OS',
      'PROCESSOR_ARCHITECTURE',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
      'HOMEDRIVE',
      'HOMEPATH',
    ]) {
      const value = process.env[key];
      if (value) env[key] = value;
    }
  }
  return env;
}

export function quartoOutputDir(bookDir) {
  const raw = run('quarto', ['inspect'], {
    cwd: bookDir,
    capture: true,
    env: quartoInspectEnv(),
    timeout: 120_000,
  });
  const inspected = JSON.parse(raw);
  const outputDir = inspected?.config?.project?.['output-dir'] ?? '_book';
  if (!isSafeRelativePath(String(outputDir))) {
    throw new Error(`Quarto project output-dir must be a safe relative directory inside the book: ${String(outputDir)}`);
  }
  return String(outputDir);
}

export function previewServerEnv(options, gatewayPort = options.gatewayPort ?? options.port + 1) {
  const env = { ...process.env };
  delete env.STATIC_DIR;
  delete env.ALLOW_UNSAFE_TOKEN_MODE;
  if (!options.localAuth) {
    for (const key of [
      'TAHRIR_GITHUB_TOKEN',
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'GITHUB_CLIENT_ID',
      'GITHUB_CLIENT_SECRET',
    ]) {
      delete env[key];
    }
  }
  env.HOST = '127.0.0.1';
  env.PORT = String(gatewayPort);
  env.PUBLIC_GATEWAY_URL = `http://localhost:${gatewayPort}`;
  env.ALLOWED_BOOK_ORIGINS = `http://localhost:${options.port}`;
  env.ALLOWED_REPOS = options.repo;
  delete env.COOKIE_SECURE;
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    env.SESSION_SECRET = randomBytes(32).toString('base64url');
  }
  env.ENABLE_LOCAL_PREVIEW = options.localExecution ? 'true' : 'false';
  return env;
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'darwin') child = spawn('open', [url], { stdio: 'ignore', detached: true });
    else if (process.platform === 'win32') {
      child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
      });
    } else child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening the browser is optional.
  }
}

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ipynb': 'application/json; charset=utf-8',
  '.qmd': 'text/markdown; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function createBookRequestHandler(staticDir, options = {}) {
  const rootReal = realpathSync(staticDir);
  return async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return new Response('Not found', { status: 404 });
    if (pathname.endsWith('/')) pathname += 'index.html';
    const segments = pathname.split('/');
    if (segments.some((segment) => segment === '.' || segment === '..' || segment.startsWith('.'))) {
      return new Response('Not found', { status: 404 });
    }
    const candidate = resolve(rootReal, `.${pathname}`);
    if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${sep}`)) return new Response('Not found', { status: 404 });
    try {
      const info = await lstat(candidate);
      if (!info.isFile()) return new Response('Not found', { status: 404 });
      const realTarget = await realpath(candidate);
      if (realTarget !== candidate || !isInside(rootReal, realTarget)) return new Response('Not found', { status: 404 });
      const body = request.method === 'HEAD' ? null : await readFile(realTarget);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': STATIC_MIME[extname(realTarget).toLowerCase()] ?? 'application/octet-stream',
          'Cache-Control': pathname.startsWith('/review/') ? 'no-cache' : 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          ...(options.csp ? { 'Content-Security-Policy': options.csp } : {}),
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  };
}

function startBookServer(staticDir, port, options = {}) {
  if (typeof Bun === 'undefined' || typeof Bun.serve !== 'function') {
    throw new Error('Starting the local book server requires Bun');
  }
  return Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch: createBookRequestHandler(staticDir, options),
  });
}

function collectHtmlFiles(staticDir) {
  const rootReal = realpathSync(staticDir);
  const htmlFiles = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith('.') || entry === 'review' || entry === 'site_libs' || entry === 'node_modules') continue;
      const full = join(dir, entry);
      let info;
      try {
        info = lstatSync(full);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        const realDir = realpathSync(full);
        if (isInside(rootReal, realDir)) walk(full);
      } else if (info.isFile() && entry.endsWith('.html')) {
        if (isInside(rootReal, realpathSync(full))) htmlFiles.push(full);
      }
    }
  };
  walk(rootReal);
  return htmlFiles;
}

function validateManifest(manifest, options, folderRel, staticDir) {
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.chapters) || manifest.chapters.length === 0) {
    throw new Error('Review manifest is missing chapters');
  }
  if (!manifest.repo || !isSafeRepoName(manifest.repo.owner) || !isSafeRepoName(manifest.repo.name)) {
    throw new Error('Review manifest is missing repository metadata; rerun without --no-build to rebuild previews.');
  }
  if (`${manifest.repo.owner}/${manifest.repo.name}`.toLowerCase() !== options.repo.toLowerCase()) {
    throw new Error(`Review manifest targets ${manifest.repo.owner}/${manifest.repo.name}, not ${options.repo}; rerun without --no-build or pass the matching --repo.`);
  }
  if (manifest.repo.defaultBranch !== options.branch) {
    throw new Error(`Review manifest targets branch ${manifest.repo.defaultBranch}, not ${options.branch}; rerun without --no-build or pass the matching --branch.`);
  }
  if ((manifest.bookFolder ?? '') !== (folderRel ?? '')) {
    throw new Error('Review manifest book folder does not match this checkout; rerun without --no-build or pass the matching --folder.');
  }
  for (const chapter of manifest.chapters) {
    if (!chapter || typeof chapter !== 'object') throw new Error('Review manifest contains an invalid chapter');
    if (typeof chapter.qmdPath !== 'string' || !isSafeRelativePath(chapter.qmdPath)) {
      throw new Error('Review manifest contains an invalid chapter qmdPath');
    }
    if (typeof chapter.qmdUrl !== 'string' || !isSafeRelativePath(chapter.qmdUrl)) {
      throw new Error('Review manifest contains an invalid chapter qmdUrl');
    }
    if (typeof chapter.ipynbUrl !== 'string' || !isSafeRelativePath(chapter.ipynbUrl)) {
      throw new Error('Review manifest contains an invalid chapter ipynbUrl');
    }
    if (chapter.htmlPath !== undefined && !isSafeRelativePath(chapter.htmlPath)) {
      throw new Error('Review manifest contains an unsafe chapter htmlPath');
    }
    if (!existsSync(join(staticDir, 'review', chapter.qmdUrl))) {
      throw new Error(`Review manifest qmd asset is missing: ${chapter.qmdUrl}. Rebuild previews.`);
    }
    if (!existsSync(join(staticDir, 'review', chapter.ipynbUrl))) {
      throw new Error(`Review manifest preview asset is missing: ${chapter.ipynbUrl}. Rebuild previews.`);
    }
  }
}

function main() {
  const options = parseLocalReviewArgs(process.argv.slice(2));
  ensureRepository(options);
  const repoDirReal = realpathSync(options.repoDir);
  const bookDir = findQuartoBookDir(repoDirReal, options.folder);
  const bookDirReal = realpathSync(bookDir);
  if (!isInside(repoDirReal, bookDirReal)) throw new Error('Book directory resolves outside the repository');
  const folderRel = relative(repoDirReal, bookDirReal).replace(/\\/g, '/');
  const outputDir = quartoOutputDir(bookDirReal);
  const staticDir = resolve(bookDirReal, outputDir);
  if (staticDir === bookDirReal) throw new Error('Quarto output-dir must not be the book directory itself');
  assertInsideReal(bookDirReal, staticDir, 'Quarto output directory');
  if (existsSync(staticDir) && !lstatSync(staticDir).isDirectory()) {
    throw new Error('Quarto output directory path exists and is not a directory');
  }
  const reviewDist = join(repoRoot, 'packages/review/dist/tahrir-review.js');
  if (!existsSync(reviewDist)) {
    console.log('Building Tahrir review browser bundle…');
    run('bun', ['run', '--filter', '@tahrir/review', 'build'], { cwd: repoRoot });
  }
  if (!options.noBuild) {
    const builderArgs = [
      'scripts/build-review-previews.mjs',
      '--book-dir',
      bookDirReal,
      '--static-dir',
      staticDir,
      '--repo',
      options.repo,
      '--branch',
      options.branch,
    ];
    if (folderRel) builderArgs.push('--repo-prefix', folderRel);
    if (!options.localExecution) builderArgs.push('--no-execute');
    runBuilder(builderArgs, { cwd: repoRoot });
  }
  if (!existsSync(join(staticDir, 'review', 'manifest.json'))) {
    throw new Error(`No review manifest found in ${staticDir}. Run without --no-build first.`);
  }
  const manifest = JSON.parse(readFileSync(join(staticDir, 'review', 'manifest.json'), 'utf8'));
  validateManifest(manifest, options, folderRel, staticDir);
  const bookOrigin = `http://localhost:${options.port}`;
  const gatewayOrigin = `http://localhost:${options.gatewayPort}`;
  const loaderConfig = buildLocalLoaderConfig({
    repo: options.repo,
    title: `Review: ${manifest.bookTitle ?? 'Quarto book'}`,
    gatewayUrl: gatewayOrigin,
    previewEndpoint: `${gatewayOrigin}/api/preview`,
  });
  const scriptNonce = randomBytes(16).toString('hex');
  for (const file of collectHtmlFiles(staticDir)) {
    const html = readFileSync(file, 'utf8');
    writeFileSync(file, prepareLocalBookHtml(html, loaderConfig, scriptNonce));
  }
  const firstHtml = typeof manifest.chapters[0].htmlPath === 'string' && isSafeRelativePath(manifest.chapters[0].htmlPath)
    ? manifest.chapters[0].htmlPath
    : 'index.html';
  const url = new URL(firstHtml, `${bookOrigin}/`).toString();
  if (!url.startsWith(`${bookOrigin}/`)) throw new Error('Unable to build a safe local review URL');
  const bookServer = startBookServer(staticDir, options.port, {
    csp: localBookCsp(scriptNonce, gatewayOrigin),
  });
  console.log(`\nLocal review server: ${url}`);
  console.log(`Gateway: ${gatewayOrigin} (loopback-only)`);
  console.log(`Repository: ${options.repo}${folderRel ? ` · folder: ${folderRel}` : ''}`);
  if (options.localExecution) {
    console.log('Local code execution: ENABLED by --local-execution (code blocks run on this machine).');
  } else {
    console.log(
      'Local code execution: disabled (default). Markdown-only edits render locally; pass --local-execution to opt in to running code blocks locally.',
    );
  }
  if (options.localAuth) {
    console.log('GitHub sign-in: ENABLED via --local-auth (ambient GitHub credentials are passed to the gateway). Only use with trusted books.');
  } else {
    console.log(
      'GitHub sign-in: disabled (default). Manual issue handoff works without sign-in; pass --local-auth with TAHRIR_GITHUB_TOKEN or OAuth env vars if you trust this book.',
    );
  }
  if (!options.noOpen) openBrowser(url);
  const server = spawn('bun', ['apps/gateway/src/server.ts'], {
    cwd: repoRoot,
    env: previewServerEnv(options),
    stdio: 'inherit',
  });
  server.on('error', (error) => {
    console.error(`Unable to start the gateway process: ${error.message}`);
    process.exitCode = 1;
    try {
      bookServer.stop(true);
    } catch {
      // Ignore.
    }
  });
  const stop = () => {
    try {
      server.kill('SIGTERM');
    } catch {
      // Ignore.
    }
    try {
      bookServer.stop(true);
    } catch {
      // Ignore.
    }
  };
  process.on('SIGINT', () => {
    stop();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    stop();
    process.exit(0);
  });
  server.on('exit', (code, signal) => {
    try {
      bookServer.stop(true);
    } catch {
      // Ignore.
    }
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Local review setup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
