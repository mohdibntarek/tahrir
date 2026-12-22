#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDocs } from './build-docs.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(args, options = {}) {
  try {
    const output = execFileSync('git', args, {
      cwd: options.cwd ?? rootDir,
      encoding: 'utf8',
      stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
      timeout: options.timeout ?? 120_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return typeof output === 'string' ? output.trim() : '';
  } catch (error) {
    if (options.ignoreError) return '';
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`git ${args[0]} failed: ${detail}`);
  }
}

export function parseGitHubRemoteRepo(url) {
  const value = String(url ?? '').trim();
  let match = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) match = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(value);
  if (!match) match = /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) return null;
  const owner = match[1];
  const repo = match[2];
  const valid = (part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..';
  return valid(owner) && valid(repo) ? { owner, repo } : null;
}

export function resolveDocsBasePath(repo, cname = '', explicit = undefined) {
  if (explicit !== undefined && String(explicit).trim() !== '') return String(explicit);
  if (String(cname ?? '').trim()) return '';
  if (repo.repo.toLowerCase() === `${repo.owner.toLowerCase()}.github.io`) return '';
  return `/${repo.repo}`;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dirty = git(['status', '--porcelain', '--untracked-files=normal']);
  if (dirty) {
    console.error('Refusing to publish documentation from a dirty working tree. Commit or stash changes first:');
    console.error(dirty);
    process.exit(1);
  }
  const originUrl = git(['remote', 'get-url', 'origin']);
  const parsedRepo = parseGitHubRemoteRepo(originUrl);
  if (!parsedRepo) {
    console.error('Origin remote must be a GitHub owner/repo URL before publishing docs.');
    process.exit(1);
  }
  let userName = '';
  let userEmail = '';
  try {
    userName = git(['config', 'user.name']);
    userEmail = git(['config', 'user.email']);
  } catch {
    // Handled via explicit error below.
  }
  if (!userName || !userEmail) {
    console.error('git user.name and user.email must be configured before publishing docs.');
    process.exit(1);
  }
  const publishDir = mkdtempSync(join(tmpdir(), 'tahrir-gh-pages-'));
  try {
    git(['init', '-q', '-b', 'gh-pages'], { cwd: publishDir });
    git(['config', 'user.name', userName], { cwd: publishDir });
    git(['config', 'user.email', userEmail], { cwd: publishDir });

    const remoteLine = git(['ls-remote', '--heads', originUrl, 'refs/heads/gh-pages']);
    const remoteSha = remoteLine ? remoteLine.split(/\s+/)[0] : '';
    let cname = '';
    if (remoteSha) {
      git(['remote', 'add', 'origin', originUrl], { cwd: publishDir });
      git(['fetch', '--depth=1', 'origin', 'gh-pages'], { cwd: publishDir });
      cname = git(['show', 'FETCH_HEAD:CNAME'], { cwd: publishDir, ignoreError: true });
      git(['remote', 'remove', 'origin'], { cwd: publishDir });
    }
    const basePath = resolveDocsBasePath(parsedRepo, cname, process.env.DOCS_BASE_PATH);
    const { outDir } = buildDocs({ basePath });
    cpSync(outDir, publishDir, { recursive: true });
    writeFileSync(join(publishDir, '.nojekyll'), '');
    if (cname) writeFileSync(join(publishDir, 'CNAME'), `${cname}\n`);
    git(['add', '-A'], { cwd: publishDir });
    git(['commit', '-q', '-m', 'Publish Tahrir documentation'], { cwd: publishDir });
    const pushArgs = ['push'];
    pushArgs.push(
      remoteSha ? `--force-with-lease=refs/heads/gh-pages:${remoteSha}` : '--force-with-lease=refs/heads/gh-pages:',
    );
    pushArgs.push(originUrl, 'HEAD:refs/heads/gh-pages');
    git(pushArgs, { cwd: publishDir, stdio: 'inherit' });
    console.log(`Published docs to gh-pages (base ${basePath || '/'}).`);
  } finally {
    rmSync(publishDir, { recursive: true, force: true });
  }
}
