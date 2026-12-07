"""Build gateway-compatible public-library and Discover delta manifests.

Usage: python3 scripts/tts/manifest_builder.py --out-dir /tmp/tts-delta
Feed JSON is an array of reading_feed rows (language and text required).
Existing paths are relative to /srv/tts-cache, one .mp3 path per line.
"""

import argparse
from contextlib import ExitStack, closing
import gzip
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import unicodedata

LANGUAGES = ('en', 'fr', 'es', 'zh')
KOKORO_VOICES = {
    'en:female': ('af_heart', 'en-us'), 'en:male': ('am_michael', 'en-us'),
    'fr:female': ('ff_siwis', 'fr-fr'), 'fr:male': ('ff_siwis', 'fr-fr'),
    'es:female': ('ef_dora', 'es'), 'es:male': ('em_alex', 'es'),
}
EDGE_VOICES = {
    'zh:female': 'zh-CN-XiaoxiaoNeural', 'zh:male': 'zh-CN-YunxiNeural',
    'ko:female': 'ko-KR-SunHiNeural', 'ko:male': 'ko-KR-InJoonNeural',
}
HEADING = re.compile(r'^\s{0,3}#{1,6}\s+')


def cache_entry(voice, lang, text):
    key = hashlib.sha256(f'{voice}|1.00|{text}'.encode('utf-8')).hexdigest()
    safe = ''.join(c if c.isalnum() or c in '-_' else '_' for c in voice)
    return dict(voice=voice, lang=lang, key=key,
                rel_path=f'{safe}/{key[:2]}/{key}.mp3', text=text)


def validate_entry(entry):
    if entry['voice'] not in KOKORO_VOICES | EDGE_VOICES:
        raise ValueError('Unsupported voice')
    if entry['lang'] != entry['voice'].split(':')[0]:
        raise ValueError('Voice/language mismatch')
    if not isinstance(entry['text'], str) or not entry['text'].strip() or len(entry['text']) > 1000:
        raise ValueError('Text must have 1 to 1000 characters')
    expected = cache_entry(entry['voice'], entry['lang'], entry['text'])
    if any(entry[k] != expected[k] for k in expected):
        raise ValueError('Manifest hash/path mismatch')
    return entry


def has_words(text):
    return any(unicodedata.category(c).startswith(('L', 'M')) or c in '0123456789_' for c in text)


def strip_links(text, images=False):
    out, i = [], 0
    marker = '![' if images else '['
    while i < len(text):
        if text.startswith(marker, i):
            start = i + len(marker)
            close = text.find(']', start)
            if close >= 0 and text[close:close + 2] == '](':
                end = text.find(')', close + 2)
                if end >= 0:
                    if not images:
                        out.append(text[start:close])
                    i = end + 1
                    continue
        out.append(text[i])
        i += 1
    return ''.join(out)


def strip_inline(text):
    text = re.sub(r'[`*]+', '', strip_links(strip_links(text, images=True)))
    drops, opened = set(), None
    for match in re.finditer(r'_+', text):
        start, end = match.span()
        prev_word = start > 0 and text[start - 1].isalnum()
        next_word = end < len(text) and text[end].isalnum()
        if opened is not None and not next_word and start > opened[1]:
            drops.update(range(*opened))
            drops.update(range(start, end))
            opened = None
        elif not prev_word and end < len(text) and text[end] != '\n':
            if opened is None or next_word:
                opened = (start, end)
    return ' '.join(''.join(c for i, c in enumerate(text) if i not in drops).split())


def strip_markdown(markdown, keep_headings=False):
    paragraphs = []
    for block in re.split(r'\n\s*\n', markdown):
        buffered = []

        def flush():
            text = strip_inline(' '.join(buffered))
            if text:
                paragraphs.append(text)
            buffered.clear()

        for line in block.split('\n'):
            if re.match(r'^\s*(-{3,}|\*{3,}|_{3,})\s*$', line):
                continue
            if re.match(r'^\s*#', line):
                if keep_headings:
                    flush()
                    line = re.sub(r'^\s*#{1,6}(?:\s+|$)', '', line)
                    line = re.sub(r'\s+#+\s*$', '', line)
                    heading = strip_inline(line)
                    if heading:
                        paragraphs.append(heading)
                continue
            buffered.append(re.sub(r'^\s*[-+]\s+', '', re.sub(r'^\s*(>\s?)+', '', line)))
        flush()
    return '\n\n'.join(paragraphs)


def split_sentences(text, lang):
    if lang != 'zh':
        return re.split(r'(?<=[.!?])\s+', text)
    return re.findall(r'.*?[。．！？!?]+[」』”’〞》〉】］）"\')\]]*|.+$', text)


