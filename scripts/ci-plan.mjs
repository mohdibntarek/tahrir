#!/usr/bin/env bun
/**
 * Route CI jobs based on changed files and Tahrir configuration.
 *
 * Configuration lives in `_quarto.yml` under `tahrir.ci`, or in
 * `.github/tahrir.yml` (or `tahrir.yml` / `tahrir.json`) for repositories without
 * a root Quarto book. Example:
 *
 *   tahrir:
 *     ci:
 *       docs-only:
 *         - docs/**
 *         - README.md
 *         - markdown globs such as all .md files under any directory
 *
 * When every changed file matches `docs-only`, the plan sets `docs-only=true`
 * and `run-code=false`, so workflows can skip full code CI and still run the
 * Quarto book build job.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DOCS_ONLY_PATTERNS = ['docs/**', 'README.md', 'CHANGELOG.md', 'LICENSE', '**/*.md'];

function globToRegExp(pattern) {
  let normalized = String(pattern).replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.startsWith('/')) normalized = normalized.slice(1);
  let out = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (char === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(char)) {
      out += `\\${char}`;
    } else {
      out += char;
    }
  }
  out += '$';
  return new RegExp(out);
}

function normalizeConfig(doc) {
  const root = doc && typeof doc === 'object' ? doc : {};
  const tahrir = root.tahrir && typeof root.tahrir === 'object' ? root.tahrir : root;
  const ci = tahrir.ci && typeof tahrir.ci === 'object' ? tahrir.ci : {};
  const configured = ci['docs-only'] ?? ci.docsOnly ?? ci.docs_only;
  if (configured !== undefined && !Array.isArray(configured)) {
    throw new Error('tahrir.ci.docs-only must be an array of file glob patterns');
  }
  const patterns = configured ? configured.map((pattern) => String(pattern).trim()).filter(Boolean) : DEFAULT_DOCS_ONLY_PATTERNS;
  return { docsOnlyPatterns: patterns.length > 0 ? patterns : DEFAULT_DOCS_ONLY_PATTERNS };
}

export function loadCiConfig(configPath) {
  if (!configPath) return { docsOnlyPatterns: DEFAULT_DOCS_ONLY_PATTERNS, configPath: null };
  if (!existsSync(configPath)) return { docsOnlyPatterns: DEFAULT_DOCS_ONLY_PATTERNS, configPath: null };
  const raw = readFileSync(configPath, 'utf8');
  let doc;
  if (configPath.endsWith('.json')) {
    doc = JSON.parse(raw);
  } else {
    if (typeof Bun === 'undefined' || !Bun.YAML?.parse) {
      throw new Error('Reading YAML CI configuration requires Bun (run this script with `bun scripts/ci-plan.mjs`).');
    }
    doc = Bun.YAML.parse(raw);
  }
  return { ...normalizeConfig(doc), configPath };
}

export function findCiConfig({ config, bookDir = '.', cwd = process.cwd() } = {}) {
  if (config) return resolve(cwd, config);
  const book = resolve(cwd, bookDir);
  for (const candidate of ['_quarto.yml', '_quarto.yaml']) {
    const file = join(book, candidate);
    if (existsSync(file)) return file;
  }
  for (const candidate of ['.github/tahrir.yml', '.github/tahrir.yaml', '.github/tahrir.json']) {
    const file = join(cwd, candidate);
    if (existsSync(file)) return file;
  }
  return null;
}

function isProtectedRoutingFile(file) {
  const normalized = file.replace(/^\.\//, '');
  return (
    normalized === '_quarto.yml' ||
    normalized === '_quarto.yaml' ||
    normalized === '.github/tahrir.yml' ||
    normalized === '.github/tahrir.yaml' ||
    normalized === '.github/tahrir.json' ||
    normalized.startsWith('.github/workflows/') ||
    normalized.startsWith('actions/') ||
    normalized === 'scripts/ci-plan.mjs'
  );
}

export function classifyChanges(changedFiles, config = {}) {
  const patterns = config.docsOnlyPatterns?.length ? config.docsOnlyPatterns : DEFAULT_DOCS_ONLY_PATTERNS;
  const matchers = patterns.map(globToRegExp);
  const files = changedFiles.map((file) => String(file).trim().replace(/\\/g, '/')).filter(Boolean);
  const docsFiles = files.filter((file) => !isProtectedRoutingFile(file) && matchers.some((matcher) => matcher.test(file)));
  const codeFiles = files.filter((file) => isProtectedRoutingFile(file) || !matchers.some((matcher) => matcher.test(file)));
  return {
    changedFiles: files,
    docsFiles,
    codeFiles,
    docsOnly: files.length > 0 && codeFiles.length === 0,
    runCode: files.length === 0 || codeFiles.length > 0,
  };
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

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const bookDir = typeof args['book-dir'] === 'string' ? args['book-dir'] : '.';
  const configPath =
    typeof args.config === 'string' ? resolve(cwd, args.config) : findCiConfig({ bookDir, cwd });
  const config = loadCiConfig(configPath);
  let changedFiles = [];
  const splitFileList = (raw) => (raw.includes('\0') ? raw.split('\0') : raw.split(/\r?\n/));
  if (typeof args['files-from'] === 'string') {
    const filePath = resolve(cwd, args['files-from']);
    changedFiles = existsSync(filePath) ? splitFileList(readFileSync(filePath, 'utf8')) : [];
  } else if (typeof args.files === 'string') {
    changedFiles = args.files.split(/[,\n]/);
  } else if (!process.stdin.isTTY) {
    changedFiles = splitFileList(readFileSync(0, 'utf8'));
  }
  const plan = classifyChanges(changedFiles, config);
  if (args.json) {
    console.log(JSON.stringify({ ...plan, configPath: config.configPath, docsOnlyPatterns: config.docsOnlyPatterns }, null, 2));
  } else {
    console.log(`CI config: ${config.configPath ?? 'defaults'}`);
    console.log(`Changed files: ${plan.changedFiles.length}`);
    console.log(`Docs-only: ${plan.docsOnly}`);
    console.log(`Run code CI: ${plan.runCode}`);
    if (plan.codeFiles.length) console.log(`Code files: ${plan.codeFiles.join(', ')}`);
  }
  if (args['github-output'] && process.env.GITHUB_OUTPUT) {
    const delimiter = `TAHRIR_EOF_${randomUUID()}`;
    const append = [
      `docs-only=${plan.docsOnly}`,
      `run-code=${plan.runCode}`,
      `changed-count=${plan.changedFiles.length}`,
      `code-files<<${delimiter}`,
      plan.codeFiles.join('\n'),
      delimiter,
      '',
    ].join('\n');
    appendFileSync(process.env.GITHUB_OUTPUT, append);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`CI plan failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
