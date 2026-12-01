import '../test-guard';
import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { unlinkSync } from 'node:fs';
import { nativeCors } from '../lib/native-cors';
import {
  makeNativeMediaIdentity,
  assertNativeMediaBootable,
  signMediaTicket,
  verifyMediaTicket,
} from '../lib/native-media';
import { makeNativeMediaRoutes } from './native-media';
import { NativeSessions, migrateNativeSessions } from '../lib/native-sessions';
import { makeSessionMiddleware } from '../lib/session';
import { makePatMiddleware } from '../lib/auth';

test('media capability binds tenant/language/family and supports Range, expiry and revocation', async () => {
  const key = 'native-test-media-signing-key-'.repeat(2);
  const saved = process.env.NATIVE_MEDIA_SIGNING_KEY;
  process.env.NATIVE_MEDIA_SIGNING_KEY = key;
  const database = new Database(':memory:');
  const path = `/tmp/readfox-native-media-${crypto.randomUUID()}.mp3`;
  await Bun.write(path, '0123456789');
  try {
    database.exec(`CREATE TABLE user (id TEXT PRIMARY KEY); CREATE TABLE session (id TEXT PRIMARY KEY,userId TEXT,expiresAt TEXT);
      CREATE TABLE lessons (id TEXT,userId TEXT,language TEXT,audioPath TEXT); INSERT INTO user VALUES ('a'); INSERT INTO session VALUES ('p','a','2999-01-01');`);
    database.prepare('INSERT INTO lessons VALUES (?,?,?,?)').run('lesson', 'a', 'en', path);
    migrateNativeSessions(database);
    const devices = new NativeSessions(database, 'https://readfox.app', Date.now, () => false);
    const credentials = devices.issue('a', 'p');
    const access = devices.access(credentials.accessToken);
    if (access.kind !== 'valid') throw new Error('Missing family');
    const payload = {
      family: access.family.id,
      user: 'a',
      lesson: 'lesson',
      language: 'en',
      exp: Date.now() + 60000,
      purpose: 'audio-read' as const,
    };
    const token = signMediaTicket(payload, key);
    const app = new Hono();
    app.use('*', nativeCors([]));
    app.use(
      '*',
      makeNativeMediaIdentity(() => devices, true),
    );
    app.use(
      '*',
      makeSessionMiddleware(true, () => {
        throw new Error('No cookies');
      }),
    );
    app.use(
      '*',
      makePatMiddleware(true, () => devices),
    );
    app.route('/api/native-media', makeNativeMediaRoutes(true, database));
    const get = (ticket = token, range = 'bytes=2-4', method = 'GET') =>
      app.request('/api/native-media/audio?ticket=' + ticket, {
        method,
        headers: { Origin: 'capacitor://localhost', Range: range },
      });
    const disabled = new Hono();
    disabled.use(
      '*',
      makeNativeMediaIdentity(() => devices, false),
    );
    expect((await disabled.request('/api/native-media/audio?ticket=' + token)).status).toBe(404);
    const partial = await get();
    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe('bytes 2-4/10');
    expect(partial.headers.get('Cache-Control')).toContain('no-store');
    expect(await partial.text()).toBe('234');
    expect(await (await get(token, 'bytes=-2')).text()).toBe('89');
    expect((await get(token, 'bytes=100-200')).status).toBe(416);
    expect((await get(token, 'nonsense')).status).toBe(416);
    expect(await (await get(token, 'bytes=0-1', 'HEAD')).text()).toBe('');
    expect((await get(token + 'tampered')).status).toBe(401);
    expect(verifyMediaTicket(token, devices, Date.now() + 60001, key)).toBeNull();
    expect((await get(signMediaTicket({ ...payload, user: 'b' }, key))).status).toBe(401);
    expect((await get(signMediaTicket({ ...payload, language: 'fr' }, key))).status).toBe(404);
    devices.revoke(credentials.refreshToken);
    expect((await get()).status).toBe(401);
  } finally {
    database.close();
    unlinkSync(path);
    if (saved === undefined) delete process.env.NATIVE_MEDIA_SIGNING_KEY;
    else process.env.NATIVE_MEDIA_SIGNING_KEY = saved;
  }
});

test('key rotation verifies old tickets only until the fixed overlap deadline', () => {
  const database = new Database(':memory:');
  database.exec(`CREATE TABLE user (id TEXT PRIMARY KEY); CREATE TABLE session (id TEXT PRIMARY KEY,userId TEXT,expiresAt TEXT);
    INSERT INTO user VALUES ('rotation'); INSERT INTO session VALUES ('rotation-parent','rotation','2999-01-01');`);
  migrateNativeSessions(database);
  const devices = new NativeSessions(database, 'https://readfox.app', Date.now, () => false);
  const value = devices.access(devices.issue('rotation', 'rotation-parent').accessToken);
  if (value.kind !== 'valid') throw new Error('Missing family');
  const now = Date.now();
  const old = 'old-media-signing-secret-'.repeat(2);
  const saved = [
    process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY,
    process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL,
  ];
  try {
    process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY = old;
    process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL = String(now + 30000);
    const token = signMediaTicket(
      {
        family: value.family.id,
        user: 'rotation',
        lesson: 'l',
        language: 'en',
        exp: now + 60000,
        purpose: 'audio-read',
      },
      old,
    );
    expect(
      verifyMediaTicket(token, devices, now, 'new-media-signing-secret-'.repeat(2)),
    ).not.toBeNull();
    expect(
      verifyMediaTicket(token, devices, now + 30001, 'new-media-signing-secret-'.repeat(2)),
    ).toBeNull();
  } finally {
    database.close();
    if (saved[0] === undefined) delete process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY;
    else process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY = saved[0];
    if (saved[1] === undefined) delete process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL;
    else process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL = saved[1];
  }
});

test('native media startup rejects missing keys and unbounded overlap, but ignores an expired previous key', () => {
  const keys = [
    'NATIVE_MEDIA_ENABLED',
    'NATIVE_MEDIA_SIGNING_KEY',
    'NATIVE_MEDIA_PREVIOUS_SIGNING_KEY',
    'NATIVE_MEDIA_PREVIOUS_KEY_UNTIL',
  ] as const;
  const saved = keys.map((key) => process.env[key]);
  try {
    process.env.NATIVE_MEDIA_ENABLED = '1';
    delete process.env.NATIVE_MEDIA_SIGNING_KEY;
    delete process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY;
    expect(() => assertNativeMediaBootable()).toThrow();
    process.env.NATIVE_MEDIA_SIGNING_KEY = 'current-media-key-'.repeat(3);
    process.env.NATIVE_MEDIA_PREVIOUS_SIGNING_KEY = 'previous-media-key-'.repeat(3);
    process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL = String(Date.now() - 1000);
    expect(() => assertNativeMediaBootable()).not.toThrow();
    process.env.NATIVE_MEDIA_PREVIOUS_KEY_UNTIL = String(Date.now() + 120000);
    expect(() => assertNativeMediaBootable()).toThrow();
  } finally {
    keys.forEach((key, index) => {
      if (saved[index] === undefined) delete process.env[key];
      else process.env[key] = saved[index];
    });
  }
});
