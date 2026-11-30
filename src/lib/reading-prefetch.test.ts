import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LessonSummary } from '@/types';

const m = vi.hoisted(() => ({
  getLesson: vi.fn(),
  peekLesson: vi.fn(),
  getAllCollections: vi.fn(),
  getLessonsForCollection: vi.fn(),
  language: 'en',
  tenant: 'a',
}));
vi.mock('./data-layer', () => ({
  ...m,
  getActiveLanguage: () => m.language,
  getCollection: vi.fn(),
  getKnownWordsMap: vi.fn(),
}));
vi.mock('./language-cache', () => ({ activeTenantId: () => m.tenant }));
import { prefetchLesson, prefetchNextChapter } from './reading-prefetch';

const chapters = [{ id: '1' }, { id: '2' }, { id: '3' }] as LessonSummary[];
beforeEach(() => {
  vi.clearAllMocks();
  m.language = 'en';
  m.tenant = 'a';
});

describe('next chapter prefetch', () => {
  it('deduplicates touch/pointer and next-chapter requests while in flight', async () => {
    let finish!: () => void;
    m.getLesson.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const controller = new AbortController();
    const first = prefetchNextChapter('1', chapters, controller.signal);
    const second = prefetchLesson('2');
    expect(m.getLesson).toHaveBeenCalledTimes(1);
    expect(m.getLesson.mock.calls[0][0]).toBe('2');
    finish();
    await Promise.all([first, second]);
  });

  it('aborts only after all prefetch consumers leave', async () => {
    let fetchSignal!: AbortSignal;
    m.getLesson.mockImplementationOnce(
      (_id, { signal }) =>
        new Promise((_resolve, reject) => {
          fetchSignal = signal;
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const a = new AbortController();
    const b = new AbortController();
    const first = prefetchLesson('abort', a.signal);
    const second = prefetchLesson('abort', b.signal);
    a.abort();
    expect(fetchSignal.aborted).toBe(false);
    b.abort();
    expect(fetchSignal.aborted).toBe(true);
    await Promise.all([first, second]);
  });

  it('isolates users and languages and skips cached chapters', async () => {
    m.getLesson.mockResolvedValue(undefined);
    const a = prefetchLesson('scoped');
    m.language = 'fr';
    const b = prefetchLesson('scoped');
    m.tenant = 'b';
    const c = prefetchLesson('scoped');
    await Promise.all([a, b, c]);
    expect(m.getLesson).toHaveBeenCalledTimes(3);
    m.peekLesson.mockReturnValueOnce({ id: 'cached' });
    await prefetchLesson('cached');
    expect(m.getLesson).toHaveBeenCalledTimes(3);
  });

  it('does not prefetch the first chapter for unknown IDs, past the last chapter or unavailable transcripts', async () => {
    const signal = new AbortController().signal;
    await prefetchNextChapter('unknown', chapters, signal);
    await prefetchNextChapter('3', chapters, signal);
    await prefetchNextChapter(
      '1',
      [{ id: '1' }, { id: '2', transcriptionStatus: 'pending' }] as LessonSummary[],
      signal,
    );
    expect(m.getLesson).not.toHaveBeenCalled();
  });
});
