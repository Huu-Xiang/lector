import {
  getActiveLanguage,
  getAllCollections,
  getCollection,
  getKnownWordsMap,
  getLesson,
  getLessonsForCollection,
  peekLesson,
  type Collection,
  type LessonSummary,
} from './data-layer';
import { activeTenantId } from './language-cache';

type Job = { controller: AbortController; promise: Promise<void>; consumers: number };
const jobs = new Map<string, Job>();

export function resumeLesson(lessons: LessonSummary[]): string | null {
  const readable = lessons.filter(
    (lesson) =>
      lesson.progress_percentComplete < 95 &&
      (lesson.transcriptionStatus == null || lesson.transcriptionStatus === 'done'),
  );
  const started = readable.filter(
    (lesson) => lesson.progress_percentComplete > 0 || lesson.progress_scrollPosition > 0,
  );
  return (
    started.reduce<LessonSummary | undefined>(
      (current, lesson) => (!current || lesson.lastReadAt > current.lastReadAt ? lesson : current),
      undefined,
    )?.id ??
    readable[0]?.id ??
    null
  );
}

export function prefetchLesson(id: string, signal?: AbortSignal): Promise<void> {
  const tenant = activeTenantId();
  if (!tenant || signal?.aborted || peekLesson(id)) return Promise.resolve();
  const key = JSON.stringify([tenant, getActiveLanguage(), id]);
  let job = jobs.get(key);
  if (!job || job.controller.signal.aborted) {
    const controller = new AbortController();
    const promise = getLesson(id, { signal: controller.signal })
      .then(() => undefined)
      .catch(() => undefined);
    job = { controller, promise, consumers: 0 };
    jobs.set(key, job);
    const current = job;
    void promise.finally(() => {
      if (jobs.get(key) === current) jobs.delete(key);
    });
  }
  job.consumers++;
  const current = job;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    signal?.removeEventListener('abort', release);
    if (--current.consumers === 0) current.controller.abort();
  };
  signal?.addEventListener('abort', release, { once: true });
  return current.promise.finally(release);
}

export function prefetchNextChapter(
  lessonId: string,
  siblings: LessonSummary[],
  signal: AbortSignal,
): Promise<void> {
  const index = siblings.findIndex((lesson) => lesson.id === lessonId);
  const next = index >= 0 ? siblings[index + 1] : undefined;
  if (!next || (next.transcriptionStatus && next.transcriptionStatus !== 'done'))
    return Promise.resolve();
  return prefetchLesson(next.id, signal);
}

export async function prefetchCollection(collection: Collection): Promise<void> {
  if (collection.onlyLessonId) {
    await Promise.allSettled([prefetchLesson(collection.onlyLessonId), getKnownWordsMap()]);
    return;
  }
  await Promise.allSettled([getCollection(collection.id), getLessonsForCollection(collection.id)]);
}

export async function warmContinueReading(signal: AbortSignal): Promise<void> {
  const tenant = activeTenantId();
  const language = getActiveLanguage();
  const collections = await getAllCollections();
  if (signal.aborted || tenant !== activeTenantId() || language !== getActiveLanguage()) return;
  const collection = [...collections]
    .filter((book) => book.avgProgress < 95 && book.lastReadAt)
    .sort((a, b) => b.lastReadAt.localeCompare(a.lastReadAt))[0];
  if (!collection) return;
  const lessons = collection.onlyLessonId ? [] : await getLessonsForCollection(collection.id);
  if (signal.aborted || tenant !== activeTenantId() || language !== getActiveLanguage()) return;
  const id = collection.onlyLessonId || resumeLesson(lessons);
  if (id) await Promise.allSettled([prefetchLesson(id, signal), getKnownWordsMap()]);
}
