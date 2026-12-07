import { beforeEach, expect, it, vi } from 'vitest';

const effects = vi.hoisted(() => [] as (() => void | (() => void))[]);
vi.mock('react', () => ({
  useState: () => [0, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => effects.push(effect),
}));
vi.mock('./data-layer', () => ({ describeReadingFeedArticles: vi.fn() }));

import { describeReadingFeedArticles } from './data-layer';
import { resetDescriptionMemory } from './description-cache';
import { useArticleDescriptions } from './article-descriptions';

const describe = vi.mocked(describeReadingFeedArticles);
const ids = Array.from({ length: 60 }, (_, index) => `article-${index}`);
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

beforeEach(() => {
  effects.length = 0;
  describe.mockReset();
  resetDescriptionMemory();
  describe.mockImplementation(async (batch) =>
    Object.fromEntries(batch.map((id) => [id, { title: id, summary: 'Summary' }])),
  );
});

it('requests only visible IDs in batches, then only newly revealed IDs', async () => {
  useArticleDescriptions(ids.slice(0, 24), 'fr', 'en');
  effects.pop()!();
  await flush();
  expect(describe.mock.calls.flatMap(([batch]) => batch)).toEqual(ids.slice(0, 24));
  expect(describe.mock.calls.every(([batch]) => batch.length <= 12)).toBe(true);
  describe.mockClear();
  useArticleDescriptions(ids.slice(0, 48), 'fr', 'en');
  effects.pop()!();
  await flush();
  expect(describe.mock.calls.flatMap(([batch]) => batch)).toEqual(ids.slice(24, 48));
});

it('stops queued requests after the visible slice changes or unmounts', async () => {
  let resolve!: (value: Record<string, never>) => void;
  describe.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  useArticleDescriptions(ids.slice(0, 24), 'fr', 'en');
  const cleanup = effects.pop()!();
  if (typeof cleanup === 'function') cleanup();
  resolve({});
  await flush();
  expect(describe).toHaveBeenCalledTimes(1);
});

it('skips empty slices and the article language, and continues after a failed batch', async () => {
  useArticleDescriptions([], 'fr', 'en');
  effects.pop()!();
  useArticleDescriptions(ids.slice(0, 24), 'en', 'en');
  effects.pop()!();
  expect(describe).not.toHaveBeenCalled();
  describe.mockRejectedValueOnce(new Error('Unavailable'));
  useArticleDescriptions(ids.slice(0, 24), 'fr', 'en');
  effects.pop()!();
  await flush();
  expect(describe).toHaveBeenCalledTimes(2);
});
