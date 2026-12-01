import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { pickLocale, nextStep } = createRequire(import.meta.url)('../launcher/logic.js') as {
  pickLocale: (stored: string | null, device: string) => string;
  nextStep: (health: { ok?: boolean; connected?: boolean } | null, cached: number) => string;
};

describe('nextStep', () => {
  it('trusts explicit network connectivity before the legacy health result', () => {
    expect(nextStep({ connected: true }, 0)).toBe('open');
    expect(nextStep({ connected: false }, 3)).toBe('offline');
    expect(nextStep({ connected: false, ok: true }, 0)).toBe('error');
  });

  it('opens the site when the health check passes', () => {
    expect(nextStep({ ok: true }, 0)).toBe('open');
    expect(nextStep({ ok: true }, 3)).toBe('open');
  });

  it('shows the error screen when the check fails and nothing is cached', () => {
    expect(nextStep({ ok: false }, 0)).toBe('error');
    expect(nextStep(null, 0)).toBe('error');
  });

  it('shows the offline list when the check fails and lessons are cached', () => {
    expect(nextStep({ ok: false }, 2)).toBe('offline');
  });
});

describe('pickLocale', () => {
  it('uses the stored interface locale when it is supported', () => {
    expect(pickLocale('zh-TW', 'en-US')).toBe('zh-TW');
  });

  it('falls back to the device language when nothing is stored', () => {
    expect(pickLocale(null, 'zh-Hant-TW')).toBe('zh-TW');
    expect(pickLocale(null, 'zh-HK')).toBe('zh-TW');
    expect(pickLocale(null, 'zh-CN')).toBe('zh-CN');
    expect(pickLocale(null, 'fr-FR')).toBe('en');
  });

  it('ignores a stored value the app does not offer', () => {
    expect(pickLocale('ja', 'zh-CN')).toBe('zh-CN');
  });
});

const logic = createRequire(import.meta.url)('../launcher/logic.js') as {
  parseState: (raw: string) => { version: number; lessons: unknown[]; queue: unknown[] };
  splitParagraphs: (text: string) => string[];
  sentenceAround: (paragraph: string, index: number) => string;
  newQueuedWord: (input: Record<string, string>) => Record<string, string>;
};

describe('offline reader rules', () => {
  it('splits lesson text into paragraphs', () => {
    expect(logic.splitParagraphs('One.\n\nTwo.\n  \nThree.')).toEqual(['One.', 'Two.', 'Three.']);
  });

  it('finds the sentence around a word', () => {
    const p = 'He sent me to College. I resided three years. Then I left.';
    expect(logic.sentenceAround(p, p.indexOf('resided'))).toBe('I resided three years.');
    expect(logic.sentenceAround(p, 0)).toBe('He sent me to College.');
  });

  it('reads the saved file and survives a broken one', () => {
    expect(logic.parseState('nope')).toEqual({ version: 1, lessons: [], queue: [] });
    expect(logic.parseState('{"version":1,"lessons":[{"id":"a"}]}').lessons).toHaveLength(1);
  });

  it('builds a queued word with the same fields as the web app writes', async () => {
    const { enqueueWord, emptyOfflineState } = await import('../../src/lib/offline/store');
    const input = {
      userId: 'u1',
      vocabId: 'v1',
      text: 'estate',
      sentence: 'A small estate.',
      language: 'en',
      lessonId: 'l1',
      now: '2026-11-05T10:00:00.000Z',
    };
    const fromWeb = enqueueWord(emptyOfflineState(), {
      userId: 'u1',
      vocabId: 'v1',
      text: 'estate',
      type: 'word',
      sentence: 'A small estate.',
      language: 'en',
      lessonId: 'l1',
      createdAt: input.now,
    }).queue[0];
    expect(logic.newQueuedWord(input)).toEqual(fromWeb);
  });
});

