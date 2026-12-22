import type { ReviewDraft } from './types';

const DB_NAME = 'tahrir-review';
const DB_VERSION = 1;
const STORE = 'drafts';

export function draftKey(projectId: string, chapterId: string): string {
  return `${projectId}::${chapterId}`;
}

export function draftDatabaseName(projectId: string): string {
  const safe = String(projectId).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
  return `${DB_NAME}:${safe || 'default'}`;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Local-first draft storage. Nothing here is sent to a server; drafts only leave
 * the browser when the reviewer submits them to GitHub.
 */
export class DraftStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private readonly databaseName = DB_NAME) {}

  private async db(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      if (typeof indexedDB === 'undefined') {
        throw new Error('IndexedDB is unavailable in this browser context');
      }
      this.dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(this.databaseName, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE)) {
            db.createObjectStore(STORE, { keyPath: 'key' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Unable to open local review storage'));
        request.onblocked = () => reject(new Error('Local review storage is blocked by another tab'));
      });
    }
    return this.dbPromise;
  }

  async get(key: string): Promise<ReviewDraft | undefined> {
    const db = await this.db();
    const tx = db.transaction(STORE, 'readonly');
    const result = await requestToPromise(tx.objectStore(STORE).get(key));
    return result as ReviewDraft | undefined;
  }

  async put(draft: ReviewDraft): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(draft);
    await transactionDone(tx);
  }

  async delete(key: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    await transactionDone(tx);
  }

  async pruneExpired(maxAgeMs: number, now = Date.now()): Promise<number> {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return 0;
    const db = await this.db();
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let removed = 0;
    await new Promise<void>((resolve, reject) => {
      const request = store.openCursor();
      request.onerror = () => reject(request.error ?? new Error('Unable to scan local drafts'));
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve();
          return;
        }
        const value = cursor.value as { updatedAt?: unknown };
        const updatedAt = typeof value?.updatedAt === 'string' ? Date.parse(value.updatedAt) : Number.NaN;
        if (!Number.isFinite(updatedAt) || updatedAt > now + 24 * 60 * 60 * 1000 || now - updatedAt > maxAgeMs) {
          cursor.delete();
          removed += 1;
        }
        cursor.continue();
      };
    });
    await transactionDone(tx);
    return removed;
  }
}

export function makeThreadId(): string {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashText(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fall through to the small non-cryptographic hash for non-secure test contexts.
    }
  }
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
