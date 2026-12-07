import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('expand', Path(__file__).with_name('expand-gutenberg-library.py'))
expand = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(expand)


def book(**changes):
    return dict({'lang': 'en', 'slug': 'river-story', 'id': 999999, 'title': 'A River Story',
                 'author': 'A Writer', 'level': 'B1', 'category': 'stories', 'start': r'^The river',
                 'short': 'River', 'reason': 'Concrete narrative and short sentences.'}, **changes)


class ExpansionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.raw = self.root / 'raw'
        self.raw.mkdir()
        self.out = self.root / 'library'
        self.write_raw(999999)

    def write_raw(self, id, body=None):
        body = body or ('The river flows through the town and the children play near its banks.\n\n' * 60)
        (self.raw / f'pg{id}.txt').write_text('Title page\n*** START OF THE PROJECT GUTENBERG EBOOK ***\n' + body + '\n*** END OF THE PROJECT GUTENBERG EBOOK ***\nLegal footer')

    def run_expand(self, books):
        with contextlib.redirect_stdout(io.StringIO()):
            return expand.expand(books, self.raw, self.out)

    def test_builds_attributed_pack_with_category_and_actual_body_count(self):
        self.write_raw(999999, 'The river flows through the town.\n\n' * 100 + '\n\nCHAPTER II\n')
        manifest = self.run_expand([book()])[0]
        self.assertEqual(manifest['category'], 'stories')
        self.assertEqual(manifest['source']['url'], 'https://www.gutenberg.org/ebooks/999999')
        total = sum(expand.builder.words((self.out / 'river-story' / row['file']).read_text().split('\n\n', 1)[1]) for row in manifest['lessons'])
        self.assertEqual(total, manifest['wordCount'])
        self.assertNotIn('Project Gutenberg', (self.out / 'river-story/01.md').read_text())
        self.assertNotIn('CHAPTER II', (self.out / 'river-story/01.md').read_text())

    def test_refuses_overwrite_and_preserves_existing_pack(self):
        self.run_expand([book()])
        original = (self.out / 'river-story/01.md').read_text()
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.run_expand([book()])
        self.assertEqual((self.out / 'river-story/01.md').read_text(), original)

    def test_deduplicates_ids_and_normalized_titles_in_selection(self):
        self.write_raw(999998)
        for second in [book(slug='other'), book(id=999998, slug='other', title='A Ríver Story!')]:
            with self.assertRaisesRegex(ValueError, 'Duplicate'):
                self.run_expand([book(), second])
        self.assertFalse(self.out.exists())

    def test_deduplicates_component_sources_against_other_selected_books(self):
        self.write_raw(999998)
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.run_expand([book(parts=[{'id': 999998, 'start': '^The river'}]),
                             book(id=999998, slug='same-component', title='Same component')])
        self.assertFalse(self.out.exists())

    def test_rejects_missing_review_invalid_metadata_and_path_traversal(self):
        for change in [{'reason': ''}, {'slug': '../escape'}, {'level': 'A0'}, {'category': 'index'}, {'lang': 'xx'}]:
            with self.assertRaises(ValueError):
                self.run_expand([book(**change)])
        self.assertFalse(self.out.exists())

    def test_failed_later_book_publishes_no_partial_batch(self):
        self.write_raw(999998, 'The river contains Project Gutenberg boilerplate.\n\n' * 100)
        with self.assertRaisesRegex(ValueError, 'Unclean lesson'):
            self.run_expand([book(), book(id=999998, slug='bad-book', title='Bad Book')])
        self.assertEqual(list(self.out.iterdir()), [])

    def test_rejects_stubs_and_missing_start_marker(self):
        self.write_raw(999999, 'The river flows.\n')
        with self.assertRaisesRegex(ValueError, 'lesson size'):
            self.run_expand([book()])
        self.write_raw(999999)
        with self.assertRaises(SystemExit):
            self.run_expand([book(start='missing-marker')])
        self.assertEqual(list(self.out.iterdir()), [])

    def test_existing_manifest_blocks_another_edition_with_same_gutenberg_id(self):
        path = self.out / 'other-edition'
        path.mkdir(parents=True)
        (path / 'manifest.json').write_text(json.dumps({'title': 'Other edition', 'source': {'url': 'https://www.gutenberg.org/ebooks/999999'}}))
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            self.run_expand([book()])
        self.assertFalse((self.out / 'river-story').exists())


class ShippedSelectionTests(unittest.TestCase):
    def test_reviewed_expansion_has_distinct_sources_and_complete_catalog_entries(self):
        root = Path(__file__).resolve().parents[1]
        for lang, expected in [('en', 74), ('fr', 60), ('es', 36)]:
            selected = json.loads((root / 'scripts' / f'library-expansion-{lang}.json').read_text())
            self.assertEqual(len(selected), expected)
            library = root / 'languages' / lang / 'content/library'
            translations = json.loads((library / 'translations.json').read_text())
            covers = json.loads((library / 'covers.json').read_text())
            new_slugs = {book['slug'] for book in selected}
            old_ids = set()
            old_titles = set()
            for path in library.glob('*/manifest.json'):
                if path.parent.name in new_slugs:
                    continue
                manifest = json.loads(path.read_text())
                old_titles.add(expand.title_key(manifest['title']))
                match = expand.re.search(r'gutenberg.org/ebooks/(\d+)', manifest['source']['url'])
                if match:
                    old_ids.add(int(match[1]))
            for book in selected:
                self.assertNotIn(book['id'], old_ids, book['slug'])
                self.assertNotIn(expand.title_key(book['title']), old_titles, book['slug'])
                old_ids.add(book['id'])
                old_titles.add(expand.title_key(book['title']))
                manifest = json.loads((library / book['slug'] / 'manifest.json').read_text())
                self.assertEqual(manifest['level'], book['level'])
                self.assertEqual(manifest['category'], book['category'])
                self.assertEqual(manifest['source']['url'], f'https://www.gutenberg.org/ebooks/{book["id"]}')
                total = 0
                for lesson in manifest['lessons']:
                    text = (library / book['slug'] / lesson['file']).read_text()
                    self.assertNotRegex(text, r'(?i)Project Gutenberg|\ufffd')
                    total += expand.builder.words(text.split('\n\n', 1)[1])
                self.assertEqual(manifest['wordCount'], total, book['slug'])
                self.assertEqual(len(translations[book['slug']]['title']), 16)
                self.assertEqual(len(translations[book['slug']]['blurb']), 16)
                self.assertTrue(covers[book['slug']]['credit'])
                self.assertTrue((root / 'public/library-covers' / lang / covers[book['slug']]['file']).is_file())


if __name__ == '__main__':
    unittest.main()
