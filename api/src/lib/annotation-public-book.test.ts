import '../test-guard';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import path from 'path';
import { libraryLessonIdFor } from './library-content';
import { verifiedPublicBookKey } from './annotation-public-book';

const database = new Database(':memory:');
const collectionId = 'library-es-cuento-corto';
const lessonId = libraryLessonIdFor('es', 'cuento-corto', '01.md');
const previousRoot = process.env.LIBRARY_CONTENT_ROOT;

beforeAll(() => {
  process.env.LIBRARY_CONTENT_ROOT = path.resolve(
    import.meta.dir,
    '../test-fixtures/library-content',
  );
  database.exec(`
    CREATE TABLE collections (id TEXT, userId TEXT, language TEXT);
    CREATE TABLE lessons (id TEXT, collectionId TEXT, userId TEXT, language TEXT, textContent TEXT);
  `);
  database.prepare('INSERT INTO collections VALUES (?, ?, ?)').run(collectionId, 'owner', 'es');
  database
    .prepare('INSERT INTO lessons VALUES (?, ?, ?, ?, ?)')
    .run(lessonId, collectionId, 'owner', 'es', '# 1. Uno\n\nHabía una vez un gato.\n');
});

afterAll(() => {
  if (previousRoot === undefined) delete process.env.LIBRARY_CONTENT_ROOT;
  else process.env.LIBRARY_CONTENT_ROOT = previousRoot;
  database.close();
});

describe('verified public book key', () => {
  test('accepts an owned catalog lesson and normalized quote', () => {
    expect(
      verifiedPublicBookKey(database, 'owner', collectionId, lessonId, 'Había   una vez'),
    ).toBe(`${collectionId}::${lessonId}`);
  });

  test('rejects another user, spoofed IDs, unmatched text, and empty quotes', () => {
    expect(verifiedPublicBookKey(database, 'other', collectionId, lessonId, 'Había')).toBeNull();
    expect(
      verifiedPublicBookKey(database, 'owner', collectionId, 'private-lesson', 'Había'),
    ).toBeNull();
    expect(
      verifiedPublicBookKey(database, 'owner', collectionId, lessonId, 'private text'),
    ).toBeNull();
    expect(verifiedPublicBookKey(database, 'owner', collectionId, lessonId, '  ')).toBeNull();
    database
      .prepare('INSERT INTO collections VALUES (?, ?, ?)')
      .run('library-es-fake', 'owner', 'es');
    database
      .prepare('INSERT INTO lessons VALUES (?, ?, ?, ?, ?)')
      .run('fake', 'library-es-fake', 'owner', 'es', 'Había');
    expect(verifiedPublicBookKey(database, 'owner', 'library-es-fake', 'fake', 'Había')).toBeNull();
  });

  test('rejects a modified private copy even when it contains a catalog quote', () => {
    database
      .prepare('UPDATE lessons SET textContent = ? WHERE id = ?')
      .run('Había private', lessonId);
    expect(verifiedPublicBookKey(database, 'owner', collectionId, lessonId, 'Había')).toBeNull();
  });
});
