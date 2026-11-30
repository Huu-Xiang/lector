import '../test-guard';
import { afterEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import assets, { makeAssetsRoutes } from './assets';
import collections from './collections';
import data from './data';
import { purgeTenantData } from '../lib/account-deletion';
import { resolveUserId } from '../lib/user';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=',
  'base64',
);
const uri = 'data:image/png;base64,' + png.toString('base64');
const id = 'asset-test-collection';
function seed() {
  db.prepare(
    "INSERT INTO collections (id,title,createdAt,lastReadAt,language,userId) VALUES (?, 'Images', '2026-11-30T00:00:00Z', '2026-11-30T00:00:00Z', 'af','local')",
  ).run(id);
}
function asset(assetId: string, owner = 'local', mimeType = 'image/png', bytes = png) {
  db.prepare(
    'INSERT INTO image_assets (userId,id,collectionId,mimeType,data) VALUES (?,?,?,?,?)',
  ).run(owner, assetId, id, mimeType, bytes);
}
afterEach(() => {
  db.prepare('DELETE FROM image_assets WHERE collectionId = ?').run(id);
  db.prepare('DELETE FROM lessons WHERE collectionId = ?').run(id);
  db.prepare('DELETE FROM collections WHERE id = ?').run(id);
});

describe('owned import image assets', () => {
  test('serves only owned bytes with a strict image type and private caching', async () => {
    seed();
    asset('asset-mine');
    asset('asset-other', 'other-owner');
    const response = await assets.request('/asset-mine');
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Cache-Control')).toContain('private');
    expect((await assets.request('/asset-other')).status).toBe(404);
    expect((await assets.request('/missing')).status).toBe(404);
  });
  test('fails closed without a cloud user and sandboxes SVG documents', async () => {
    seed();
    asset(
      'asset-svg',
      'local',
      'image/svg+xml',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    );
    expect((await assets.request('/asset-svg')).headers.get('Content-Security-Policy')).toContain(
      "sandbox; default-src 'none'",
    );
    const cloud = makeAssetsRoutes((c) => resolveUserId(true, c));
    expect((await cloud.request('/asset-svg')).status).toBe(401);
  });
  test('does not serve persisted non-image MIME or spoofed image data', async () => {
    seed();
    asset('asset-html', 'local', 'text/html', Buffer.from('<script>alert(1)</script>'));
    asset('asset-fake', 'local', 'image/png', Buffer.from('<html>bad</html>'));
    expect((await assets.request('/asset-html')).status).toBe(404);
    expect((await assets.request('/asset-fake')).status).toBe(404);
  });
  test.each(['markdown', 'html'])(
    'persists %s data images through the ordinary lesson write path',
    async (kind) => {
      seed();
      const content = kind === 'html' ? `<p>Photo</p><img src='${uri}'>` : `![photo](${uri})`;
      const response = await collections.request(`/${id}/lessons`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Photo', textContent: content }),
      });
      expect(response.status).toBe(200);
      const lesson = db.prepare('SELECT textContent FROM lessons WHERE collectionId=?').get(id) as {
        textContent: string;
      };
      expect(lesson.textContent).toContain('/api/assets/');
      expect(lesson.textContent).not.toContain('data:image');
      const row = db
        .prepare('SELECT userId, data FROM image_assets WHERE collectionId=?')
        .get(id) as { userId: string; data: Uint8Array };
      expect(row.userId).toBe('local');
      expect(Buffer.from(row.data)).toEqual(png);
    },
  );
  test('rejects invalid inline data without creating a lesson or image', async () => {
    seed();
    const response = await collections.request(`/${id}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bad', textContent: '![bad](data:image/png;base64,SGVsbG8=)' }),
    });
    expect(response.status).toBe(400);
    expect(db.prepare('SELECT COUNT(*) n FROM lessons WHERE collectionId=?').get(id)).toEqual({
      n: 0,
    });
  });
  test('exports and restores image bytes and leaves a different owner untouched', async () => {
    seed();
    asset('asset-roundtrip');
    asset('asset-private', 'other-owner');
    const backup = await (await data.request('/')).json();
    expect(
      backup.imageAssets.find((row: { id: string }) => row.id === 'asset-private'),
    ).toBeUndefined();
    expect(
      backup.imageAssets.find((row: { id: string }) => row.id === 'asset-roundtrip').data,
    ).toBe(png.toString('base64'));
    db.prepare('DELETE FROM image_assets WHERE userId=? AND collectionId=?').run('local', id);
    const response = await data.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        collections: backup.collections.filter((row: { id: string }) => row.id === id),
        imageAssets: backup.imageAssets.filter(
          (row: { collectionId: string }) => row.collectionId === id,
        ),
      }),
    });
    expect(response.status).toBe(200);
    expect((await assets.request('/asset-roundtrip')).status).toBe(200);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) n FROM image_assets WHERE id='asset-private' AND userId='other-owner'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });
  test('collection deletion removes its assets, while preserving another owner', async () => {
    seed();
    asset('asset-delete');
    asset('asset-other', 'other-owner');
    await collections.request(`/${id}?language=af`, { method: 'DELETE' });
    expect((await assets.request('/asset-delete')).status).toBe(404);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) n FROM image_assets WHERE userId='other-owner' AND collectionId=?",
        )
        .get(id),
    ).toEqual({ n: 1 });
  });
  test('account erasure removes image assets', () => {
    seed();
    asset('asset-erasure', 'asset-erasure-owner');
    purgeTenantData('asset-erasure-owner');
    expect(
      db.prepare("SELECT COUNT(*) n FROM image_assets WHERE userId='asset-erasure-owner'").get(),
    ).toEqual({ n: 0 });
  });
});

describe('image restore and ownership boundaries', () => {
  test('rejects image assets linked to another owner or with invalid bytes, atomically', async () => {
    seed();
    for (const row of [
      {
        id: 'asset-invalid',
        collectionId: 'foreign-collection',
        mimeType: 'image/png',
        data: png.toString('base64'),
      },
      {
        id: 'asset-invalid',
        collectionId: id,
        mimeType: 'text/html',
        data: png.toString('base64'),
      },
      { id: 'asset-invalid', collectionId: id, mimeType: 'image/png', data: 'not base64' },
    ]) {
      const response = await data.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageAssets: [row] }),
      });
      expect(response.status).toBe(400);
      expect(
        db.prepare('SELECT COUNT(*) n FROM image_assets WHERE id=?').get('asset-invalid'),
      ).toEqual({ n: 0 });
    }
  });
});

describe('moving an illustrated lesson', () => {
  test('keeps images after moving the lesson and deleting its old collection', async () => {
    seed();
    asset('asset-move-source');
    const destination = id + '-destination';
    db.prepare(
      "INSERT INTO collections (id,title,createdAt,lastReadAt,language,userId) VALUES (?,'Destination','','','af','local')",
    ).run(destination);
    try {
      const created = await collections.request(`/${id}/lessons`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Move',
          textContent: '![photo](/api/assets/asset-move-source)',
        }),
      });
      const lesson = await created.json();
      const { default: lessons } = await import('./lessons');
      const moved = await lessons.request(`/${lesson.id}?language=af`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collectionId: destination }),
      });
      expect(moved.status).toBe(200);
      await collections.request(`/${id}?language=af`, { method: 'DELETE' });
      const row = db
        .prepare('SELECT textContent FROM lessons WHERE id=? AND userId=?')
        .get(lesson.id, 'local') as { textContent: string };
      const assetId = row.textContent.match(/\/api\/assets\/([^\s)]+)/)![1];
      expect((await assets.request('/' + assetId)).status).toBe(200);
    } finally {
      await collections.request(`/${destination}?language=af`, { method: 'DELETE' });
    }
  });
});
