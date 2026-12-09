import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBandScores, buildWeek, shareOrDownloadCard, truncateTitle } from './share-card';
import type { Answer } from './vocab-test';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('share card data', () => {
  it('groups bands and uses real answers, with empty bands at zero', () => {
    const bands = Array.from({ length: 16 }, (_, i) => ({ from: i * 100 + 1, to: (i + 1) * 100 }));
    const answers = [
      { item: { band: 0, answer: 1 }, choice: 1 },
      { item: { band: 1, answer: 1 }, choice: null },
    ] as Answer[];
    const result = buildBandScores(bands, answers);
    expect(result).toHaveLength(8);
    expect(result[0]).toEqual({ label: '1–200', value: 0.5 });
    expect(result[1].value).toBe(0);
  });
  it('fills missing dates and excludes future records', () => {
    const week = buildWeek(
      [
        { date: '2026-12-09', minutesRead: 3, wordsRead: 10 },
        { date: '2026-12-10', minutesRead: 5, wordsRead: 20 },
      ],
      '2026-12-09',
    );
    expect(week).toHaveLength(7);
    expect(week[0]).toEqual({ date: '2026-12-03', minutes: 0, words: 0 });
    expect(week[6].words).toBe(10);
  });
  it('truncates long Unicode titles', () => {
    expect(truncateTitle('书'.repeat(50))).toBe('书'.repeat(47) + '…');
    expect(truncateTitle('')).toBe('');
  });
});
describe('shareOrDownloadCard', () => {
  it('shares supported files and ignores cancellation', async () => {
    const share = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('cancel'), { name: 'AbortError' }));
    vi.stubGlobal('navigator', { canShare: () => true, share });
    expect(await shareOrDownloadCard(new Blob(['png']), 'card.png', 'text')).toBe('shared');
    expect(share).toHaveBeenCalledOnce();
  });
  it('downloads and revokes an object URL when sharing is unavailable', async () => {
    vi.useFakeTimers();
    const click = vi.fn();
    const revoke = vi.fn();
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', { createElement: () => ({ click }) });
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:card', revokeObjectURL: revoke });
    expect(await shareOrDownloadCard(new Blob(['png']), 'card.png', 'text')).toBe('downloaded');
    expect(click).toHaveBeenCalledOnce();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:card');
  });
});
