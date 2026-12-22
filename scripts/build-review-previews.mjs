#!/usr/bin/env bun
/**
 * Build static, read-only review artifacts for a Quarto book.
 *
 * 1. Render the book HTML (optional if you only want previews).
 * 2. Run `quarto render <chapter>.qmd --to ipynb` for each qmd chapter in a
 *    temporary directory. The generated ipynb is lossy and read-only: it is
 *    never written back into the book source.
 * 3. Copy the qmd source and generated ipynb to `<static-dir>/review/` and
 *    write a manifest consumed by `tahrir-review.js`.
 *
 * Usage:
 *   bun scripts/build-review-previews.mjs \
 *     --book-dir examples/book --static-dir examples/book/_book \
 *     [--repo owner/name] [--branch main] [--repo-prefix path/in/repo] \
 *     [--skip-book-render] [--no-execute] [--allow-project-hooks]
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, extname, join, relative as relativePath, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const QUARTO_TIMEOUT_MS = 10 * 60 * 1000;

/** Mirrors the local preview workaround for Quarto dropping float figure data in ipynb output. */
export function prepareQmdForIpynbPreview(qmd) {
  const lines = qmd.split('\n');
  const out = [];
  let fence = null;
  let caption = null;
  for (const line of lines) {
    if (!fence) {
      const open = /^\s*(`{3,}|~{3,})\s*\{/.exec(line);
      if (open) {
        fence = { char: open[1][0], length: open[1].length };
        caption = null;
        out.push(line);
        continue;
      }
      out.push(line.replace(/@fig-[\w-]+/g, 'the figure'));
      continue;
    }
    const close = new RegExp(`^\\s*${fence.char}{${fence.length},}\\s*$`).test(line);
    if (close) {
      fence = null;
      out.push(line);
      if (caption) out.push('', `**${caption}**`);
      caption = null;
      continue;
    }
    if (/^\s*#\|\s*label:\s*fig-/.test(line)) continue;
    const cap = /^\s*#\|\s*fig-cap:\s*(.*)$/.exec(line);
    if (cap) {
      let value = cap[1].trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      caption = value;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

export function isSafeRelativePath(value, options = {}) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 500 ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    value.includes('\\') ||
    value.includes('\0') ||
    value.includes('//') ||
    !/^[A-Za-z0-9._/-]+$/.test(value)
  ) {
    return false;
  }
  return value.split('/').every((segment) => {
    if (!segment || segment === '.' || segment === '..') return false;
    if (!options.allowHidden && segment.startsWith('.')) return false;
    return true;
  });
}

export function isSafeRepoName(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]+$/.test(value) && value !== '.' && value !== '..';
}

export function validGitBranchName(value) {
  if (typeof value !== 'string' || !value || value.length > 200) return false;
  if (
    value.startsWith('-') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.') ||
    value.includes('..') ||
    value.includes('//') ||
    value.includes('@{') ||
    /[\x00-\x20\x7f~^:?*[\\]/.test(value)
  ) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..' && !segment.startsWith('.') && !segment.endsWith('.lock') && !segment.endsWith('.'));
}

function isInside(parent, child) {
  const normalizedParent = parent.endsWith(sep) ? parent.slice(0, -1) : parent;
  return child === normalizedParent || child.startsWith(`${normalizedParent}${sep}`);
}

function assertContainedNoSymlinkEscape(rootReal, candidate, label) {
  const resolved = resolve(candidate);
  if (!isInside(rootReal, resolved)) throw new Error(`${label} must stay inside ${rootReal}`);
  let current = resolved;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const realAncestor = realpathSync(current);
  if (!isInside(rootReal, realAncestor)) throw new Error(`${label} resolves outside ${rootReal}`);
  if (existsSync(resolved)) {
    const info = lstatSync(resolved);
    if (info.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link`);
    if (!isInside(rootReal, realpathSync(resolved))) throw new Error(`${label} resolves outside ${rootReal}`);
  }
  return resolved;
}

export function findProjectCodeHooks(config, bookDir = null) {
  const found = [];
  const visit = (value, path = []) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, String(index)]));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.toLowerCase();
      const nonEmpty = Array.isArray(child) ? child.length > 0 : typeof child === 'string' ? child.trim().length > 0 : child !== undefined && child !== null;
      if (['pre-render', 'post-render', 'filters', 'filter'].includes(normalized) && nonEmpty) {
        const label = [...path, key].join('.');
        if (!found.includes(label)) found.push(label);
      }
      if (child && typeof child === 'object') visit(child, [...path, key]);
    }
  };
  visit(config);
  if (bookDir && existsSync(join(bookDir, '_extensions'))) {
    const extensionsPath = join(bookDir, '_extensions');
    try {
      if (statSync(extensionsPath).isDirectory()) found.push('_extensions');
    } catch {
      // Ignore unreadable extension directories.
    }
  }
  return found;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[name] = true;
    } else {
      args[name] = next;
      i += 1;
    }
  }
  return args;
}

