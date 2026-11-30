import { describe, test, expect } from 'bun:test';
import AdmZip from 'adm-zip';
import { parseEpub } from './epub-parser';

describe('parseEpub DoS guards', () => {
  test('rejects an archive with too many entries (zip-bomb guard)', () => {
    const zip = new AdmZip();
    for (let i = 0; i < 5001; i++) zip.addFile(`f${i}.txt`, Buffer.from('x'));
    expect(() => parseEpub(zip.toBuffer())).toThrow('too many entries');
  });
});

function richEpub(encoding: 'utf8' | 'utf16le' | 'utf16be' = 'utf8', epub2 = false) {
  const zip = new AdmZip();
  function xml(value: string) {
    const declaration = `<?xml version='1.0' encoding='${encoding === 'utf8' ? 'UTF-8' : 'utf-16'}'?>`;
    if (encoding === 'utf8') return Buffer.from(declaration + value);
    const bytes = Buffer.from('\ufeff' + declaration + value, 'utf16le');
    return encoding === 'utf16be' ? bytes.swap16() : bytes;
  }
  zip.addFile(
    'META-INF/container.xml',
    xml(
      "<c:container xmlns:c='urn:oasis:names:tc:opendocument:xmlns:container'><c:rootfiles><c:rootfile full-path='OPS/My%20Book/book.opf'/></c:rootfiles></c:container>",
    ),
  );
  zip.addFile(
    'OPS/My Book/book.opf',
    xml(
      `<o:package xmlns:o='http://www.idpf.org/2007/opf' xmlns:d='http://purl.org/dc/elements/1.1/'><o:metadata><d:title>Book &amp; Stories</d:title><d:creator>作者</d:creator>${epub2 ? "<o:meta name='cover' content='cover'/>" : ''}</o:metadata><o:manifest><o:item id='chapter' href='text/ch%201.xhtml#start' media-type='application/xhtml+xml'/><o:item id='cover' href='images/%E5%9B%BE%20%26%20art.png' media-type='image/png' ${epub2 ? '' : "properties='cover-image'"}/></o:manifest><o:spine><o:itemref idref='chapter'/></o:spine></o:package>`,
    ),
  );
  zip.addFile(
    'OPS/My Book/text/ch 1.xhtml',
    xml(
      "<html xmlns='http://www.w3.org/1999/xhtml'><body><img src='../images/%E5%9B%BE%20%26%20art.png#view' alt='图'/></body></html>",
    ),
  );
  zip.addFile(
    'OPS/My Book/IMAGES/图 & art.PNG',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1sAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  return zip;
}

describe('EPUB XML, images and encodings', () => {
  for (const encoding of ['utf8', 'utf16le', 'utf16be'] as const) {
    test(`imports namespaced single-quoted ${encoding} OPF and image-only chapters`, () => {
      const result = parseEpub(richEpub(encoding).toBuffer());
      expect(result.title).toBe('Book & Stories');
      expect(result.author).toBe('作者');
      expect(result.chapters).toHaveLength(1);
      expect(result.images).toHaveLength(1);
      expect(result.coverImageId).toBe(result.images![0].id);
      expect(result.chapters[0].markdown).toContain(`/api/assets/${result.coverImageId}`);
    });
  }
  test('reads EPUB 2 meta covers', () => {
    const result = parseEpub(richEpub('utf8', true).toBuffer());
    expect(result.coverImageId).toBe(result.images![0].id);
  });
  test('never guesses an ambiguous case-insensitive ZIP path', () => {
    const zip = richEpub();
    zip.addFile('OPS/My Book/images/图 & art.PNG', Buffer.from('other'));
    expect(() => parseEpub(zip.toBuffer())).toThrow(/ambiguous/i);
  });
});

describe('EPUB URI and namespace boundaries', () => {
  test('does not mistake a foreign-namespace item for the OPF manifest', () => {
    const zip = richEpub();
    const opf = zip
      .getEntry('OPS/My Book/book.opf')!
      .getData()
      .toString()
      .replace(
        '<o:manifest>',
        "<o:manifest><evil:item xmlns:evil='https://example.org/foreign' id='chapter' href='missing.xhtml'/>",
      );
    zip.updateFile('OPS/My Book/book.opf', Buffer.from(opf));
    expect(parseEpub(zip.toBuffer()).chapters).toHaveLength(1);
  });
  test('decodes percent-encoded paths exactly once', () => {
    const zip = richEpub();
    const chapter = zip
      .getEntry('OPS/My Book/text/ch 1.xhtml')!
      .getData()
      .toString()
      .replace('../images/%E5%9B%BE%20%26%20art.png#view', '../images/100%2520.png');
    zip.updateFile('OPS/My Book/text/ch 1.xhtml', Buffer.from(chapter));
    zip.addFile(
      'OPS/My Book/images/100%20.png',
      zip.getEntry('OPS/My Book/IMAGES/图 & art.PNG')!.getData(),
    );
    const result = parseEpub(zip.toBuffer());
    expect(result.images).toHaveLength(2);
    expect(result.chapters[0].markdown).toContain(`/api/assets/${result.images![1].id}`);
  });
});

test('preserves XHTML named character entities in chapters', () => {
  const zip = richEpub();
  zip.updateFile(
    'OPS/My Book/text/ch 1.xhtml',
    Buffer.from(
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>First&nbsp;chapter &eacute; with enough text.</p></body></html>',
    ),
  );
  expect(parseEpub(zip.toBuffer()).chapters[0].markdown).toBe('First chapter é with enough text.');
});

test('uses manifest MIME types for images without a conventional extension', () => {
  const zip = richEpub();
  const png = zip.getEntry('OPS/My Book/IMAGES/图 & art.PNG')!.getData();
  zip.addFile('OPS/My Book/images/art.bin', png);
  for (const name of ['OPS/My Book/book.opf', 'OPS/My Book/text/ch 1.xhtml']) {
    zip.updateFile(
      name,
      Buffer.from(
        zip
          .getEntry(name)!
          .getData()
          .toString()
          .replace(
            /(?:\.\.\/)?images\/%E5%9B%BE%20%26%20art\.png/g,
            name.endsWith('.opf') ? 'images/art.bin' : '../images/art.bin',
          ),
      ),
    );
  }
  const result = parseEpub(zip.toBuffer());
  expect(result.chapters).toHaveLength(1);
  expect(result.chapters[0].markdown).toContain(`/api/assets/${result.coverImageId}`);
});
