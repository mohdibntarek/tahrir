import { createTwoFilesPatch } from 'diff';
import type { ChapterRef, RepoConfig } from './types';

export interface ReviewPayloadOptions {
  chapter: ChapterRef;
  baseText: string;
  text: string;
  pageUrl: string;
  titlePrefix?: string;
}

export interface ReviewPayload {
  title: string;
  body: string;
  diff: string;
  hasChanges: boolean;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n… truncated (${text.length - max} more characters)`;
}

export function makePatch(chapter: ChapterRef, baseText: string, text: string): string {
  if (baseText === text) return '';
  return createTwoFilesPatch(chapter.qmdPath, chapter.qmdPath, baseText, text, 'published', 'suggested', {
    context: 4,
  });
}

export function buildReviewPayload(options: ReviewPayloadOptions): ReviewPayload {
  const { chapter, baseText, text, pageUrl, titlePrefix = 'Review suggestion' } = options;
  const diff = makePatch(chapter, baseText, text);
  const title = `${titlePrefix}: ${chapter.title}`.slice(0, 120);
  const changed = baseText !== text;
  const bodyParts = [
    `### Suggested edit for \`${chapter.qmdPath}\``,
    '',
    `- Chapter: ${chapter.title}`,
    `- Page: ${pageUrl}`,
    '',
  ];
  if (changed) {
    bodyParts.push('```diff', truncate(diff.trimEnd(), 6000), '```');
  } else {
    bodyParts.push('_No textual changes in the local draft._');
  }
  bodyParts.push(
    '',
    '---',
    'Submitted from the Tahrir review window. The `.qmd` file is the source of truth; the notebook preview is generated read-only by Quarto in CI.',
  );
  return { title, body: bodyParts.join('\n'), diff, hasChanges: changed };
}

export function buildIssueUrl(repo: RepoConfig, title: string, body: string, labels?: string[]): string {
  const url = new URL(`https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/issues/new`);
  url.searchParams.set('title', title);
  url.searchParams.set('body', body);
  if (labels && labels.length > 0) url.searchParams.set('labels', labels.join(','));
  return url.toString();
}

export function buildEditUrl(repo: RepoConfig, path: string, branch?: string): string {
  const targetBranch = branch || repo.defaultBranch || 'main';
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/edit/${encodeURIComponent(targetBranch)}/${encodedPath}`;
}
