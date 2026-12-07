#!/usr/bin/env python3
"""Build attributed short readers from a feed export or a read-only SQLite snapshot.

Example: python3 scripts/curate-short-readers.py --input-json feed.json --lang en
  --out languages/en/content/library --slug short-reads-1 --title 'Short Reads'
  --count 18 --levels B1,B2

Optional --review-json is a list of {url, level, reason} editorial decisions.
It limits selection to reviewed articles and records original feed levels in the pack.
Levels are reading guidance, not validated CEFR assessments. No text is rewritten.
"""

import argparse
import json
import re
import sqlite3
from pathlib import Path
from urllib.parse import unquote, urlsplit, urlunsplit

LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']
SOURCES = {
    'simple-wikipedia': 'Simple English Wikipedia',
    'vikidia': 'Vikidia',
    'wikivoyage': 'Wikivoyage',
}
END_SECTIONS = re.compile(
    r'^(references|other websites|external links|related pages|see also|notes|'
    r'source|sources|références|notes et références|voir aussi|liens externes|'
    r'vikiliens.*|vikilien|bibliographie)$', re.I,
)


def words(text):
    return re.findall(r"[^\W\d_]+(?:[’'-][^\W\d_]+)*", text, re.UNICODE)


def normalize_title(title):
    return ' '.join(title.casefold().split())


def normalize_url(url):
    p = urlsplit(url)
    return unquote(urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path.rstrip('/'), '', '')))


def clean_text(text):
    text = re.sub(r'!\[[^\]]*\]\([^\n]*\)', '', text)
    text = re.sub(r'\[([^\]]+)\]\(https?://[^)]+\)', r'\1', text)
    lines = []
    for line in text.splitlines():
        heading = re.fullmatch(r'\s*(={2,6})\s*(.*?)\s*\1\s*', line)
        if heading:
            if END_SECTIONS.fullmatch(heading[2]):
                break
            line = f"{'#' * min(len(heading[1]), 6)} {heading[2]}"
        lines.append(line.rstrip())
    # MediaWiki extracts can retain section labels with only missing-link captions.
    i = 0
    while i < len(lines):
        if lines[i].startswith('#'):
            end = next((j for j in range(i + 1, len(lines)) if lines[j].startswith('#')), len(lines))
            body = '\n'.join(lines[i + 1:end])
            if body.strip() and not re.search(r'[.!?…](?:\s|$)', body):
                del lines[i:end]
                continue
        i += 1
    for i in range(len(lines) - 1, -1, -1):
        if lines[i].startswith('#'):
            after = next((s for s in lines[i + 1:] if s.strip()), '')
            if not after or after.startswith('#'):
                lines.pop(i)
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(lines)).strip()


def quality_reason(text):
    if re.search(r'\{\{|\}\}|<[^>]+>|\ufffd', text):
        return 'broken markup'
    if re.search(r'\b(?:stub|citation needed)\b|ébauche', text, re.I):
        return 'stub or unresolved citation'
    lines = [line.strip() for line in text.splitlines() if line.strip() and not line.startswith('#')]
    list_words = sum(len(words(line)) for line in lines if re.match(r'^(?:[-*•]|\d+[.)]?\s)', line) or not re.search(r'[.!?…](?:\s|$)', line))
    if list_words > len(words(text)) * .4:
        return 'list-heavy'
    if len(re.findall(r'[.!?](?:\s|$)', text)) < 5:
        return 'too little continuous prose'
    return None


def sentence_length(text):
    prose = re.sub(r'^#+.*$', '', text, flags=re.M)
    sentences = [s for s in re.split(r'[.!?]+(?:\s|$)', prose) if len(words(s)) >= 3]
    return sum(len(words(s)) for s in sentences) / max(1, len(sentences))


def read_articles(json_path=None, db_path=None):
    if json_path:
        value = json.loads(Path(json_path).read_text())
        rows = value if isinstance(value, list) else value['articles']
    else:
        connection = sqlite3.connect(Path(db_path).resolve().as_uri() + '?mode=ro', uri=True)
        connection.row_factory = sqlite3.Row
        try:
            rows = [dict(row) for row in connection.execute('SELECT * FROM reading_feed')]
        finally:
            connection.close()
    if not isinstance(rows, list):
        raise ValueError('Feed export must contain an article list')
    return rows


def existing_keys(library):
    titles, urls = set(), set()
    for manifest in Path(library).glob('*/manifest.json'):
        data = json.loads(manifest.read_text())
        titles.add(normalize_title(data['title']))
        urls.add(normalize_url(data['source']['url']))
        for lesson in data['lessons']:
            titles.add(normalize_title(re.sub(r'^\d+\.\s*', '', lesson['title'])))
            text = (manifest.parent / lesson['file']).read_text()
            urls.update(normalize_url(url) for url in re.findall(r'^URL: (https?://\S+)', text, re.M))
    return titles, urls


