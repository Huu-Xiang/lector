import type { Database } from 'bun:sqlite';
import { isValidLanguageCode } from './languages';
import { libraryLessonIdFor, loadLibraryBook } from './library-content';

export function normalizedAnnotationText(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function verifiedPublicBookKey(
  database: Database,
  userId: string,
  collectionId: string,
  lessonId: string,
  quoteText?: string,
): string | null {
  const owned = database
    .prepare(
      `SELECT c.language, l.textContent FROM collections c JOIN lessons l
       ON l.collectionId = c.id AND l.userId = c.userId AND l.language = c.language
       WHERE c.userId = ? AND c.id = ? AND l.id = ?`,
    )
    .get(userId, collectionId, lessonId) as { language: string; textContent: string } | undefined;
  if (!owned || !isValidLanguageCode(owned.language)) return null;
  const prefix = `library-${owned.language}-`;
  if (!collectionId.startsWith(prefix)) return null;
  const slug = collectionId.slice(prefix.length);
  const quote = quoteText === undefined ? null : normalizedAnnotationText(quoteText);
  if (quoteText !== undefined && !quote) return null;
  const book = loadLibraryBook(owned.language, slug);
  const lesson = book?.lessons.find(
    (item) => libraryLessonIdFor(owned.language, slug, item.sourceFile) === lessonId,
  );
  if (
    !lesson ||
    normalizedAnnotationText(owned.textContent) !== normalizedAnnotationText(lesson.markdown) ||
    (quote !== null && !normalizedAnnotationText(lesson.markdown).includes(quote))
  )
    return null;
  return `${collectionId}::${lessonId}`;
}
