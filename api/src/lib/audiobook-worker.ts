import { Database } from 'bun:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { db } from '../db';
import { normalizeOpenAiTtsBaseUrl } from '../routes/tts';
import { audioPathForLesson, deleteAudioFile } from './audio-files';
import { readBodyCapped } from './safe-fetch';

type Tier = 'vip' | 'free';
type Gender = 'female' | 'male';
export type AudiobookJob = {
  id: string;
  userId: string;
  collectionId: string;
  language: string;
  tier: Tier;
  voiceGender: Gender;
  status: string;
  totalChapters: number;
  completedChapters: number;
  currentLessonId: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
};
type Lesson = { id: string; textContent: string; audioPath: string | null };
export type Synthesizer = (text: string, job: AudiobookJob) => Promise<Uint8Array>;

export function audiobookEndpoint(tier: Tier, env: NodeJS.ProcessEnv = process.env) {
  const vip = tier === 'vip' && Boolean(env.VIP_TTS_URL?.trim());
  const raw = (vip ? env.VIP_TTS_URL : env.TTS_URL)?.trim() || '';
  const key = (vip ? env.VIP_TTS_API_KEY : env.TTS_API_KEY)?.trim() || '';
  const base = raw ? normalizeOpenAiTtsBaseUrl(raw) : 'https://api.openai.com';
  return base && (raw || key) ? { base, key } : null;
}

export function splitAudiobookText(text: string): string[] {
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining) {
    let end = 0;
    let bytes = 0;
    for (const char of remaining) {
      const size = Buffer.byteLength(char);
      if (end + char.length > 2500 || bytes + size > 4000) break;
      end += char.length;
      bytes += size;
    }
    if (end < remaining.length) {
      const part = remaining.slice(0, end);
      const boundary = Math.max(
        part.lastIndexOf('\n'),
        ...Array.from(part.matchAll(/[.!?。！？]\s*/g), (m) => (m.index ?? 0) + m[0].length),
      );
      if (boundary > 0) end = boundary;
    }
    const chunk = remaining.slice(0, end).trim();
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(end).trimStart();
  }
  return chunks;
}

export const synthesizeAudiobook: Synthesizer = async (text, job) => {
  const endpoint = audiobookEndpoint(job.tier);
  if (!endpoint) throw new Error('TTS service unavailable');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (endpoint.key) headers.Authorization = `Bearer ${endpoint.key}`;
  const response = await fetch(`${endpoint.base}/v1/audio/speech`, {
    method: 'POST',
    headers,
    redirect: endpoint.key ? 'manual' : 'follow',
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: process.env.TTS_MODEL?.trim() || 'tts-1',
      input: text,
      voice: `${job.language}:${job.voiceGender}`,
      speed: 1.0,
      response_format: 'mp3',
    }),
  });
  if (!response.ok) throw new Error('TTS synthesis failed');
  const data = await readBodyCapped(response, 10 * 1024 * 1024);
  if (!data.length) throw new Error('TTS returned empty audio');
  return data;
};

