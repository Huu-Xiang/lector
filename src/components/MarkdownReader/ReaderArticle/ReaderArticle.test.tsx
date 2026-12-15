import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

import { LANGUAGES } from '@/lib/languages';
import type { ReaderAnnotation } from '@/lib/annotations';
import { DEFAULT_PROSE_STYLE } from '@/lib/prose-style';
import ReaderArticle, {
  READER_MARKDOWN_COMPONENTS,
  readerBlockPropsEqual,
  type ReaderBlockProps,
} from './index';

const fr = LANGUAGES.fr;

function makeBlockProps(overrides: Partial<ReaderBlockProps> = {}): ReaderBlockProps {
  return {
    as: 'p',
    className: 'my-5',
    children: 'Bonjour le monde.',
    blockId: 0,
    contentVersion: 'Bonjour le monde.\n\nMerci beaucoup.',
    pack: fr,
    segmentation: null,
    knownWordsMap: new Map(),
    readings: null,
    annotationMode: 'off',
    highlightedPhrase: [],
    activeWord: null,
    onWordClick: vi.fn(),
    onActivateWord: vi.fn(),
    onClearPhrase: vi.fn(),
    ...overrides,
  };
}

describe('ReaderArticle', () => {
  it('renders paragraphs and words via stable module-level markdown components', () => {
    const firstP = READER_MARKDOWN_COMPONENTS.p;
    const html = renderToStaticMarkup(
      <ReaderArticle
        content={'# Titre\n\nBonjour le monde.\n\nMerci beaucoup.'}
        pack={fr}
        prose={{
          ...DEFAULT_PROSE_STYLE,
          fontFamily: 'garamond',
          pageWidth: 'wide',
          paragraphSpacing: 1.8,
          textAlign: 'justify',
          paperTheme: 'sepia',
        }}
        segmentation={null}
        knownWordsMap={new Map([['bonjour', 'known']])}
        readings={null}
        annotationMode="off"
        highlightedPhrase={[]}
        activeWord={{ blockId: 9, wordIndex: 0 }}
        onWordClick={vi.fn()}
        onActivateWord={vi.fn()}
        onClearPhrase={vi.fn()}
      />,
    );

    expect(READER_MARKDOWN_COMPONENTS.p).toBe(firstP);
    expect(html).toContain('<h1');
    expect(html).toContain('Bonjour');
    expect(html).toContain('Merci');
    expect(html).toContain('font-family:var(--reader-font-family)');
    expect(html).toContain('--reader-font-family:var(--font-eb-garamond)');
    expect(html).toContain('max-width:var(--reader-max-width)');
    expect(html).toContain('--reader-max-width:58rem');
    expect(html).toContain('--reader-paragraph-spacing:1.8em');
    expect(html).toContain('--reader-text-align:justify');
    expect(html).toContain('data-paper-theme="sepia"');
  });

  it('skips re-rendering unaffected blocks when activeWord changes on another block', () => {
    const onWordClick = vi.fn();
    const onActivateWord = vi.fn();
    const onClearPhrase = vi.fn();
    const base = makeBlockProps({
      blockId: 20,
      children: 'Merci beaucoup.',
      activeWord: null,
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });
    const next = makeBlockProps({
      blockId: 20,
      children: 'Merci beaucoup.',
      activeWord: { blockId: 0, wordIndex: 1 },
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });

    expect(readerBlockPropsEqual(base, next)).toBe(true);
  });

  it('skips re-rendering unaffected blocks when knownWordsMap updates only another block', () => {
    const onWordClick = vi.fn();
    const onActivateWord = vi.fn();
    const onClearPhrase = vi.fn();
    const base = makeBlockProps({
      blockId: 20,
      children: 'Merci beaucoup.',
      knownWordsMap: new Map(),
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });
    const next = makeBlockProps({
      blockId: 20,
      children: 'Merci beaucoup.',
      knownWordsMap: new Map([['bonjour', 'known']]),
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });

    expect(readerBlockPropsEqual(base, next)).toBe(true);

    const affected = makeBlockProps({
      blockId: 20,
      children: 'Merci beaucoup.',
      knownWordsMap: new Map([['merci', 'known']]),
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });

    expect(readerBlockPropsEqual(base, affected)).toBe(false);
  });

  it('renders data-block-id on blocks and re-renders only the block whose highlightedBlockId changed', () => {
    const html = renderToStaticMarkup(
      <ReaderArticle
        content={'# Titre\n\nBonjour le monde.\n\nMerci beaucoup.'}
        pack={fr}
        prose={DEFAULT_PROSE_STYLE}
        segmentation={null}
        knownWordsMap={new Map()}
        readings={null}
        annotationMode="off"
        highlightedPhrase={[]}
        highlightedBlockId={9}
        activeWord={null}
        onWordClick={vi.fn()}
        onActivateWord={vi.fn()}
        onClearPhrase={vi.fn()}
      />,
    );

    expect(html).toContain('data-block-id="0"');
    expect(html).toContain('data-block-index="0"');
    expect(html).toContain('data-block-id="9"');
    expect(html).toContain('data-block-index="9"');
    expect(html).toContain('data-concordance-highlighted="true"');

    const onWordClick = vi.fn();
    const onActivateWord = vi.fn();
    const onClearPhrase = vi.fn();
    const base = makeBlockProps({
      blockId: 20,
      highlightedBlockId: null,
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });
    const otherBlockHighlighted = makeBlockProps({
      blockId: 20,
      highlightedBlockId: 9,
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });
    const thisBlockHighlighted = makeBlockProps({
      blockId: 20,
      highlightedBlockId: 20,
      onWordClick,
      onActivateWord,
      onClearPhrase,
    });

    expect(readerBlockPropsEqual(base, otherBlockHighlighted)).toBe(true);
    expect(readerBlockPropsEqual(base, thisBlockHighlighted)).toBe(false);
  });
});