describe('launcher cold start', () => {
  async function launch(options: {
    connected?: boolean;
    networkError?: boolean;
    noNetwork?: boolean;
    cached?: number;
    healthOk?: boolean;
    corruptCache?: boolean;
  }) {
    const { vi } = await import('vitest');
    const replace = vi.fn();
    const health = vi.fn().mockResolvedValue({ status: options.healthOk ? 200 : 503 });
    const readFile = vi.fn().mockResolvedValue({
      data: options.corruptCache
        ? 'broken'
        : JSON.stringify({
            version: 1,
            lessons: Array.from({ length: options.cached ?? 0 }, (_, id) => ({ id })),
          }),
    });
    const elements = Object.fromEntries(
      ['retry', 'title', 'body', 'error'].map((id) => [
        id,
        { addEventListener: vi.fn(), className: '', textContent: '' },
      ]),
    );
    const hide = vi.fn();
    runInNewContext(readFileSync(new URL('../launcher/launcher.js', import.meta.url), 'utf8'), {
      window: {
        ReadfoxLauncher: createRequire(import.meta.url)('../launcher/logic.js'),
        READFOX_STRINGS: { en: { title: 'Offline', body: 'Try later', retry: 'Retry' } },
        Capacitor: {
          Plugins: {
            Network: options.noNetwork
              ? undefined
              : {
                  getStatus: options.networkError
                    ? vi.fn().mockRejectedValue(new Error('unavailable'))
                    : vi.fn().mockResolvedValue({ connected: options.connected }),
                },
            CapacitorHttp: { get: health },
            Filesystem: { readFile },
            Preferences: { get: vi.fn().mockResolvedValue({ value: 'en' }) },
            SplashScreen: { hide },
          },
        },
        location: { replace },
      },
      navigator: { language: 'en-US' },
      document: { getElementById: (id: string) => elements[id] },
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    return { replace, health, readFile, elements, hide };
  }

  it('opens online immediately without a separate health request or cache read', async () => {
    const app = await launch({ connected: true });
    expect(app.replace).toHaveBeenCalledWith('https://readfox.app/');
    expect(app.health).not.toHaveBeenCalled();
    expect(app.readFile).not.toHaveBeenCalled();
  });
  it('opens the v1 offline library without a health wait when disconnected', async () => {
    const app = await launch({ connected: false, cached: 2 });
    expect(app.replace).toHaveBeenCalledWith('offline.html');
    expect(app.health).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    'shows offline retry for an empty or broken cache (broken=%s)',
    async (corruptCache) => {
      const app = await launch({ connected: false, corruptCache });
      expect(app.replace).not.toHaveBeenCalled();
      expect(app.elements.error.className).toBe('show');
      expect(app.hide).toHaveBeenCalled();
      expect(app.health).not.toHaveBeenCalled();
    },
  );
  it.each([{ networkError: true }, { noNetwork: true }, {}])(
    'falls back safely to health if network status is unavailable: %j',
    async (fallback) => {
      const app = await launch({ ...fallback, healthOk: true });
      expect(app.health).toHaveBeenCalledTimes(1);
      expect(app.replace).toHaveBeenCalledWith('https://readfox.app/');
    },
  );
  it('uses cached lessons when both network status and health fail', async () => {
    const app = await launch({ networkError: true, cached: 1 });
    expect(app.replace).toHaveBeenCalledWith('offline.html');
  });
});

describe('local bundle v1 compatibility', () => {
  it('keeps queue IDs, account fields and version during parsing', () => {
    const fixture = {
      version: 1,
      lessons: [{ id: 'a', userId: 'account-a', text: 'Book' }],
      queue: [{ userId: 'account-a', vocabId: 'original-upsert-id', lessonId: 'a' }],
    };
    expect(logic.parseState(JSON.stringify(fixture))).toEqual(fixture);
  });
  it('scopes the local reader using native identity and returns home locally', () => {
    const reader = readFileSync(new URL('../launcher/offline-reader.js', import.meta.url), 'utf8');
    expect(reader).toContain('plugins.NativeCredentials.identity()');
    expect(reader).toContain('lesson.userId === identity');
    expect(reader).toContain("local ? '/' : 'index.html'");
  });
});