export async function processAudiobookJob(
  database: Database,
  job: AudiobookJob,
  synthesize: Synthesizer = synthesizeAudiobook,
): Promise<void> {
  const lessons = database
    .query(
      'SELECT id, textContent, audioPath FROM lessons WHERE collectionId = ? AND userId = ? AND language = ? ORDER BY sortOrder, createdAt, id',
    )
    .all(job.collectionId, job.userId, job.language) as Lesson[];
  let completed = 0;
  try {
    for (const lesson of lessons) {
      const state = database
        .query('SELECT status FROM audiobook_jobs WHERE id = ?')
        .get(job.id) as { status: string } | null;
      if (state?.status !== 'processing') return;
      const current = database
        .query('SELECT audioPath FROM lessons WHERE id = ? AND userId = ?')
        .get(lesson.id, job.userId) as { audioPath: string | null } | null;
      if (!current) throw new Error('Lesson no longer exists');
      const old = current.audioPath;
      if (
        !(
          old &&
          (!old.includes('-audiobook-') ||
            (old.endsWith(`-audiobook-${job.voiceGender}.mp3`) && fs.existsSync(old)))
        )
      ) {
        const chunks = splitAudiobookText(lesson.textContent);
        if (!chunks.length) throw new Error('Lesson text is empty');
        const buffers: Uint8Array[] = [];
        for (const chunk of chunks) buffers.push(await synthesize(chunk, job));
        const dest = audioPathForLesson(`${lesson.id}-audiobook-${job.voiceGender}`, '.mp3');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = `${dest}.${randomUUID()}.tmp`;
        try {
          fs.writeFileSync(tmp, Buffer.concat(buffers));
          const latest = database
            .query('SELECT audioPath FROM lessons WHERE id = ? AND userId = ?')
            .get(lesson.id, job.userId) as { audioPath: string | null } | null;
          const active = database
            .query('SELECT status FROM audiobook_jobs WHERE id = ?')
            .get(job.id) as { status: string } | null;
          if (active?.status !== 'processing') return;
          if (!latest) throw new Error('Lesson no longer exists');
          if (latest.audioPath === old) {
            fs.renameSync(tmp, dest);
            database
              .query('UPDATE lessons SET audioPath = ? WHERE id = ? AND userId = ?')
              .run(dest, lesson.id, job.userId);
            if (old && old !== dest && old.includes('-audiobook-')) deleteAudioFile(old);
          }
        } finally {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        }
      }
      completed++;
      database
        .query(
          "UPDATE audiobook_jobs SET completedChapters = ?, currentLessonId = ?, updatedAt = ? WHERE id = ? AND status = 'processing'",
        )
        .run(completed, lesson.id, new Date().toISOString(), job.id);
    }
    database
      .query(
        "UPDATE audiobook_jobs SET status = 'completed', currentLessonId = NULL, updatedAt = ? WHERE id = ? AND status = 'processing'",
      )
      .run(new Date().toISOString(), job.id);
  } catch {
    database
      .query(
        "UPDATE audiobook_jobs SET status = 'failed', errorMessage = ?, currentLessonId = NULL, updatedAt = ? WHERE id = ? AND status = 'processing'",
      )
      .run('Audiobook synthesis failed', new Date().toISOString(), job.id);
  }
}

let running = false;
let timer: ReturnType<typeof setInterval> | null = null;
const active: Record<Tier, number> = { vip: 0, free: 0 };
let workerSynthesizer: Synthesizer = synthesizeAudiobook;
export function kickAudiobookWorker(): void {
  if (!running) return;
  for (const tier of ['vip', 'free'] as const) {
    while (active[tier] < (tier === 'vip' ? 2 : 1)) {
      const job = db.transaction(() => {
        const next = db
          .query(
            "SELECT * FROM audiobook_jobs WHERE tier = ? AND status = 'queued' ORDER BY createdAt, rowid LIMIT 1",
          )
          .get(tier) as AudiobookJob | null;
        if (next)
          db.query(
            "UPDATE audiobook_jobs SET status = 'processing', updatedAt = ? WHERE id = ? AND status = 'queued'",
          ).run(new Date().toISOString(), next.id);
        return next;
      })();
      if (!job) break;
      active[tier]++;
      void processAudiobookJob(db, job, workerSynthesizer).finally(() => {
        active[tier]--;
        kickAudiobookWorker();
      });
    }
  }
}
export function startAudiobookWorker(options: { synthesize?: Synthesizer } = {}): void {
  if (running) return;
  workerSynthesizer = options.synthesize ?? synthesizeAudiobook;
  db.query(
    "UPDATE audiobook_jobs SET status = 'queued', updatedAt = ? WHERE status = 'processing'",
  ).run(new Date().toISOString());
  running = true;
  timer = setInterval(kickAudiobookWorker, 15_000);
  timer.unref?.();
  kickAudiobookWorker();
}
export function stopAudiobookWorker(): void {
  running = false;
  if (timer) clearInterval(timer);
  timer = null;
}
