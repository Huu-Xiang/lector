import { afterEach, describe, expect, it, vi } from 'vitest';
import { readStartupLessons, startupLessons } from '../../src/lib/native-startup';
const issuer = 'https://readfox.app';
const raw = JSON.stringify({
  version: 1,
  lessons: [
    { userId: 'a', id: '1' },
    { userId: 'b', id: '2' },
  ],
  queue: [{ userId: 'a', vocabId: 'keep' }],
});
afterEach(() => vi.unstubAllGlobals());
describe('non-authoritative offline startup', () => {
  it('only presents lessons matching the native identity receipt and issuer', () => {
    expect(startupLessons({ userId: 'a', issuer }, issuer, raw)).toEqual([
      { userId: 'a', id: '1' },
    ]);
    for (const receipt of [
      null,
      { userId: 'local', issuer },
      { userId: 'a', issuer: 'https://evil.test' },
    ])
      expect(startupLessons(receipt, issuer, raw)).toEqual([]);
    expect(startupLessons({ userId: 'a', issuer }, issuer, 'broken')).toEqual([]);
  });
  it('discards file reads after account switch, and never writes v1 or submits its queue', async () => {
    const identity = vi
      .fn()
      .mockResolvedValueOnce({ userId: 'a', issuer })
      .mockResolvedValueOnce({ userId: 'b', issuer });
    const readFile = vi.fn().mockResolvedValue({ data: raw });
    const writeFile = vi.fn();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', {
      __ENV__: { API_URL: issuer },
      Capacitor: {
        Plugins: { NativeCredentials: { identity }, Filesystem: { readFile, writeFile } },
      },
    });
    expect(await readStartupLessons()).toEqual([]);
    expect(writeFile).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('does not access the file before a deferred native identity arrives', async () => {
    let release!: (receipt: unknown) => void;
    const identity = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      )
      .mockResolvedValue({ userId: 'a', issuer });
    const readFile = vi.fn().mockResolvedValue({ data: raw });
    vi.stubGlobal('window', {
      __ENV__: { API_URL: issuer },
      Capacitor: { Plugins: { NativeCredentials: { identity }, Filesystem: { readFile } } },
    });
    const pending = readStartupLessons();
    expect(readFile).not.toHaveBeenCalled();
    release({ userId: 'a', issuer });
    expect(await pending).toEqual([{ userId: 'a', id: '1' }]);
  });
});
