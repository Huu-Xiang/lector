import importlib.util
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('curate', Path(__file__).with_name('curate-short-readers.py'))
curate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(curate)


def article(**changes):
    return dict(language='en', interest='science', source='simple-wikipedia', title='The river',
                url='https://simple.wikipedia.org/wiki/River', license='CC BY-SA 4.0',
                licenseUrl='https://creativecommons.org/licenses/by-sa/4.0/', author=None,
                text='The river flows down the hill. The water moves across the plain. ' * 30,
                level='B1', **changes)


class CurationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.addCleanup(self.temp.cleanup)

    def select(self, rows, **kwargs):
        options = dict(lang='en', interests=['travel', 'science'], levels=['B1', 'B2'],
                       min_words=200, max_words=1500, library=self.root)
        options.update(kwargs)
        return curate.select_articles(rows, **options)

    def test_json_and_readonly_sqlite_inputs_are_equivalent(self):
        row = article()
        exported = self.root / 'feed.json'
        exported.write_text(json.dumps({'articles': [row]}))
        database = self.root / 'feed.db'
        with sqlite3.connect(database) as connection:
            connection.execute('CREATE TABLE reading_feed (' + ','.join(f'"{key}" TEXT' for key in row) + ')')
            connection.execute('INSERT INTO reading_feed VALUES (' + ','.join('?' for _ in row) + ')', list(row.values()))
        self.assertEqual(curate.read_articles(exported), curate.read_articles(db_path=database))
        self.assertEqual(self.select(curate.read_articles(db_path=database))[0]['title'], 'The river')

    def test_filters_language_topic_level_license_and_word_bounds(self):
        valid = article()
        invalid = [dict(valid, **change) for change in [
            {'language': 'fr'}, {'interest': 'news'}, {'level': 'C1'}, {'license': 'Copyright'},
            {'text': 'Too short.'}, {'text': valid['text'] * 20}, {'url': 'file:///tmp/book'},
        ]]
        self.assertEqual(len(self.select(invalid + [valid])), 1)

    def test_rejects_lists_stubs_and_broken_markup(self):
        for text in ['- list item without prose\n' * 120, 'This is a stub. ' * 100,
                     '{{broken}} ' + article()['text'], article()['text'] + '\ufffd']:
            self.assertEqual(self.select([dict(article(), text=text)]), [])

    def test_cleaning_removes_images_empty_headings_and_reference_tail(self):
        text = '![](https://images.example/a.jpg)\n\n== Empty ==\n\n== River ==\nThe [river](https://example.com) flows.\n== References ==\nA citation.'
        self.assertEqual(curate.clean_text(text), '## River\nThe river flows.')
        self.assertEqual(curate.clean_text('A river flows.\n== Example ==\nMissing link caption'), 'A river flows.')

    def test_deduplicates_existing_urls_and_lesson_titles(self):
        pack = self.root / 'existing'
        pack.mkdir()
        (pack / '01.md').write_text('URL: https://simple.wikipedia.org/wiki/River?oldid=123\n')
        (pack / 'manifest.json').write_text(json.dumps({
            'title': 'Existing book', 'source': {'url': 'https://example.com/book'},
            'lessons': [{'file': '01.md', 'title': '1. Another river'}],
        }))
        self.assertEqual(self.select([article(), dict(article(), title='Another river', url='https://example.com/other')]), [])

    def test_deduplicates_within_input_and_ranks_level_then_sentence_length(self):
        b2 = dict(article(), level='B2', title='Harder', url='https://example.com/harder')
        long = dict(article(), title='Longer', url='https://example.com/longer',
                    text=('The river flows slowly across the large plain and carries water down into the valley. ' * 30))
        result = self.select([b2, long, article(), article()])
        self.assertEqual([a['title'] for a in result], ['The river', 'Longer', 'Harder'])

    def test_editorial_review_is_explicit_and_preserves_original_level(self):
        row = dict(article(), level='C1')
        self.assertEqual(self.select([row]), [])
        selected = self.select([row], reviews=[{'url': row['url'], 'level': 'B2', 'reason': 'Concrete explanatory prose.'}])
        self.assertEqual((selected[0]['level'], selected[0]['feedLevel']), ('B2', 'C1'))
        with self.assertRaisesRegex(ValueError, 'needs a reason'):
            self.select([row], reviews=[{'url': row['url'], 'level': 'B2', 'reason': ''}])

    def test_pack_schema_counts_attribution_and_overwrite_protection(self):
        rows = self.select([article()])
        manifest = curate.emit_pack(rows, self.root, 'rivers-1', 'Rivers')
        self.assertEqual(manifest['category'], 'reader')
        self.assertEqual(manifest['wordCount'], len(curate.words(rows[0]['text'])))
        lesson = (self.root / 'rivers-1/01.md').read_text()
        self.assertIn('Author: Simple English Wikipedia contributors', lesson)
        self.assertIn('License: CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)', lesson)
        self.assertIn('URL: ' + rows[0]['url'], lesson)
        self.assertEqual(json.loads((self.root / 'rivers-1/curation.json').read_text())[0]['feedLevel'], 'B1')
        with self.assertRaisesRegex(ValueError, 'Refusing to overwrite'):
            curate.emit_pack(rows, self.root, 'rivers-1', 'Rivers')
        with self.assertRaisesRegex(ValueError, 'Invalid library slug'):
            curate.emit_pack(rows, self.root, '../escape', 'Rivers')

    def test_insufficient_articles_does_not_write_partial_pack(self):
        exported = self.root / 'feed.json'
        exported.write_text(json.dumps([article()]))
        result = subprocess.run([sys.executable, str(Path(__file__).with_name('curate-short-readers.py')),
                                 '--input-json', str(exported), '--lang', 'en', '--out', str(self.root),
                                 '--count', '2', '--slug', 'incomplete', '--title', 'Incomplete'], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Only 1 eligible articles', result.stderr)
        self.assertFalse((self.root / 'incomplete').exists())

    def test_shipped_volumes_have_review_records_and_accurate_body_word_counts(self):
        root = Path(__file__).resolve().parents[1]
        for lang, slug, count in [('en', 'short-reads-science-and-travel-1', 18), ('fr', 'lectures-courtes-sciences-et-voyages-1', 16)]:
            pack = root / 'languages' / lang / 'content/library' / slug
            manifest = json.loads((pack / 'manifest.json').read_text())
            audit = json.loads((pack / 'curation.json').read_text())
            self.assertEqual(len(audit), count)
            self.assertEqual(len(manifest['lessons']), count)
            total = 0
            for lesson, record in zip(manifest['lessons'], audit):
                markdown = (pack / lesson['file']).read_text()
                body = markdown.split('\n\n', 1)[1].split('\n\n---\n', 1)[0]
                self.assertIsNone(curate.quality_reason(body))
                self.assertGreaterEqual(len(curate.words(body)), 200)
                self.assertLessEqual(len(curate.words(body)), 1500)
                self.assertEqual(record['wordCount'], len(curate.words(body)))
                total += record['wordCount']
            self.assertEqual(total, manifest['wordCount'])


if __name__ == '__main__':
    unittest.main()
