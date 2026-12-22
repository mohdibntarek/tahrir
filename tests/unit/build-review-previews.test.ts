import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  findProjectCodeHooks,
  gitHubRepoFromGit,
  ipynbRenderArgs,
  isSafeRelativePath,
  isSafeRepoName,
  parseGitHubRemote,
  repoPrefixFor,
  sourceRefFromEnv,
  uniqueSlug,
  validGitBranchName,
} from '../../scripts/build-review-previews.mjs';

describe('build-review-previews ipynb render arguments', () => {
  it('resolves chapter resources from the book directory', () => {
    const args = ipynbRenderArgs('chapter.qmd', true, '/book', '/work');
    expect(args).toEqual([
      'render',
      'chapter.qmd',
      '--to',
      'ipynb',
      '--no-execute',
      '--resource-path',
      `/book${delimiter}/work`,
    ]);
    expect(ipynbRenderArgs('chapter.qmd', false, '/book', '/work')).not.toContain('--no-execute');
  });
});

describe('build-review-previews source ref detection', () => {
  it('records pull request branches, branch pushes and release tags', () => {
    expect(sourceRefFromEnv({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_REF: 'feature/book' })).toEqual({
      branch: 'feature/book',
    });
    expect(sourceRefFromEnv({ GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'master' })).toEqual({
      branch: 'master',
    });
    expect(sourceRefFromEnv({ GITHUB_EVENT_NAME: 'push', GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.17.2' })).toEqual({
      release: 'v0.17.2',
    });
    expect(sourceRefFromEnv({})).toEqual({});
  });
});

describe('build-review-previews project detection', () => {
  it('parses GitHub HTTPS, SSH and scp-style remotes', () => {
    expect(parseGitHubRemote('https://github.com/owner/book.git')).toBe('owner/book');
    expect(parseGitHubRemote('https://github.com/owner/book/')).toBe('owner/book');
    expect(parseGitHubRemote('git@github.com:owner/book.git')).toBe('owner/book');
    expect(parseGitHubRemote('ssh://git@github.com/owner/book.git')).toBe('owner/book');
    expect(parseGitHubRemote('https://gitlab.com/owner/book.git')).toBeNull();
  });

  it('detects the repository and book folder from the local git checkout', () => {
    const root = mkdtempSync(join(tmpdir(), 'tahrir-book-root-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:owner/book.git'], { cwd: root });
      const bookDir = join(root, 'docs', 'book');
      mkdirSync(bookDir, { recursive: true });
      expect(gitHubRepoFromGit(bookDir)).toBe('owner/book');
      expect(repoPrefixFor(bookDir, {})).toBe('docs/book');
      expect(repoPrefixFor(root, {})).toBe('');
      expect(repoPrefixFor(bookDir, { TAHRIR_REPO_PREFIX: 'custom/path' })).toBe('custom/path');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('validates chapter paths, branches, hooks and unique slugs', () => {
    expect(isSafeRelativePath('chapter.qmd')).toBe(true);
    expect(isSafeRelativePath('chapters/intro.qmd')).toBe(true);
    expect(isSafeRelativePath('../escape.qmd')).toBe(false);
    expect(isSafeRelativePath('/absolute.qmd')).toBe(false);
    expect(isSafeRelativePath('a\\b.qmd')).toBe(false);
    expect(isSafeRelativePath('a//b.qmd')).toBe(false);
    expect(isSafeRelativePath('.hidden/chapter.qmd')).toBe(false);
    expect(isSafeRelativePath('.github/workflows/pwn.qmd')).toBe(false);

    expect(validGitBranchName('main')).toBe(true);
    expect(validGitBranchName('review/alice/thread/1')).toBe(true);
    expect(validGitBranchName('-option')).toBe(false);
    expect(validGitBranchName('bad..ref')).toBe(false);
    expect(validGitBranchName('bad//ref')).toBe(false);
    expect(validGitBranchName('bad ref')).toBe(false);
    expect(validGitBranchName('branch.lock')).toBe(false);
    expect(validGitBranchName('.hidden')).toBe(false);

    const hooks = findProjectCodeHooks({
      project: { 'pre-render': ['evil.sh'], 'post-render': 'cleanup.sh' },
      format: { html: { filters: ['filter.lua'] } },
    });
    expect(hooks).toEqual(
      expect.arrayContaining(['project.pre-render', 'project.post-render', 'format.html.filters']),
    );
    expect(findProjectCodeHooks({ project: { type: 'book' }, format: { html: { toc: true } } })).toEqual([]);
    const extensionRoot = mkdtempSync(join(tmpdir(), 'tahrir-ext-'));
    try {
      mkdirSync(join(extensionRoot, '_extensions'), { recursive: true });
      expect(findProjectCodeHooks({}, extensionRoot)).toContain('_extensions');
      expect(findProjectCodeHooks({}, extensionRoot)).not.toEqual([]);
    } finally {
      rmSync(extensionRoot, { recursive: true, force: true });
    }
    expect(isSafeRepoName('owner')).toBe(true);
    expect(isSafeRepoName('owner/name')).toBe(false);
    expect(isSafeRepoName('..')).toBe(false);
    expect(isSafeRelativePath('book;curl')).toBe(false);
    expect(isSafeRelativePath('book with spaces')).toBe(false);
    expect(isSafeRelativePath('book%2f..')).toBe(false);

    const used = new Set<string>();
    expect(uniqueSlug('a/b.qmd', used)).toBe('a-b');
    expect(uniqueSlug('a--b.qmd', used)).toBe('a-b-2');
    expect(uniqueSlug('___.qmd', used)).toBe('chapter');
    expect(uniqueSlug('___.qmd', used)).toBe('chapter-2');
  });
});