describe('imported tables and images', () => {
  function render(content: string) {
    return renderToStaticMarkup(
      <ReaderArticle
        content={content}
        pack={fr}
        prose={DEFAULT_PROSE_STYLE}
        segmentation={null}
        knownWordsMap={new Map()}
        readings={null}
        annotationMode="off"
        highlightedPhrase={[]}
        activeWord={null}
        onWordClick={vi.fn()}
        onActivateWord={vi.fn()}
        onClearPhrase={vi.fn()}
      />,
    );
  }
  it('renders GFM tables in a horizontal scroll container with cell line breaks', () => {
    const html = render('| Name | Note |\n| --- | --- |\n| Bonjour | one<br>two |');
    expect(html).toContain('<table');
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('<th');
    expect(html).toMatch(/<td[^>]*>[\s\S]*?cursor-pointer/);
    expect(html).toContain('<br');
    expect(html).not.toContain('&lt;br&gt;');
  });
  it('resolves authenticated images to the API origin and rejects unsafe schemes', () => {
    const html = render('![photo](/api/assets/test-image)\n\n![bad](javascript:alert)');
    expect(html).toContain('src="http://localhost:3457/api/assets/test-image"');
    expect(html).toContain('max-w-full');
    expect(html).not.toContain('javascript:');
  });
});

describe('ReaderArticle highlights and community pills', () => {
  it('renders personal highlight colors on matching word ranges and community pills only for non-empty blocks', () => {
    const personalAnnotationsByBlock = new Map<number, ReaderAnnotation[]>([
      [
        0,
        [
          {
            id: 'ann-1',
            userId: 'u1',
            collectionId: 'c1',
            lessonId: 'l1',
            publicBookKey: null,
            blockIndex: 0,
            startWord: 1,
            endWord: 2,
            quoteText: 'le monde',
            note: '',
            color: 'sage',
            isPublic: 0,
            hidden: 0,
            createdAt: '2026-12-09T00:00:00Z',
            updatedAt: '2026-12-09T00:00:00Z',
          },
        ],
      ],
    ]);
    const publicNoteCounts = new Map<number, number>([[19, 3]]);
    const html = renderToStaticMarkup(
      <ReaderArticle
        content={'Bonjour le monde.\n\nMerci beaucoup.'}
        pack={fr}
        prose={DEFAULT_PROSE_STYLE}
        segmentation={null}
        knownWordsMap={new Map()}
        readings={null}
        annotationMode="off"
        highlightedPhrase={[]}
        activeWord={null}
        onWordClick={vi.fn()}
        onActivateWord={vi.fn()}
        onClearPhrase={vi.fn()}
        personalAnnotationsByBlock={personalAnnotationsByBlock}
        publicNoteCounts={publicNoteCounts}
        onOpenBlockCommunity={vi.fn()}
      />,
    );

    expect(html).toContain('bg-emerald-200/40 dark:bg-emerald-400/20');
    expect(html).toContain('data-testid="community-note-pill-19"');
    expect(html).not.toContain('data-testid="community-note-pill-0"');
    expect(html).toContain('>3</span>');
  });
});
