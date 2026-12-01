import type { Database } from 'bun:sqlite';
import type { Context } from 'hono';
import { db } from '../db';
import { audioContentType } from './audio-files';

export async function serveLessonAudio(
  c: Context,
  userId: string,
  id: string,
  language: string,
  database: Database = db,
): Promise<Response> {
  const lesson = database
    .prepare('SELECT audioPath FROM lessons WHERE id = ? AND userId = ? AND language = ?')
    .get(id, userId, language) as { audioPath: string | null } | null;
  if (!lesson?.audioPath) return c.json({ error: 'Lesson has no audio' }, 404);
  const file = Bun.file(lesson.audioPath);
  if (!(await file.exists())) return c.json({ error: 'Audio file is missing' }, 404);
  const size = file.size;
  const headers = new Headers({
    'Content-Type': audioContentType(lesson.audioPath),
    'Accept-Ranges': 'bytes',
  });
  const range = c.req.header('range');
  let start = 0;
  let end = size - 1;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2]))
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size)
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length', String(Math.max(0, end - start + 1)));
  return new Response(c.req.method === 'HEAD' ? null : range ? file.slice(start, end + 1) : file, {
    status: range ? 206 : 200,
    headers,
  });
}
