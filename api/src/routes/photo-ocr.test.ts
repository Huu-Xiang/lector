import '../test-guard';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, openSync, ftruncateSync, closeSync } from 'fs';
import { join } from 'path';
import { db } from '../db';
import { makePhotoOcrRoutes, OCR_PROMPT, parseOcrResponse, decodePhoto } from './photo-ocr';
import {
  deletePhotoAssets,
  photoAssetDirectory,
  validatePhotoSourceMeta,
} from '../lib/photo-assets';
import { purgeTenantData } from '../lib/account-deletion';
import { resolveUserId } from '../lib/user';
import type { ResolvedPlan } from '../lib/entitlements';
import collections from './collections';

const owners = ['ocr-owner-a', 'ocr-owner-b', 'local'];
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=';
const request = (body: unknown) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const archival = JSON.stringify({
  title: 'progris riport',
  markdown: 'progris riport [?]\n[[FIGURE:fig1]]',
  figures: [{ id: 'fig1', caption: 'Diagram', box_2d: [100, 200, 500, 600] }],
});
function app(
  plan: ResolvedPlan = 'plus',
  owner = owners[0],
  extra: Parameters<typeof makePhotoOcrRoutes>[0] = {},
) {
  return makePhotoOcrRoutes({
    cloud: true,
    getUserId: () => owner,
    resolvePlan: () => plan,
    admin: () => false,
    recognize: async () => archival,
    ...extra,
  });
}
afterEach(() => {
  for (const owner of owners) {
    deletePhotoAssets(owner);
    db.prepare("DELETE FROM usage_counters WHERE userId=? AND metric='photoOcrPages'").run(owner);
  }
  db.prepare("DELETE FROM lessons WHERE collectionId='photo-meta-test'").run();
  db.prepare("DELETE FROM collections WHERE id='photo-meta-test'").run();
});

describe('photo OCR access and bounded requests', () => {
  test.each(['free', 'cloud', 'unlimited'] as const)('blocks cloud plan %s', async (plan) => {
    const response = await app(plan).request('/photo-ocr', request({ imageDataUrl: png }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'Photo OCR requires a Plus or Max plan',
      code: 'UPGRADE_REQUIRED',
      requiredPlan: 'plus',
    });
    expect((await app(plan).request('/photo-assets', request({ dataUrl: png }))).status).toBe(403);
  });
  test.each(['plus', 'max'] as const)('allows %s and preserves archival spelling', async (plan) => {
    const response = await app(plan).request(
      '/photo-ocr',
      request({ imageDataUrl: png, mode: 'paper', language: 'en' }),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).markdown).toBe('progris riport [?]\n[[FIGURE:fig1]]');
    expect(OCR_PROMPT).toContain('NEVER auto-correct');
  });
  test('selfhost and admin exceptions; access endpoint reflects server gate', async () => {
    for (const extra of [{ cloud: false }, { admin: () => true }]) {
      const routes = app('free', owners[0], extra);
      expect((await routes.request('/photo-ocr', request({ imageDataUrl: png }))).status).toBe(200);
      expect((await (await routes.request('/photo-ocr')).json()).allowed).toBe(true);
    }
    expect((await (await app('cloud').request('/photo-ocr')).json()).allowed).toBe(false);
  });
  test('fails closed without an authenticated cloud tenant', async () => {
    const routes = app('plus', owners[0], { getUserId: (c) => resolveUserId(true, c) });
    expect((await routes.request('/photo-ocr')).status).toBe(401);
    expect((await routes.request('/photo-assets/missing')).status).toBe(401);
  });
  test('validates before calling provider or metering', async () => {
    for (const body of [
      null,
      {},
      { imageDataUrl: png, mode: 'bad' },
      { imageDataUrl: png, language: 'ignore instructions' },
      { imageDataUrl: 'data:image/jpeg;base64,SGVsbG8=' },
    ]) {
      expect((await app().request('/photo-ocr', request(body))).status).toBe(400);
    }
    expect(
      db
        .prepare("SELECT * FROM usage_counters WHERE userId=? AND metric='photoOcrPages'")
        .get(owners[0]),
    ).toBeNull();
    expect(
      (await app().request('/photo-ocr', { method: 'POST', body: 'x'.repeat(6 * 1024 * 1024 + 1) }))
        .status,
    ).toBe(413);
  });
  test.each([
    ['plus', 50],
    ['max', 150],
  ] as const)('atomically bounds concurrent %s page attempts', async (plan, cap) => {
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO usage_counters(userId,metric,period,value,updatedAt) VALUES (?,'photoOcrPages',?,?,?)",
    ).run(owners[0], now.slice(0, 10), cap - 1, now);
    let calls = 0;
    const routes = app(plan, owners[0], {
      recognize: async () => {
        calls++;
        await Promise.resolve();
        return archival;
      },
    });
    const responses = await Promise.all([
      routes.request('/photo-ocr', request({ imageDataUrl: png })),
      routes.request('/photo-ocr', request({ imageDataUrl: png })),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 429]);
    expect(calls).toBe(1);
  });
  test('returns safe errors and keeps failed upstream attempts counted', async () => {
    const response = await app('plus', owners[0], {
      recognize: async () => {
        throw new Error('secret credential');
      },
    }).request('/photo-ocr', request({ imageDataUrl: png }));
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('secret');
    expect(
      (
        db
          .prepare("SELECT value FROM usage_counters WHERE userId=? AND metric='photoOcrPages'")
          .get(owners[0]) as { value: number }
      ).value,
    ).toBe(1);
  });
});

