import './test-guard';
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';
import { migrateBooks, migrateImageAssets } from './db';

test('image schema is additive and idempotent and legacy EPUB migration saves bytes before removing the source', () => {
  const database = new Database(':memory:');
  const file = path.join(process.env.DATA_DIR!, 'legacy-image.epub');
  const zip = new AdmZip();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=',
    'base64',
  );
  zip.addFile(
    'META-INF/container.xml',
    Buffer.from('<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>'),
  );
  zip.addFile(
    'book.opf',
    Buffer.from(
      '<package><metadata><title>Legacy</title></metadata><manifest><item id="ch" href="chapter.xhtml"/><item id="cover" href="image.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="ch"/></spine></package>',
    ),
  );
  zip.addFile('chapter.xhtml', Buffer.from('<html><body><img src="image.png"/></body></html>'));
  zip.addFile('image.png', png);
  fs.writeFileSync(file, zip.toBuffer());
  database.exec(`CREATE TABLE books (id TEXT, title TEXT, author TEXT, coverUrl TEXT, fileType TEXT, filePath TEXT, createdAt TEXT, lastReadAt TEXT);
    CREATE TABLE collections (id TEXT PRIMARY KEY,title TEXT,author TEXT,coverUrl TEXT,createdAt TEXT,lastReadAt TEXT);
    CREATE TABLE lessons (id TEXT PRIMARY KEY, collectionId TEXT,title TEXT,sortOrder INTEGER,textContent TEXT,progress_scrollPosition INTEGER,progress_percentComplete REAL,wordCount INTEGER,createdAt TEXT,lastReadAt TEXT);`);
  database
    .prepare("INSERT INTO books VALUES ('old','Legacy','Author',NULL,'epub',?,'','')")
    .run(file);
  try {
    migrateImageAssets(database);
    migrateImageAssets(database);
    migrateBooks(database);
    const image = database.prepare('SELECT id,userId,data FROM image_assets').get() as {
      id: string;
      userId: string;
      data: Uint8Array;
    };
    expect(image.userId).toBe('local');
    expect(Buffer.from(image.data)).toEqual(png);
    expect(database.prepare('SELECT coverUrl FROM collections').get()).toEqual({
      coverUrl: `/api/assets/${image.id}`,
    });
    expect(fs.existsSync(file)).toBe(false);
    migrateImageAssets(database);
    expect(database.prepare('SELECT COUNT(*) n FROM image_assets').get()).toEqual({ n: 1 });
  } finally {
    database.close();
    fs.rmSync(file, { force: true });
  }
});
