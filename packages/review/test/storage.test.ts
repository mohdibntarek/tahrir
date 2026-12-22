// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DraftStore, draftKey, hashText, makeThreadId } from '../src/storage';
import type { ReviewDraft } from '../src/types';

function dbName(): string {
  return `tahrir-test-${Math.random().toString(36).slice(2)}`;
}

function sampleDraft(projectId = 'project-a'): ReviewDraft {
  return {
    key: draftKey(projectId, 'chapter'),
    projectId,
    chapterId: 'chapter',
    qmdPath: 'chapter.qmd',
    text: '# Changed',
    baseText: '# Base',
    updatedAt: '2026-01-01T00:00:00.000Z',
    threadId: 'thread-1',
    submissions: [],
  };
}

describe('local-first IndexedDB draft storage', () => {
  it('saves, reloads and deletes drafts', async () => {
    const store = new DraftStore(dbName());
    const draft = sampleDraft();
    await store.put(draft);
    expect(await store.get(draft.key)).toEqual(draft);
    await store.delete(draft.key);
    expect(await store.get(draft.key)).toBeUndefined();
  });

  it('generates short thread ids and deterministic hashes', async () => {
    expect(makeThreadId()).toMatch(/^[0-9a-f]{8}$/);
    expect(await hashText('same')).toBe(await hashText('same'));
    expect(await hashText('same')).not.toBe(await hashText('different'));
  });

  it('prunes expired and future-dated drafts while keeping recent drafts', async () => {
    const store = new DraftStore(dbName());
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    const recent = { ...sampleDraft('project-a'), updatedAt: new Date(now - 1000).toISOString() };
    const expired = { ...sampleDraft('project-b'), updatedAt: new Date(now - 100 * 24 * 60 * 60 * 1000).toISOString() };
    const future = { ...sampleDraft('project-c'), updatedAt: new Date(now + 10 * 24 * 60 * 60 * 1000).toISOString() };
    await store.put(recent);
    await store.put(expired);
    await store.put(future);
    expect(await store.pruneExpired(90 * 24 * 60 * 60 * 1000, now)).toBe(2);
    expect(await store.get(recent.key)).toEqual(recent);
    expect(await store.get(expired.key)).toBeUndefined();
    expect(await store.get(future.key)).toBeUndefined();
  });
});
