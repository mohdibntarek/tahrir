import { describe, expect, it } from 'vitest';
import { buildEditUrl, buildIssueUrl, buildReviewPayload, makePatch } from '../src/handoff';
import type { ChapterRef, RepoConfig } from '../src/types';

const chapter: ChapterRef = {
  id: 'chapter',
  title: 'Chapter One',
  qmdPath: 'chapter.qmd',
  qmdUrl: 'qmd/chapter.qmd',
  ipynbUrl: 'preview/chapter.ipynb',
};
const repo: RepoConfig = { owner: 'example-org', name: 'example-book', defaultBranch: 'main' };

describe('zero-service handoff helpers', () => {
  it('builds a prefilled GitHub issue URL with labels', () => {
    const url = new URL(buildIssueUrl(repo, 'Review suggestion: Chapter One', 'Body with diff\n```diff\n-a\n+b\n```', ['review', 'book']));
    expect(url.origin + url.pathname).toBe('https://github.com/example-org/example-book/issues/new');
    expect(url.searchParams.get('title')).toBe('Review suggestion: Chapter One');
    expect(url.searchParams.get('body')).toContain('+b');
    expect(url.searchParams.get('labels')).toBe('review,book');
  });

  it('builds an edit URL for the default branch or an explicit branch', () => {
    expect(buildEditUrl(repo, 'chapters/intro.qmd')).toBe('https://github.com/example-org/example-book/edit/main/chapters/intro.qmd');
    expect(buildEditUrl(repo, 'chapter.qmd', 'review/alice/thread/1')).toContain('/edit/review%2Falice%2Fthread%2F1/chapter.qmd');
  });

  it('builds a review payload with a unified diff and source reference', () => {
    const payload = buildReviewPayload({
      chapter,
      baseText: '# Title\n\nFirst paragraph.\n',
      text: '# Title\n\nFirst paragraph, improved.\n',
      pageUrl: 'https://book.example/chapter.html',
    });
    expect(payload.hasChanges).toBe(true);
    expect(payload.title).toBe('Review suggestion: Chapter One');
    expect(payload.diff).toContain('-First paragraph.');
    expect(payload.diff).toContain('+First paragraph, improved.');
    expect(payload.body).toContain('`chapter.qmd`');
    expect(payload.body).toContain('https://book.example/chapter.html');
    expect(payload.body).toContain('Submitted from the Tahrir review window.');
  });

  it('handles no-change drafts', () => {
    const payload = buildReviewPayload({ chapter, baseText: 'same', text: 'same', pageUrl: 'https://book.example' });
    expect(payload.hasChanges).toBe(false);
    expect(payload.body).toContain('No textual changes');
    expect(makePatch(chapter, 'same', 'same')).toBe('');
  });
});