def extract_sentences(markdown, lang, stats=None):
    # Mirrors browser-tts-player.ts and languages/text.ts; gateway text is limited to 1000 characters.
    sentences, prose = [], []
    previous_heading = None

    def flush():
        nonlocal previous_heading
        stripped = strip_markdown('\n'.join(prose))
        prose.clear()
        if not stripped:
            return
        previous_heading = None
        for paragraph in stripped.split('\n\n'):
            for raw in split_sentences(paragraph, lang):
                sentence = ' '.join(raw.split())
                if sentence and has_words(sentence):
                    sentences.append(sentence)

    for line in markdown.replace('\r\n', '\n').replace('\r', '\n').split('\n'):
        if not HEADING.match(line):
            prose.append(line)
            continue
        flush()
        heading = strip_markdown(line, keep_headings=True)
        if not heading or not has_words(heading):
            continue
        key = re.sub(r'^\d+[.)]\s*', '', heading.lower())
        if previous_heading and (previous_heading == key or previous_heading.endswith(' ' + key)):
            continue
        if previous_heading and key.endswith(' ' + previous_heading):
            sentences.pop()
        sentences.append(heading)
        previous_heading = key
    flush()
    if stats is not None:
        stats['oversized'] += sum(len(sentence) > 1000 for sentence in sentences)
    return [sentence for sentence in sentences if len(sentence) <= 1000]


def iter_sources(root, feed_db=None, feed_json=None):
    for lang in LANGUAGES:
        for path in sorted((Path(root) / 'languages' / lang / 'content/library').glob('*/*.md')):
            yield lang, path.read_text(encoding='utf-8')
    if feed_db:
        uri = Path(feed_db).resolve().as_uri() + '?mode=ro'
        with closing(sqlite3.connect(uri, uri=True)) as db:
            for lang, text in db.execute('SELECT language, text FROM reading_feed ORDER BY id'):
                if lang in LANGUAGES:
                    yield lang, text
    if feed_json:
        rows = json.loads(Path(feed_json).read_text(encoding='utf-8'))
        if not isinstance(rows, list):
            raise ValueError('Feed JSON must be an array of reading_feed rows')
        for row in rows:
            lang = row['language']
            if lang in LANGUAGES:
                yield lang, row['text']


def build_manifests(root, out_dir, existing_paths=None, feed_db=None, feed_json=None):
    existing = set()
    if existing_paths:
        existing = {line.strip().removeprefix('./') for line in Path(existing_paths).read_text().splitlines() if line.strip()}
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stats = {lang: dict(sources=0, sentences=0, unique=0, existing=0, missing=0, oversized=0) for lang in LANGUAGES}
    # Disk-backed global dedup avoids a multi-million-key Python set on small VPSs.
    with ExitStack() as stack:
        import tempfile
        temp = stack.enter_context(tempfile.TemporaryDirectory())
        seen = stack.enter_context(closing(sqlite3.connect(str(Path(temp) / 'seen.db'))))
        seen.execute('CREATE TABLE seen (voice TEXT, key TEXT, PRIMARY KEY(voice, key)) WITHOUT ROWID')
        outputs = {lang: stack.enter_context(gzip.open(out / f'delta-{lang}.jsonl.gz.tmp', 'wt', encoding='utf-8')) for lang in LANGUAGES}
        for lang, text in iter_sources(root, feed_db, feed_json):
            stats[lang]['sources'] += 1
            for sentence in extract_sentences(text, lang, stats[lang]):
                stats[lang]['sentences'] += 1
                for gender in ('female', 'male'):
                    entry = cache_entry(f'{lang}:{gender}', lang, sentence)
                    if not seen.execute('INSERT OR IGNORE INTO seen VALUES (?, ?)', (entry['voice'], entry['key'])).rowcount:
                        continue
                    stats[lang]['unique'] += 1
                    if entry['rel_path'] in existing:
                        stats[lang]['existing'] += 1
                    else:
                        stats[lang]['missing'] += 1
                        outputs[lang].write(json.dumps(entry, ensure_ascii=False) + '\n')
    for lang in LANGUAGES:
        (out / f'delta-{lang}.jsonl.gz.tmp').replace(out / f'delta-{lang}.jsonl.gz')
    summary = out / 'summary.json'
    summary.with_suffix('.json.tmp').write_text(json.dumps(stats, indent=2) + '\n')
    summary.with_suffix('.json.tmp').replace(summary)
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument('--out-dir', type=Path, required=True)
    parser.add_argument('--existing-paths', type=Path)
    feed = parser.add_mutually_exclusive_group()
    feed.add_argument('--feed-db', type=Path)
    feed.add_argument('--feed-json', type=Path)
    args = parser.parse_args()
    print(json.dumps(build_manifests(args.root, args.out_dir, args.existing_paths, args.feed_db, args.feed_json), indent=2))


if __name__ == '__main__':
    main()
