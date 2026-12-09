import '../test-guard';
import { afterAll, beforeEach, describe, expect, test, spyOn } from 'bun:test';
import fs from 'node:fs';
import { db } from '../db';
import { entitlements } from './entitlements';
import app from '../routes/collections';
import {
  audiobookEndpoint,
  processAudiobookJob,
  splitAudiobookText,
  startAudiobookWorker,
  stopAudiobookWorker,
  type AudiobookJob,
} from './audiobook-worker';

const now = '2026-01-01T00:00:00.000Z';
const prefix = 'audiobook-test-';
function collection(id: string, user = 'local') {
  db.query(
    'INSERT INTO collections (id, userId, language, title, createdAt, lastReadAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, user, 'en', id, now, now);
}
function lesson(id: string, col: string, audio: string | null = null) {
  db.query(
    'INSERT INTO lessons (id,userId,collectionId,language,title,textContent,createdAt,lastReadAt,audioPath) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run(id, 'local', col, 'en', id, 'Hello world.', now, now, audio);
}
function job(id: string, col: string, status = 'processing') {
  db.query(
    'INSERT INTO audiobook_jobs (id,userId,collectionId,language,tier,voiceGender,status,totalChapters,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(id, 'local', col, 'en', 'free', 'female', status, 2, now, now);
  return db.query('SELECT * FROM audiobook_jobs WHERE id = ?').get(id) as AudiobookJob;
}
function cleanup() {
  stopAudiobookWorker();
  for (const row of db
    .query('SELECT audioPath FROM lessons WHERE id LIKE ? AND audioPath IS NOT NULL')
    .all(`${prefix}%`) as { audioPath: string }[])
    if (row.audioPath.includes('-audiobook-')) fs.rmSync(row.audioPath, { force: true });
  db.query('DELETE FROM audiobook_jobs WHERE id LIKE ? OR collectionId LIKE ?').run(
    `${prefix}%`,
    `${prefix}%`,
  );
  db.query('DELETE FROM lessons WHERE id LIKE ?').run(`${prefix}%`);
  db.query('DELETE FROM collections WHERE id LIKE ?').run(`${prefix}%`);
}
beforeEach(cleanup);
afterAll(cleanup);
describe('audiobook worker', () => {
  test('routes lanes and bounds text chunks', () => {
    const env = {
      TTS_URL: 'https://free.test/v1',
      TTS_API_KEY: 'free',
      VIP_TTS_URL: 'https://vip.test/v1',
      VIP_TTS_API_KEY: 'vip',
    };
    expect(audiobookEndpoint('vip', env)).toEqual({ base: 'https://vip.test', key: 'vip' });
    expect(audiobookEndpoint('free', env)).toEqual({ base: 'https://free.test', key: 'free' });
    expect(audiobookEndpoint('vip', { ...env, VIP_TTS_URL: '' })).toEqual({
      base: 'https://free.test',
      key: 'free',
    });
    expect(
      splitAudiobookText('中'.repeat(3000)).every(
        (x) => x.length <= 2500 && Buffer.byteLength(x) <= 4000,
      ),
    ).toBe(true);
  });
  test('persists chapters as they finish and preserves uploaded audio', async () => {
    const col = `${prefix}book`;
    collection(col);
    lesson(`${prefix}1`, col);
    lesson(`${prefix}2`, col);
    lesson(`${prefix}3`, col, '/uploads/user.mp3');
    const j = job(`${prefix}job`, col);
    let calls = 0;
    await processAudiobookJob(db, j, async () => {
      if (++calls === 2) {
        expect(
          (db.query('SELECT completedChapters FROM audiobook_jobs WHERE id = ?').get(j.id) as any)
            .completedChapters,
        ).toBe(1);
        expect(
          (db.query('SELECT audioPath FROM lessons WHERE id = ?').get(`${prefix}1`) as any)
            .audioPath,
        ).toContain('-audiobook-female.mp3');
      }
      return Buffer.from('audio');
    });
    expect(calls).toBe(2);
    expect(
      (db.query('SELECT audioPath FROM lessons WHERE id = ?').get(`${prefix}3`) as any).audioPath,
    ).toBe('/uploads/user.mp3');
    expect(
      db
        .query('SELECT status, completedChapters FROM audiobook_jobs WHERE id = ?')
        .get(j.id) as any,
    ).toEqual({ status: 'completed', completedChapters: 3 });
  });
  test('recovers processing and resumes generated chapters', async () => {
    const col = `${prefix}resume`;
    collection(col);
    lesson(`${prefix}1`, col);
    job(`${prefix}job`, col);
    let calls = 0;
    startAudiobookWorker({
      synthesize: async () => {
        calls++;
        return Buffer.from('audio');
      },
    });
    for (
      let i = 0;
      i < 100 &&
      (db.query('SELECT status FROM audiobook_jobs WHERE id = ?').get(`${prefix}job`) as any)
        .status !== 'completed';
      i++
    )
      await Bun.sleep(5);
    expect(calls).toBe(1);
    stopAudiobookWorker();
    db.query("UPDATE audiobook_jobs SET status = 'processing' WHERE id = ?").run(`${prefix}job`);
    startAudiobookWorker({
      synthesize: async () => {
        calls++;
        return Buffer.from('audio');
      },
    });
    for (
      let i = 0;
      i < 100 &&
      (db.query('SELECT status FROM audiobook_jobs WHERE id = ?').get(`${prefix}job`) as any)
        .status !== 'completed';
      i++
    )
      await Bun.sleep(5);
    expect(calls).toBe(1);
  });
  test('deduplicates, isolates ownership, limits free jobs and cancels', async () => {
    const a = `${prefix}a`,
      b = `${prefix}b`,
      other = `${prefix}other`;
    collection(a);
    collection(b);
    collection(other, 'other');
    const old = process.env.TTS_URL;
    process.env.TTS_URL = 'https://free.test';
    const originalPlan = entitlements.resolveEntitlements.bind(entitlements);
    const plan = spyOn(entitlements, 'resolveEntitlements').mockImplementation((...args) => ({
      ...originalPlan(...args),
      plan: 'free',
    }));
    const post = (id: string) =>
      app.request(`/${id}/audiobook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    try {
      expect((await post(other)).status).toBe(404);
      expect((await post(a)).status).toBe(201);
      expect((await post(a)).status).toBe(200);
      const limited = await post(b);
      expect(limited.status).toBe(409);
      expect((await limited.json()).code).toBe('FREE_AUDIOBOOK_LIMIT');
      const cancelled = await app.request(`/${a}/audiobook`, { method: 'DELETE' });
      expect((await cancelled.json()).job.status).toBe('cancelled');
      expect((await post(b)).status).toBe(201);
    } finally {
      plan.mockRestore();
      if (old === undefined) delete process.env.TTS_URL;
      else process.env.TTS_URL = old;
    }
  });
});
