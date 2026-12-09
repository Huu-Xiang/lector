import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const apiFetch = vi.fn();
vi.mock('./api-base', () => ({ apiFetch: (...args: unknown[]) => apiFetch(...args) }));
import {
  blockAnnotationUser,
  createAnnotation,
  deleteAnnotation,
  exportAnnotationsMarkdown,
  getShowCommunityNotes,
  listAnnotations,
  listPublicAnnotations,
  reportAnnotation,
  setShowCommunityNotes,
  updateAnnotation,
  type ReaderAnnotation,
} from './annotations';

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(
    async () => new Response(JSON.stringify({ items: [], ok: true }), { status: 200 }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('annotation client', () => {
  it('uses the annotation routes and encodes IDs', async () => {
    await listAnnotations('book/a', 'lesson b');
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/annotations?collectionId=book%2Fa&lessonId=lesson+b',
      undefined,
    );
    const payload = {
      collectionId: 'book',
      lessonId: 'chapter',
      blockIndex: 1,
      startWord: 0,
      endWord: 1,
      quoteText: 'two words',
    };
    await createAnnotation(payload);
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/annotations',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(payload) }),
    );
    await updateAnnotation('a/b', { note: 'note' });
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/annotations/a%2Fb',
      expect.objectContaining({ method: 'PATCH' }),
    );
    await deleteAnnotation('a/b');
    expect(apiFetch).toHaveBeenLastCalledWith('/api/annotations/a%2Fb', { method: 'DELETE' });
    await listPublicAnnotations('book', 'chapter');
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/annotations/public?collectionId=book&lessonId=chapter',
      undefined,
    );
    await reportAnnotation('id', 'reason');
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/annotations/id/report',
      expect.objectContaining({ body: JSON.stringify({ reason: 'reason' }) }),
    );
    await blockAnnotationUser('user/1');
    expect(apiFetch).toHaveBeenLastCalledWith('/api/annotations/block/user%2F1', {
      method: 'POST',
    });
  });
  it('rejects unsuccessful responses', async () => {
    apiFetch.mockResolvedValue(new Response(null, { status: 400 }));
    await expect(listAnnotations('book')).rejects.toThrow('400');
  });
  it('defaults to quiet reading and persists explicit opt-in', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    expect(getShowCommunityNotes()).toBe(false);
    setShowCommunityNotes(true);
    expect(getShowCommunityNotes()).toBe(true);
    setShowCommunityNotes(false);
    expect(getShowCommunityNotes()).toBe(false);
  });
  it('exports multiline quotes and optional notes with dates', () => {
    const items = [
      { quoteText: 'First\nsecond', note: 'A note', createdAt: '2026-12-09T00:00:00Z' },
      { quoteText: 'Another', note: '', createdAt: '2026-12-10T00:00:00Z' },
    ] as ReaderAnnotation[];
    expect(exportAnnotationsMarkdown('Book', items)).toBe(
      '# Book\n\n---\n\n> First\n> second\n\nA note\n\n2026-12-09\n\n---\n\n> Another\n\n2026-12-10\n',
    );
  });
});
