import '../test-guard';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import path from 'path';
import { Hono } from 'hono';
import { db } from '../db';
import { libraryLessonIdFor, loadLibraryBook } from '../lib/library-content';
import { purgeTenantData } from '../lib/account-deletion';
import { buildUserExport } from '../lib/user-export';
import { makeAdminRoutes } from './admin';
import { makeAnnotationRoutes } from './annotations';

const a = 'annotation-test-a';
const b = 'annotation-test-b';
const admin = 'annotation-test-admin';
const collection = 'library-es-cuento-corto';
const lesson = libraryLessonIdFor('es', 'cuento-corto', '01.md');
const now = '2026-01-01T00:00:00Z';
const oldRoot = process.env.LIBRARY_CONTENT_ROOT;
const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId', c.req.header('X-Test-User') || a);
  await next();
});
app.route(
  '/api/annotations',
  makeAnnotationRoutes((c) => c.get('userId') as string),
);
app.route(
  '/api/admin',
  makeAdminRoutes({
    enabled: true,
    emails: new Set(['admin@example.test']),
    resolveEmail: (id) => (id === admin ? 'admin@example.test' : null),
  }),
);

function clean() {
  db.prepare(
    'DELETE FROM annotation_reports WHERE reporterUserId IN (?, ?) OR annotationId IN (SELECT id FROM reader_annotations WHERE userId IN (?, ?))',
  ).run(a, b, a, b);
  db.prepare(
    'DELETE FROM user_blocks WHERE blockerUserId IN (?, ?) OR blockedUserId IN (?, ?)',
  ).run(a, b, a, b);
  db.prepare('DELETE FROM reader_annotations WHERE userId IN (?, ?)').run(a, b);
  db.prepare('DELETE FROM lessons WHERE userId IN (?, ?)').run(a, b);
  db.prepare('DELETE FROM collections WHERE userId IN (?, ?)').run(a, b);
  db.prepare('DELETE FROM admin_audit_log WHERE actorUserId = ?').run(admin);
}
function seed(user: string, col: string, id: string, text: string) {
  db.prepare(
    'INSERT INTO collections (id,userId,title,author,language,createdAt,lastReadAt) VALUES (?,?,?,?,?,?,?)',
  ).run(col, user, 'Book', 'Author', 'es', now, now);
  db.prepare(
    'INSERT INTO lessons (id,userId,collectionId,title,textContent,language,createdAt,lastReadAt) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, user, col, 'Chapter', text, 'es', now, now);
}
function req(user: string, url: string, method = 'GET', body?: unknown) {
  return app.request(url, {
    method,
    headers: { 'X-Test-User': user, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const payload = (collectionId: string, lessonId: string, isPublic = false) => ({
  collectionId,
  lessonId,
  blockIndex: 10,
  startWord: 0,
  endWord: 1,
  quoteText: 'Había una vez',
  note: 'A note',
  isPublic,
});
const listUrl = `/api/annotations?collectionId=${collection}&lessonId=${lesson}`;
const publicUrl = `/api/annotations/public?collectionId=${collection}&lessonId=${lesson}`;

beforeAll(() => {
  process.env.LIBRARY_CONTENT_ROOT = path.resolve(
    import.meta.dir,
    '../test-fixtures/library-content',
  );
});
beforeEach(() => {
  clean();
  const text = loadLibraryBook('es', 'cuento-corto')!.lessons[0].markdown;
  seed(a, collection, lesson, text);
  seed(b, collection, lesson, text);
  seed(a, 'private-book', 'private-lesson', 'Había una vez');
  seed(a, 'library-es-fake', 'fake-lesson', 'Había una vez');
});
afterAll(() => {
  clean();
  if (oldRoot === undefined) delete process.env.LIBRARY_CONTENT_ROOT;
  else process.env.LIBRARY_CONTENT_ROOT = oldRoot;
});

describe('annotations', () => {
  test('personal CRUD is scoped to the owner and validates input', async () => {
    const created = await req(
      a,
      '/api/annotations',
      'POST',
      payload('private-book', 'private-lesson'),
    );
    expect(created.status).toBe(201);
    const row = (await created.json()) as { id: string; publicBookKey: string | null };
    expect(row.publicBookKey).toBeNull();
    expect(
      (await (await req(a, '/api/annotations?collectionId=private-book')).json()).items,
    ).toHaveLength(1);
    expect(
      (await (await req(b, '/api/annotations?collectionId=private-book')).json()).items,
    ).toHaveLength(0);
    expect((await req(b, `/api/annotations/${row.id}`, 'PATCH', { note: 'intruder' })).status).toBe(
      404,
    );
    expect((await req(b, `/api/annotations/${row.id}`, 'DELETE')).status).toBe(404);
    const updated = await req(a, `/api/annotations/${row.id}`, 'PATCH', {
      note: 'Changed',
      color: 'sage',
    });
    expect((await updated.json()).note).toBe('Changed');
    expect((await req(a, `/api/annotations/${row.id}`, 'PATCH', { isPublic: true })).status).toBe(
      400,
    );
    expect(
      (
        await req(a, '/api/annotations', 'POST', {
          ...payload('private-book', 'private-lesson'),
          endWord: -1,
        })
      ).status,
    ).toBe(400);
    expect((await req(a, `/api/annotations/${row.id}`, 'DELETE')).status).toBe(200);
    expect(
      (await (await req(a, '/api/annotations?collectionId=private-book')).json()).items,
    ).toHaveLength(0);
  });
  test('rejects private and forged public books and reports share eligibility', async () => {
    expect(
      (await req(a, '/api/annotations', 'POST', payload('private-book', 'private-lesson', true)))
        .status,
    ).toBe(400);
    expect(
      (await req(a, '/api/annotations', 'POST', payload('library-es-fake', 'fake-lesson', true)))
        .status,
    ).toBe(400);
    expect(
      (
        await req(a, '/api/annotations', 'POST', {
          ...payload(collection, lesson, true),
          quoteText: 'not in book',
        })
      ).status,
    ).toBe(400);
    expect((await (await req(a, listUrl)).json()).canSharePublic).toBe(true);
    expect(
      (
        await (
          await req(a, '/api/annotations?collectionId=library-es-fake&lessonId=fake-lesson')
        ).json()
      ).canSharePublic,
    ).toBe(false);
    expect(
      (
        await (
          await req(a, '/api/annotations/public?collectionId=library-es-fake&lessonId=fake-lesson')
        ).json()
      ).items,
    ).toEqual([]);
  });
  test('sharing a personal note rechecks its source and editing a shared chapter hides it', async () => {
    const created = await req(a, '/api/annotations', 'POST', payload(collection, lesson));
    const row = (await created.json()) as { id: string };
    expect((await req(a, `/api/annotations/${row.id}`, 'PATCH', { isPublic: true })).status).toBe(
      200,
    );
    expect((await (await req(b, publicUrl)).json()).items).toHaveLength(1);
    db.prepare('UPDATE lessons SET textContent = ? WHERE userId = ? AND id = ?').run(
      'Había una vez changed',
      a,
      lesson,
    );
    expect((await (await req(b, publicUrl)).json()).items).toHaveLength(0);
    expect((await req(a, `/api/annotations/${row.id}`, 'PATCH', { isPublic: true })).status).toBe(
      400,
    );
    const updated = await req(a, `/api/annotations/${row.id}`, 'PATCH', { note: 'Private edit' });
    expect(updated.status).toBe(200);
    expect((await updated.json()).isPublic).toBe(0);
  });
  test('public visibility, anonymous alias, report, block, unblock and admin moderation', async () => {
    const create = await req(a, '/api/annotations', 'POST', payload(collection, lesson, true));
    expect(create.status).toBe(201);
    const row = (await create.json()) as { id: string };
    const response = await req(b, publicUrl);
    const text = await response.text();
    const data = JSON.parse(text);
    expect(data.items).toHaveLength(1);
    expect(data.items[0].author).toMatch(/^Reader Fox #\d{4}$/);
    expect(data.items[0].isMine).toBe(false);
    expect(text).not.toContain('email');
    expect(text).not.toContain('name');
    expect(
      (await req(b, `/api/annotations/${row.id}/report`, 'POST', { reason: 'Abuse' })).status,
    ).toBe(201);
    expect((await req(b, `/api/annotations/block/${a}`, 'POST')).status).toBe(200);
    expect((await (await req(b, publicUrl)).json()).items).toHaveLength(0);
    expect((await req(b, `/api/annotations/block/${a}`, 'DELETE')).status).toBe(200);
    expect((await (await req(b, publicUrl)).json()).items).toHaveLength(1);
    expect((await req(b, `/api/admin/annotations/${row.id}/hide`, 'POST')).status).toBe(403);
    expect((await req(admin, `/api/admin/annotations/${row.id}/hide`, 'POST')).status).toBe(200);
    expect((await (await req(b, publicUrl)).json()).items).toHaveLength(0);
    expect(
      (await req(b, `/api/annotations/${row.id}/report`, 'POST', { reason: 'again' })).status,
    ).toBe(404);
    expect((await req(a, `/api/annotations/${row.id}`, 'PATCH', { isPublic: true })).status).toBe(
      200,
    );
    expect((await (await req(b, publicUrl)).json()).items).toHaveLength(0);
    expect(
      db.prepare('SELECT action FROM admin_audit_log WHERE actorUserId = ?').get(admin),
    ).toEqual({ action: 'hide_annotation' });
  });
  test('export and account erasure include annotations, reports, and blocks', async () => {
    const res = await req(a, '/api/annotations', 'POST', payload(collection, lesson, true));
    const row = (await res.json()) as { id: string };
    await req(b, `/api/annotations/${row.id}/report`, 'POST', { reason: 'reason' });
    await req(b, `/api/annotations/block/${a}`, 'POST');
    expect(buildUserExport(a).readerAnnotations).toHaveLength(1);
    expect(buildUserExport(b).readerAnnotations).toHaveLength(0);
    purgeTenantData(a);
    expect(db.prepare('SELECT 1 FROM reader_annotations WHERE id = ?').get(row.id)).toBeNull();
    expect(
      db.prepare('SELECT 1 FROM annotation_reports WHERE annotationId = ?').get(row.id),
    ).toBeNull();
    expect(db.prepare('SELECT 1 FROM user_blocks WHERE blockedUserId = ?').get(a)).toBeNull();
  });
});
