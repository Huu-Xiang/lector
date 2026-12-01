import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DownloadedBook } from './books';

const memory = vi.hoisted(() => ({
  language: 'en',
  records: new Map<string, DownloadedBook>(),
  apiFetch: vi.fn(),
}));
vi.mock('../api-base', () => ({ apiFetch: memory.apiFetch }));
vi.mock('../language-cache', () => ({
  activeTenantId: () => 'alice',
  readLanguageCache: () => memory.language,
}));
vi.mock('./idb', () => ({
  readOfflineRecord: async (_store: string, id: string) => memory.records.get(id),
  writeOfflineRecord: async (_store: string, id: string, value: DownloadedBook) => {
    memory.records.set(id, value);
    return true;
  },
  deleteOfflineRecord: async (_store: string, id: string) => {
    memory.records.delete(id);
  },
}));
vi.mock('./sync', () => ({ mirrorDownloadedLessons: async () => {} }));

import { enqueueBookDownload, getBookDownloadState } from './download-queue';
import { setOfflineUser } from './identity';
import { clearQueryCache } from '../query-cache';

beforeEach(() => {
  vi.useFakeTimers();
  memory.language = 'en';
  memory.records.clear();
  memory.apiFetch.mockReset();
  clearQueryCache();
  setOfflineUser(null);
  setOfflineUser('alice');
});
afterEach(() => {
  setOfflineUser(null);
  vi.useRealTimers();
});

it('keeps real collection/chapter loaders in the queued language across a UI language switch', async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstChapter = new Promise<void>((resolve) => {
    started = resolve;
  });
  memory.apiFetch.mockImplementation(async (path: string) => {
    const url = new URL(path, 'https://api.example');
    expect(url.searchParams.get('language')).toBe('en');
    const id = url.pathname.split('/')[3];
    if (url.pathname === '/api/lessons/a-1') {
      started();
      await gate;
    }
    let body;
    if (url.pathname.startsWith('/api/lessons/')) {
      body = { id, collectionId: id[0], language: 'en', textContent: 'Chapter text' };
    } else if (url.pathname.endsWith('/lessons')) {
      body = [1, 2].map((index) => ({ id: `${id}-${index}`, collectionId: id, language: 'en' }));
    } else {
      body = { id, title: id, language: 'en', lessonCount: 2 };
    }
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const first = enqueueBookDownload({ id: 'a', language: 'en' });
  const second = enqueueBookDownload({ id: 'b', language: 'en' });
  await firstChapter;
  memory.language = 'fr';
  expect(getBookDownloadState('alice', 'en', 'b').status).toBe('queued');
  release();
  await Promise.all([first, second]);
  for (const id of ['a', 'b']) {
    expect(getBookDownloadState('alice', 'en', id).status).toBe('downloaded');
    expect(memory.records.get(JSON.stringify(['alice', 'en', id]))?.lessons).toHaveLength(2);
  }
  expect(memory.apiFetch).toHaveBeenCalledTimes(8);
});