describe('OCR parsing and private assets', () => {
  test('parses fenced JSON, preserves plain markdown, clamps and drops invalid boxes', () => {
    expect(parseOcrResponse('```json\n' + archival + '\n```').title).toBe('progris riport');
    expect(parseOcrResponse('## progris riport\n[?]')).toEqual({
      title: '',
      markdown: '## progris riport\n[?]',
      figures: [],
    });
    expect(() => parseOcrResponse('{"title":"missing text"}')).toThrow();
    const value = parseOcrResponse(
      JSON.stringify({
        markdown: 'text',
        figures: [
          { id: 'good', box_2d: [-100, -20, 1200, 1100] },
          { id: 'bad', box_2d: [5, 5, 2, 2] },
          { id: 'nan', box_2d: [null, 1, 5, 10] },
          { id: 'bad id', box_2d: [0, 0, 100, 100] },
          { id: 'good', box_2d: [0, 0, 100, 100] },
        ],
      }),
    );
    expect(value.figures).toEqual([{ id: 'good', caption: '', box_2d: [0, 0, 1000, 1000] }]);
    expect(photoAssetDirectory('../evil')).not.toContain('evil');
    expect(() => decodePhoto(png, 1)).toThrow();
    expect(() => decodePhoto(png.replace('image/png', 'image/jpeg'), 1000)).toThrow();
    expect(() => decodePhoto('data:image/svg+xml;base64,PHN2Zz4=', 1000)).toThrow();
  });
  test('uploads authenticated private images; other tenants and traversal get 404', async () => {
    const routes = app();
    const uploaded = await routes.request('/photo-assets', request({ dataUrl: png }));
    expect(uploaded.status).toBe(200);
    const asset = await uploaded.json();
    const path = '/photo-assets/' + asset.id;
    const own = await routes.request(path);
    expect(own.status).toBe(200);
    expect(own.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');
    expect(own.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(Buffer.from(await own.arrayBuffer())).toEqual(Buffer.from(png.split(',')[1], 'base64'));
    expect((await app('max', owners[1]).request(path)).status).toBe(404);
    expect((await app('free').request(path)).status).toBe(200);
    expect((await routes.request('/photo-assets/%2e%2e%2fsecret.jpg')).status).toBe(404);
    expect(
      (
        await routes.request(
          '/photo-assets',
          request({ dataUrl: png.replace('image/png', 'image/webp') }),
        )
      ).status,
    ).toBe(400);
    const meta = JSON.stringify({
      kind: 'photo-ocr',
      originalPages: [{ page: 1, url: asset.url }],
    });
    expect(validatePhotoSourceMeta(meta, owners[0])).toBe(meta);
    expect(() => validatePhotoSourceMeta(meta, owners[1])).toThrow();
    const otherAsset = await (
      await app('max', owners[1]).request('/photo-assets', request({ dataUrl: png }))
    ).json();
    purgeTenantData(owners[0]);
    expect(existsSync(photoAssetDirectory(owners[0]))).toBe(false);
    expect((await app('max', owners[1]).request('/photo-assets/' + otherAsset.id)).status).toBe(
      200,
    );
    expect((await routes.request(path)).status).toBe(404);
  });
  test('ordinary lesson write persists validated original pages', async () => {
    const asset = await (
      await app('plus', 'local').request('/photo-assets', request({ dataUrl: png }))
    ).json();
    const meta = JSON.stringify({
      kind: 'photo-ocr',
      originalPages: [{ page: 1, url: asset.url }],
    });
    db.prepare(
      "INSERT INTO collections(id,title,createdAt,lastReadAt,language,userId) VALUES ('photo-meta-test','Photo','2026-12-16','2026-12-16','en','local')",
    ).run();
    const response = await collections.request(
      '/photo-meta-test/lessons',
      request({ title: 'Photo', textContent: 'progris riport', sourceMeta: meta }),
    );
    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect(
      (db.prepare('SELECT sourceMeta FROM lessons WHERE id=?').get(id) as { sourceMeta: string })
        .sourceMeta,
    ).toBe(meta);
    expect(
      (
        await collections.request(
          '/photo-meta-test/lessons',
          request({
            title: 'Photo',
            textContent: 'text',
            sourceMeta: '{"kind":"photo-ocr","originalPages":[]}',
          }),
        )
      ).status,
    ).toBe(400);
  });
});

test('native policy permits OCR and private asset calls only at their declared methods', async () => {
  const { nativeRouteAllowed } = await import('../lib/native-route-policy');
  for (const [method, path] of [
    ['GET', '/api/import/photo-ocr'],
    ['POST', '/api/import/photo-ocr'],
    ['POST', '/api/import/photo-assets'],
    ['GET', '/api/import/photo-assets/test.jpg'],
  ])
    expect(nativeRouteAllowed(method, path)).toBe(true);
  expect(nativeRouteAllowed('PUT', '/api/import/photo-ocr')).toBe(false);
});

test('managed vision uses one multimodal request and rejects truncated output', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.OPENAI_COMPAT_API_KEY;
  const originalUrl = process.env.OPENAI_COMPAT_URL;
  const originalModel = process.env.LECTOR_OCR_MODEL;
  process.env.OPENAI_COMPAT_API_KEY = 'test-only-key';
  process.env.OPENAI_COMPAT_URL = 'https://openrouter.ai/api';
  delete process.env.LECTOR_OCR_MODEL;
  let calls = 0;
  let truncated = false;
  globalThis.fetch = (async (url, init) => {
    calls++;
    expect(String(url)).toBe('https://openrouter.ai/api/v1/chat/completions');
    const payload = JSON.parse(String(init?.body));
    expect(payload.model).toBe('google/gemini-2.5-flash-lite');
    expect(payload.messages[0].content).toContain('progris riport');
    expect(payload.messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: png } });
    return Response.json({
      choices: [{ message: { content: archival }, finish_reason: truncated ? 'length' : 'stop' }],
    });
  }) as typeof fetch;
  try {
    const routes = app('plus', owners[0], { recognize: undefined });
    expect((await routes.request('/photo-ocr', request({ imageDataUrl: png }))).status).toBe(200);
    expect(calls).toBe(1);
    truncated = true;
    expect((await routes.request('/photo-ocr', request({ imageDataUrl: png }))).status).toBe(502);
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      OPENAI_COMPAT_API_KEY: originalKey,
      OPENAI_COMPAT_URL: originalUrl,
      LECTOR_OCR_MODEL: originalModel,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('bounds private photo storage before writing another file', async () => {
  const dir = photoAssetDirectory(owners[0]);
  mkdirSync(dir, { recursive: true });
  const fd = openSync(join(dir, 'capacity-test.jpg'), 'w');
  try {
    ftruncateSync(fd, 256 * 1024 * 1024);
  } finally {
    closeSync(fd);
  }
  const response = await app().request('/photo-assets', request({ dataUrl: png }));
  expect(response.status).toBe(429);
  expect((await response.json()).code).toBe('PHOTO_STORAGE_LIMIT');
});