def select_articles(rows, *, lang, interests, levels, min_words, max_words, library, reviews=None):
    titles, urls = existing_keys(library)
    reviewed = {normalize_url(r['url']): r for r in reviews} if reviews is not None else None
    candidates = []
    for row in rows:
        if row.get('language') != lang or row.get('interest') not in interests:
            continue
        url = normalize_url(row.get('url', ''))
        review = reviewed.get(url) if reviewed is not None else None
        if reviewed is not None and review is None:
            continue
        level = review['level'] if review else row.get('level')
        if level not in levels or row.get('source') not in SOURCES:
            continue
        if not row.get('license', '').startswith('CC BY-SA ') or not row.get('licenseUrl', '').startswith('https://creativecommons.org/licenses/by-sa/'):
            continue
        if not url.startswith('https://') or not row.get('title'):
            continue
        if review and not review.get('reason', '').strip():
            raise ValueError('Every editorial level decision needs a reason')
        text = clean_text(row.get('text', ''))
        count = len(words(text))
        if not min_words <= count <= max_words or quality_reason(text):
            continue
        title = normalize_title(row['title'])
        if title in titles or url in urls:
            continue
        candidates.append({**row, 'text': text, 'wordCount': count, 'level': level,
                           'feedLevel': row['level'], 'reviewReason': review['reason'] if review else None})
    candidates.sort(key=lambda a: (LEVELS.index(a['level']), sentence_length(a['text']), a['title']))
    selected = []
    for article in candidates:
        title, url = normalize_title(article['title']), normalize_url(article['url'])
        if title in titles or url in urls:
            continue
        titles.add(title)
        urls.add(url)
        selected.append(article)
    return selected


def attribution(article):
    author = article.get('author') or f"{SOURCES[article['source']]} contributors"
    return '\n'.join(['---', f"Title: {article['title']}", f"Source: {SOURCES[article['source']]}",
                      f'Author: {author}', f"URL: {article['url']}",
                      f"License: {article['license']} ({article['licenseUrl']})",
                      'Changes: text extracted; images, reference sections and list-only section tails removed; headings formatted'])


def emit_pack(articles, out, slug, title):
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', slug):
        raise ValueError('Invalid library slug')
    target = Path(out) / slug
    if target.exists():
        raise ValueError(f'Refusing to overwrite {target}')
    manifest = {'title': title, 'author': ', '.join(sorted({a.get('author') or SOURCES[a['source']] + ' contributors' for a in articles})),
                'level': max((a['level'] for a in articles), key=LEVELS.index),
                'category': 'reader', 'wordCount': sum(a['wordCount'] for a in articles),
                'source': {'name': ', '.join(sorted({SOURCES[a['source']] for a in articles})),
                           'url': articles[0]['url'],
                           'license': '; '.join(sorted({a['license'] for a in articles}))},
                'lessons': [{'file': f'{i:02d}.md', 'title': a['title']} for i, a in enumerate(articles, 1)]}
    target.mkdir(parents=True)
    for lesson, article in zip(manifest['lessons'], articles):
        (target / lesson['file']).write_text(f"# {article['title']}\n\n{article['text']}\n\n{attribution(article)}\n")
    (target / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    audit = [{'url': a['url'], 'title': a['title'], 'feedLevel': a['feedLevel'],
              'level': a['level'], 'wordCount': a['wordCount'], 'reason': a['reviewReason'] or 'Original feed level retained'} for a in articles]
    (target / 'curation.json').write_text(json.dumps(audit, ensure_ascii=False, indent=2) + '\n')
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--input-json', type=Path)
    source.add_argument('--input-db', type=Path)
    parser.add_argument('--lang', required=True, choices=['en', 'fr'])
    parser.add_argument('--interests', default='travel,science')
    parser.add_argument('--levels', default='A2,B1,B2')
    parser.add_argument('--min-words', type=int, default=200)
    parser.add_argument('--max-words', type=int, default=1500)
    parser.add_argument('--count', type=int, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--library-root', type=Path, default=Path(__file__).resolve().parents[1] / 'languages')
    parser.add_argument('--slug', required=True)
    parser.add_argument('--title', required=True)
    parser.add_argument('--review-json', type=Path)
    args = parser.parse_args()
    interests, levels = args.interests.split(','), args.levels.split(',')
    if not set(interests) <= {'travel', 'science'} or not set(levels) <= set(LEVELS):
        parser.error('Unknown evergreen interest or CEFR level')
    if args.count < 1 or args.min_words < 1 or args.max_words < args.min_words:
        parser.error('Count and word bounds must be positive and ordered')
    reviews = json.loads(args.review_json.read_text()) if args.review_json else None
    articles = select_articles(read_articles(args.input_json, args.input_db), lang=args.lang,
                               interests=interests, levels=levels, min_words=args.min_words,
                               max_words=args.max_words,
                               library=args.library_root / args.lang / 'content/library', reviews=reviews)
    if len(articles) < args.count:
        parser.error(f'Only {len(articles)} eligible articles; need {args.count}. No pack written.')
    manifest = emit_pack(articles[:args.count], args.out, args.slug, args.title)
    print(f"{args.slug}: {args.count} articles, {manifest['wordCount']} words, {manifest['level']}")


if __name__ == '__main__':
    main()
