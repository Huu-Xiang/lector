#!/usr/bin/env python3
"""Build reviewed Gutenberg selections without replacing existing library packs.

python3 scripts/expand-gutenberg-library.py --selection scripts/library-expansion-en.json \
  --raw /path/to/gutenberg_raw/en --out languages/en/content/library
"""

import argparse
import importlib.util
import json
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('library_builder', Path(__file__).with_name('build-library-books.py'))
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)
CATEGORIES = {'novel', 'adventure', 'children', 'stories', 'poetry', 'philosophy', 'nonfiction', 'reader'}
LEVELS = {'A1', 'A2', 'B1', 'B2', 'C1', 'C2'}


def title_key(title):
    normalized = unicodedata.normalize('NFKD', title.casefold())
    return ''.join(c for c in normalized if c.isalnum() and not unicodedata.combining(c))


def validate_selection(books, raw, out):
    if not isinstance(books, list) or not books:
        raise ValueError('Selection must be a nonempty list')
    titles, ids, slugs = set(), set(), set()
    for manifest in out.glob('*/manifest.json'):
        data = json.loads(manifest.read_text(encoding='utf8'))
        titles.add(title_key(data['title']))
        slugs.add(manifest.parent.name)
        match = re.search(r'gutenberg.org/ebooks/(\d+)', data['source']['url'])
        if match:
            ids.add(int(match[1]))
    for book in builder.BOOKS:
        if (out / book['slug'] / 'manifest.json').exists():
            ids.update(part['id'] for part in book.get('parts', []))
    language = books[0].get('lang')
    if language not in {'en', 'fr', 'es'}:
        raise ValueError('Unsupported selection language')
    for book in books:
        for key in ['slug', 'title', 'author', 'start', 'short', 'reason']:
            if key not in book or not isinstance(book[key], str) or (key != 'start' and not book[key].strip()):
                raise ValueError(f'Missing selection field: {key}')
        if book.get('lang') != language or book.get('level') not in LEVELS or book.get('category') not in CATEGORIES:
            raise ValueError(f'Invalid language, level or category: {book["slug"]}')
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', book['slug']):
            raise ValueError('Invalid slug')
        if not isinstance(book.get('id'), int) or book['id'] < 1:
            raise ValueError('Invalid Gutenberg id')
        source_ids = {book['id'], *(part['id'] for part in book.get('parts', []))}
        if source_ids & ids or title_key(book['title']) in titles or book['slug'] in slugs:
            raise ValueError(f'Duplicate book: {book["slug"]}')
        if (out / book['slug']).exists():
            raise ValueError(f'Refusing to overwrite {book["slug"]}')
        for source_id in source_ids:
            (raw / f'pg{source_id}.txt').read_text(encoding='utf8', errors='strict')
        ids.update(source_ids)
        titles.add(title_key(book['title']))
        slugs.add(book['slug'])


def validate_pack(folder, book):
    file = folder / 'manifest.json'
    manifest = json.loads(file.read_text(encoding='utf8'))
    total = 0
    if not manifest['lessons']:
        raise ValueError(f'Empty book: {book["slug"]}')
    for lesson in manifest['lessons']:
        markdown = (folder / lesson['file']).read_text(encoding='utf8')
        if len(markdown) <= 200 or len(markdown.encode()) >= 1024 * 1024:
            raise ValueError(f'Invalid lesson size: {book["slug"]}/{lesson["file"]}')
        if re.search(r'Project Gutenberg|\*\*\* (START|END) OF|\ufffd', markdown, re.I):
            raise ValueError(f'Unclean lesson: {book["slug"]}/{lesson["file"]}')
        total += builder.words(markdown.split('\n\n', 1)[1])
    if total < 500:
        raise ValueError(f'Too little book text: {book["slug"]}')
    manifest['wordCount'] = total
    manifest['category'] = book['category']
    file.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    return manifest


def expand(books, raw, out):
    validate_selection(books, raw, out)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.gutenberg-build-', dir=out) as staging:
        staging = Path(staging).resolve()
        for book in books:
            builder.build(book, raw, staging)
        paths = [str(path) for path in staging.glob('*/*') if path.suffix in {'.md', '.json'}]
        for offset in range(0, len(paths), 200):
            subprocess.run(['npx', '--no-install', 'prettier', '--write', *paths[offset:offset + 200]],
                           cwd=Path(__file__).resolve().parents[1], check=True, capture_output=True, text=True)
        manifests = [validate_pack(staging / book['slug'], book) for book in books]
        for book in books:
            (staging / book['slug']).rename(out / book['slug'])
    return manifests


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--selection', type=Path, required=True)
    parser.add_argument('--raw', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    try:
        books = json.loads(args.selection.read_text(encoding='utf8'))
        manifests = expand(books, args.raw, args.out)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'{error}\n')
    print(f'Added {len(manifests)} books, {sum(m["wordCount"] for m in manifests)} words')


if __name__ == '__main__':
    main()