function flattenChapters(entries, out = []) {
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    if (typeof entry === 'string') {
      out.push(entry);
    } else if (entry && typeof entry === 'object') {
      if (typeof entry.file === 'string') out.push(entry.file);
      if (Array.isArray(entry.chapters)) flattenChapters(entry.chapters, out);
      if (Array.isArray(entry.contents)) flattenChapters(entry.contents, out);
    }
  }
  return out;
}

function displayTitle(qmd, fallback) {
  const match = /^#\s+(.+?)\s*$/m.exec(qmd);
  if (!match) return fallback;
  return match[1].replace(/\s*\{[^}]*\}\s*$/, '').trim() || fallback;
}

function slugFor(rel) {
  return rel
    .replace(/\\/g, '/')
    .replace(/\.qmd$/i, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function uniqueSlug(rel, used) {
  const base = slugFor(rel) || 'chapter';
  let candidate = base;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

export function parseGitHubRemote(remote) {
  const value = String(remote ?? '').trim();
  if (!value) return null;
  let match = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) match = /^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) return null;
  const owner = match[1];
  const name = match[2];
  const valid = (part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..';
  return valid(owner) && valid(name) ? `${owner}/${name}` : null;
}

function gitCommand(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export function gitHubRepoFromGit(bookDir) {
  const remote = gitCommand(['config', '--get', 'remote.origin.url'], bookDir);
  return parseGitHubRemote(remote) ?? '';
}

export function repoPrefixFor(bookDir, env = process.env) {
  const explicit = String(env.TAHRIR_REPO_PREFIX ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (explicit) return explicit;
  const root = gitCommand(['rev-parse', '--show-toplevel'], bookDir);
  if (!root) return '';
  const relative = relativePath(root, bookDir).replace(/\\/g, '/');
  return relative && relative !== '.' ? relative : '';
}

function githubRepo(env, bookDir) {
  const explicit = (env.TAHRIR_REPO ?? '').trim();
  if (explicit) return explicit;
  const fromGitHub = (env.GITHUB_REPOSITORY ?? '').trim();
  if (/^[^/\s]+\/[^/\s]+$/.test(fromGitHub)) return fromGitHub;
  return gitHubRepoFromGit(bookDir);
}

export function sourceRefFromEnv(env = process.env) {
  const event = String(env.GITHUB_EVENT_NAME ?? '').trim();
  const headRef = String(env.GITHUB_HEAD_REF ?? '').trim();
  if ((event === 'pull_request' || event === 'pull_request_target') && headRef && validGitBranchName(headRef)) {
    return { branch: headRef };
  }
  const refType = String(env.GITHUB_REF_TYPE ?? '').trim();
  const refName = String(env.GITHUB_REF_NAME ?? '').trim();
  if (refType === 'tag' && refName && validGitBranchName(refName)) return { release: refName };
  if (refType === 'branch' && refName && validGitBranchName(refName)) return { branch: refName };
  return {};
}

function githubDefaultBranch(env) {
  const explicit = (env.TAHRIR_BRANCH ?? '').trim();
  if (explicit) return explicit;
  const base = (env.GITHUB_BASE_REF ?? '').trim();
  if (base) return base;
  const eventPath = (env.GITHUB_EVENT_PATH ?? '').trim();
  if (eventPath) {
    try {
      const event = JSON.parse(readFileSync(eventPath, 'utf8'));
      const defaultBranch = event?.repository?.default_branch;
      if (typeof defaultBranch === 'string' && defaultBranch.trim()) return defaultBranch.trim();
    } catch {
      // Ignore unreadable event payloads and use the fallback branch.
    }
  }
  return 'main';
}

function quartoEnv() {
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
    for (const key of ['TEMP', 'TMP']) {
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  for (const key of [
    'PYTHONPATH',
    'PYTHONHOME',
    'VIRTUAL_ENV',
    'CONDA_PREFIX',
    'JUPYTER_PATH',
    'JUPYTER_CONFIG_DIR',
    'IPYTHONDIR',
    'R_LIBS_USER',
    'R_LIBS',
    'R_HOME',
    'JULIA_PROJECT',
    'JULIA_LOAD_PATH',
    'QUARTO_PYTHON',
    'QUARTO_R',
    'QUARTO_JULIA',
    'MPLCONFIGDIR',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function ipynbRenderArgs(isolatedName, noExecute, bookDir, workDir) {
  return [
    'render',
    isolatedName,
    '--to',
    'ipynb',
    ...(noExecute ? ['--no-execute'] : []),
    '--resource-path',
    `${bookDir}${delimiter}${workDir}`,
  ];
}

function runQuarto(args, cwd, capture = false, options = {}) {
  if (options.deadline && Date.now() >= options.deadline) throw new Error('Review preview build timed out');
  const timeout = options.deadline
    ? Math.max(1000, Math.min(options.timeoutMs ?? QUARTO_TIMEOUT_MS, options.deadline - Date.now()))
    : options.timeoutMs ?? QUARTO_TIMEOUT_MS;
  try {
    return execFileSync('quarto', args, {
      cwd,
      encoding: 'utf8',
      env: quartoEnv(),
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    if (capture) {
      process.stderr.write(error.stdout ?? '');
      process.stderr.write(error.stderr ?? '');
    }
    if (error?.code === 'ETIMEDOUT' || error?.signal === 'SIGKILL') {
      throw new Error(`quarto ${args.join(' ')} timed out`);
    }
    throw new Error(`quarto ${args.join(' ')} failed with exit code ${error.status ?? 'unknown'}`);
  }
}

function isSameRealPath(rootReal, candidate) {
  try {
    return realpathSync(candidate) === rootReal;
  } catch {
    return false;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const bookDirInput = resolve(process.cwd(), args['book-dir'] ?? 'examples/book');
  if (!existsSync(bookDirInput)) throw new Error(`Book directory not found: ${bookDirInput}`);
  const bookDir = realpathSync(bookDirInput);
  if (!lstatSync(bookDir).isDirectory()) throw new Error(`Book path is not a directory: ${bookDir}`);
  const skipBookRender = Boolean(args['skip-book-render']);
  const noExecute = Boolean(args['no-execute']) || process.env.TAHRIR_NO_EXECUTE === 'true';
  const allowProjectHooks = Boolean(args['allow-project-hooks']);
  const timeoutMinutesRaw = typeof args['timeout-minutes'] === 'string' ? args['timeout-minutes'] : '30';
  if (!/^\d+$/.test(timeoutMinutesRaw)) throw new Error('--timeout-minutes must be an integer between 1 and 120');
  const timeoutMinutes = Number(timeoutMinutesRaw);
  if (!Number.isSafeInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 120) {
    throw new Error('--timeout-minutes must be an integer between 1 and 120');
  }
  const overallDeadline = Date.now() + timeoutMinutes * 60_000;
  const repoArg = typeof args.repo === 'string' ? args.repo.trim() : githubRepo(process.env, bookDir);
  if (repoArg) {
    const parts = repoArg.split('/');
    if (parts.length !== 2 || !isSafeRepoName(parts[0]) || !isSafeRepoName(parts[1])) {
      throw new Error('--repo must be in owner/name form');
    }
  }
  const branch = typeof args.branch === 'string' ? args.branch.trim() : githubDefaultBranch(process.env);
  if (!validGitBranchName(branch)) throw new Error('Invalid --branch name');
  const envSource = sourceRefFromEnv(process.env);
  const sourceBranch = typeof args['source-branch'] === 'string' ? args['source-branch'].trim() : envSource.branch;
  const release = typeof args.release === 'string' ? args.release.trim() : envSource.release;
  if (sourceBranch && !validGitBranchName(sourceBranch)) throw new Error('Invalid --source-branch name');
  if (release && !validGitBranchName(release)) throw new Error('Invalid --release name');
  const repoPrefixRaw = typeof args['repo-prefix'] === 'string' ? args['repo-prefix'] : repoPrefixFor(bookDir, process.env);
  const repoPrefix = repoPrefixRaw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (repoPrefix && !isSafeRelativePath(repoPrefix)) {
    throw new Error('--repo-prefix must be a safe relative repository directory');
  }
  const reviewDist = resolve(repoRoot, args['review-dist'] ?? 'packages/review/dist/tahrir-review.js');
  if (!existsSync(reviewDist) || !lstatSync(reviewDist).isFile()) {
    throw new Error(`Review bundle not found at ${reviewDist}. Run "bun run --filter @tahrir/review build" first.`);
  }

  const configPath = existsSync(join(bookDir, '_quarto.yml')) ? join(bookDir, '_quarto.yml') : join(bookDir, '_quarto.yaml');
  if (!existsSync(configPath)) throw new Error(`No _quarto.yml found in ${bookDir}`);
  if (!lstatSync(configPath).isFile()) throw new Error('Quarto configuration must be a regular file');
  const realConfig = realpathSync(configPath);
  if (!isInside(bookDir, realConfig)) throw new Error('Quarto configuration must stay inside the book directory');

  const inspectRaw = runQuarto(['inspect'], bookDir, true, { timeoutMs: 120_000, deadline: overallDeadline });
  let inspected;
  try {
    inspected = JSON.parse(inspectRaw);
  } catch {
    throw new Error('quarto inspect did not return valid JSON');
  }
  const config = inspected?.config ?? {};
  const hooks = findProjectCodeHooks(config, bookDir);
  if (noExecute && !allowProjectHooks && hooks.length > 0) {
    throw new Error(
      `Refusing --no-execute render because the Quarto project declares executable hooks/filters (${hooks.join(', ')}). ` +
        'Remove them or rerun with --allow-project-hooks only if you trust this book.',
    );
  }

  const outputDirRaw = config.project?.['output-dir'] ?? '_book';
  if (!isSafeRelativePath(String(outputDirRaw))) {
    throw new Error(`Quarto project output-dir must be a safe relative directory inside the book: ${String(outputDirRaw)}`);
  }
  const quartoOutputDir = resolve(bookDir, String(outputDirRaw));
  if (quartoOutputDir === bookDir || !isInside(bookDir, quartoOutputDir)) {
    throw new Error('Quarto project output-dir must be a separate directory inside the book directory');
  }
  let staticDir = quartoOutputDir;
  if (typeof args['static-dir'] === 'string') {
    const rawStatic = args['static-dir'];
    const cwdCandidate = resolve(process.cwd(), rawStatic);
    const bookCandidate = resolve(bookDir, rawStatic);
    if (!rawStatic.startsWith('/') && !isInside(bookDir, cwdCandidate) && isInside(bookDir, bookCandidate)) {
      staticDir = bookCandidate;
    } else {
      staticDir = cwdCandidate;
    }
  }
  if (staticDir === bookDir || isSameRealPath(bookDir, staticDir)) {
    throw new Error('--static-dir must be a separate output directory inside the book directory (not the book directory itself)');
  }
  assertContainedNoSymlinkEscape(bookDir, staticDir, '--static-dir');
  if (existsSync(staticDir) && !lstatSync(staticDir).isDirectory()) {
    throw new Error('--static-dir must be a directory');
  }
  if (!skipBookRender && resolve(staticDir) !== resolve(quartoOutputDir)) {
    throw new Error(
      `--static-dir must match the Quarto output-dir (${outputDirRaw}) when rendering the book; omit --static-dir or use --skip-book-render.`,
    );
  }
  if (process.env.TAHRIR_STATIC_DIR_FILE) {
    writeFileSync(process.env.TAHRIR_STATIC_DIR_FILE, `${staticDir}\n`, 'utf8');
  }

  const chapterFiles = [
    ...flattenChapters(config.book?.chapters ?? config.book?.render ?? []),
    ...flattenChapters(config.book?.appendices ?? []),
  ];
  if (chapterFiles.length === 0) throw new Error('No book chapters found in quarto inspect output');

  if (!skipBookRender) {
    console.log(`Rendering book HTML with Quarto${noExecute ? ' (code execution disabled)' : ''}…`);
    runQuarto(noExecute ? ['render', '--no-execute'] : ['render'], bookDir, false, { deadline: overallDeadline });
  }

  mkdirSync(staticDir, { recursive: true });
  const staticDirReal = realpathSync(staticDir);
  assertContainedNoSymlinkEscape(bookDir, staticDirReal, '--static-dir');
  const reviewDir = join(staticDirReal, 'review');
  assertContainedNoSymlinkEscape(bookDir, reviewDir, 'review output directory');
  if (existsSync(reviewDir) && lstatSync(reviewDir).isSymbolicLink()) {
    throw new Error('Refusing to replace a symlinked review output directory');
  }
  const stagingDir = mkdtempSync(join(staticDirReal, '.tahrir-review-'));
  const qmdOutDir = join(stagingDir, 'qmd');
  const previewOutDir = join(stagingDir, 'preview');
  mkdirSync(qmdOutDir, { recursive: true });
  mkdirSync(previewOutDir, { recursive: true });
  let stagingSwapped = false;

  const chapters = [];
  const seen = new Set();
  const usedSlugs = new Set();
  const tempDirs = [];
  try {
    for (const chapterFile of chapterFiles) {
      if (typeof chapterFile !== 'string') throw new Error('Quarto chapter entry must be a string path');
      const rel = chapterFile.replace(/\\/g, '/');
      if (seen.has(rel)) continue;
      if (!isSafeRelativePath(rel)) throw new Error(`Unsafe chapter path from quarto inspect: ${rel}`);
      seen.add(rel);
      if (extname(rel).toLowerCase() !== '.qmd') {
        console.warn(`Skipping non-qmd chapter ${rel} (preview generation targets .qmd sources)`);
        continue;
      }
      const sourcePath = resolve(bookDir, rel);
      if (!isInside(bookDir, sourcePath)) throw new Error(`Chapter path escapes book directory: ${rel}`);
      if (!existsSync(sourcePath)) {
        console.warn(`Skipping missing chapter ${rel}`);
        continue;
      }
      const sourceInfo = lstatSync(sourcePath);
      if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile()) {
        throw new Error(`Chapter must be a regular file (no symlinks): ${rel}`);
      }
      const realSource = realpathSync(sourcePath);
      if (!isInside(bookDir, realSource)) throw new Error(`Chapter resolves outside the book directory: ${rel}`);
      const slug = uniqueSlug(rel, usedSlugs);
      const workDir = mkdtempSync(join(tmpdir(), 'tahrir-review-'));
      tempDirs.push(workDir);
      const isolatedName = 'chapter.qmd';
      const qmd = readFileSync(realSource, 'utf8');
      writeFileSync(join(workDir, isolatedName), prepareQmdForIpynbPreview(qmd), 'utf8');
      console.log(`Generating read-only ipynb preview for ${rel}…`);
      runQuarto(
        ipynbRenderArgs(isolatedName, noExecute, bookDir, workDir),
        workDir,
        false,
        { deadline: overallDeadline },
      );
      const generated = join(workDir, 'chapter.ipynb');
      if (!existsSync(generated)) throw new Error(`Quarto did not produce ${generated}`);
      const qmdName = `${slug}.qmd`;
      const ipynbName = `${slug}.ipynb`;
      writeFileSync(join(qmdOutDir, qmdName), qmd, 'utf8');
      copyFileSync(generated, join(previewOutDir, ipynbName));
      const fallbackTitle = basename(rel, '.qmd').replace(/[-_]+/g, ' ');
      chapters.push({
        id: slug,
        title: displayTitle(qmd, fallbackTitle),
        qmdPath: repoPrefix ? `${repoPrefix}/${rel}` : rel,
        qmdUrl: `qmd/${qmdName}`,
        ipynbUrl: `preview/${ipynbName}`,
        htmlPath: rel.replace(/\.qmd$/i, '.html'),
      });
    }

    if (chapters.length === 0) throw new Error('No qmd chapters were converted into previews');

    for (const chapter of chapters) {
      if (!existsSync(resolve(staticDirReal, chapter.htmlPath))) {
        throw new Error(`Rendered HTML for chapter is missing: ${chapter.htmlPath}. Check --static-dir and the Quarto output-dir.`);
      }
    }
    copyFileSync(reviewDist, join(stagingDir, 'tahrir-review.js'));
    const notices = join(repoRoot, 'THIRD_PARTY_NOTICES');
    if (!existsSync(notices)) throw new Error('THIRD_PARTY_NOTICES is missing; refusing to publish review artifacts without notices.');
    copyFileSync(notices, join(stagingDir, 'THIRD_PARTY_NOTICES.txt'));

    const manifest = {
      bookTitle: config.book?.title ?? 'Quarto book',
      chapters,
    };
    if (repoPrefix) manifest.bookFolder = repoPrefix;
    if (repoArg) {
      const [owner, name] = repoArg.split('/');
      if (!owner || !name) throw new Error('--repo must be in owner/name form');
      manifest.repo = { owner, name, defaultBranch: branch };
    }
    if (sourceBranch) manifest.branch = sourceBranch;
    if (release) manifest.release = release;
    writeFileSync(join(stagingDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    const backupDir = join(staticDirReal, `.tahrir-review-old-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    let backedUp = false;
    try {
      if (existsSync(reviewDir)) {
        renameSync(reviewDir, backupDir);
        backedUp = true;
      }
      renameSync(stagingDir, reviewDir);
      stagingSwapped = true;
      if (backedUp) rmSync(backupDir, { recursive: true, force: true });
    } catch (error) {
      if (backedUp && !existsSync(reviewDir)) {
        try {
          renameSync(backupDir, reviewDir);
        } catch {
          // Preserve backup directory if restore fails.
        }
      }
      throw error;
    }
    console.log(`Wrote ${join(reviewDir, 'manifest.json')}`);
    console.log(`Review artifacts ready in ${reviewDir} (${chapters.length} chapter${chapters.length === 1 ? '' : 's'})`);
  } finally {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
    if (!stagingSwapped) rmSync(stagingDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`\nReview preview build failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
