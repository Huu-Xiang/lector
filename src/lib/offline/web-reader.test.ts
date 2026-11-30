import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('the standalone web reader opens the upgraded database and keeps v1 text/queue compatible', async () => {
  type Element = {
    textContent: string;
    innerHTML: string;
    style: Record<string, string>;
    children: Element[];
    events: Record<string, () => void>;
    appendChild: (child: Element) => void;
    addEventListener: (name: string, fn: () => void) => void;
    classList: { add: () => void; remove: () => void };
    setAttribute: () => void;
  };
  const element = (): Element => ({
    textContent: '',
    innerHTML: '',
    style: {},
    children: [],
    events: {},
    appendChild(child) {
      this.children.push(child);
    },
    addEventListener(name, fn) {
      this.events[name] = fn;
    },
    classList: { add() {}, remove() {} },
    setAttribute() {},
  });
  const app = element(),
    heading = element(),
    status = element();
  const state = {
    version: 1,
    lessons: [
      { userId: 'alice', id: 'one', language: 'en', title: 'Saved book', text: 'Offline chapter' },
    ],
    queue: [],
  };
  let raw = JSON.stringify(state);
  const db = {
    close: vi.fn(),
    transaction(_store: string, mode: string) {
      const tx = {
        oncomplete: null as null | (() => void),
        objectStore: () => ({
          get() {
            const req = { result: raw, onsuccess: null as null | (() => void) };
            queueMicrotask(() => req.onsuccess?.());
            return req;
          },
          put(value: string) {
            raw = value;
            queueMicrotask(() => tx.oncomplete?.());
          },
        }),
      };
      expect(['readonly', 'readwrite']).toContain(mode);
      return tx;
    },
  };
  const open = vi.fn((_name: string, version?: number) => {
    const req = {
      result: db,
      error: new Error('VersionError'),
      onsuccess: null as null | (() => void),
      onerror: null as null | (() => void),
    };
    queueMicrotask(() =>
      version !== undefined && version < 2 ? req.onerror?.() : req.onsuccess?.(),
    );
    return req;
  });
  const indexedDB = { open };
  runInNewContext(readFileSync('public/offline-reader.js', 'utf8'), {
    indexedDB,
    window: { indexedDB },
    localStorage: { getItem: () => 'alice' },
    document: {
      getElementById: (id: string) =>
        (({ app, heading, status }) as Record<string, Element>)[id] ?? null,
      createElement: element,
      createTextNode: element,
    },
  });
  await vi.waitFor(() => expect(app.children).toHaveLength(1));
  expect(open).toHaveBeenCalledWith('readfox-offline');
  expect(app.children[0].children[0].textContent).toBe('Saved book');
  app.children[0].children[2].events.click();
  const article = app.children.at(-1)!;
  article.children[0].events.click();
  await vi.waitFor(() => expect(status.textContent).toContain('will sync when back online'));
  const saved = JSON.parse(raw);
  expect(saved.version).toBe(1);
  expect(saved.queue).toEqual([
    expect.objectContaining({ userId: 'alice', lessonId: 'one', text: 'Offline' }),
  ]);
});
