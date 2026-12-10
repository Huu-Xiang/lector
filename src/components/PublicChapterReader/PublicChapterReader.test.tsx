import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';

vi.mock('next-intl', () => ({
  useLocale: () => 'zh-CN',
  useTranslations: () => (key: string) => key,
}));
vi.mock('@/lib/api-base', () => ({
  apiUrl: (path: string) => `https://api.example.test${path}`,
}));

import PublicChapterReader, {
  extractSelectedPhrase,
  extractSentenceAroundOffset,
  extractWordAtOffset,
  isPhraseCandidate,
} from './index';

describe('PublicChapterReader', () => {
  it('renders clean SSR paragraphs without per-word button DOM bloat', () => {
    const html = renderToStaticMarkup(
      <PublicChapterReader
        language="fr"
        slug="le-petit-prince"
        paragraphs={['Bonjour le monde.', "C'est un beau jour."]}
        hardWords={['monde']}
        registerHref="/register?next=%2Fclaim-book%3Fbook%3Dtest%26lang%3Dfr"
      />,
    );

    expect(html).toContain('data-testid="book-chapter"');
    expect(html).toContain('<p tabindex="0">Bonjour le monde.</p>');
    expect(html).toContain('<p tabindex="0">C&#x27;est un beau jour.</p>');
    expect(html).not.toContain('<button');
  });

  it('expands only the keyboard-focused paragraph into native word buttons', () => {
    const html = renderToStaticMarkup(
      <PublicChapterReader
        language="fr"
        slug="le-petit-prince"
        paragraphs={['Bonjour le monde.', "C'est un beau jour."]}
        hardWords={['monde']}
        registerHref="/register?next=%2Fclaim-book%3Fbook%3Dtest%26lang%3Dfr"
        initialActiveParagraph={0}
      />,
    );

    expect(html).toContain('<button type="button"');
    expect(html).toContain('decoration-dotted');
    expect(html).toContain('>Bonjour</button>');
    expect(html).toContain('>monde</button>');
    expect(html).toContain('<p tabindex="0">C&#x27;est un beau jour.</p>');
  });

  it('extracts word, sentence, and phrase candidates accurately', () => {
    expect(extractWordAtOffset('Bonjour le monde.', 0)).toBe('Bonjour');
    expect(extractWordAtOffset('Bonjour le monde.', 12)).toBe('monde');
    expect(extractWordAtOffset("C'est bien-être!", 2)).toBe("C'est");
    expect(extractWordAtOffset("C'est bien-être!", 11)).toBe('bien-être');
    expect(extractWordAtOffset('Bonjour   monde.', 8)).toBeNull();
    expect(extractWordAtOffset('Bonjour!', 8)).toBeNull();

    expect(extractSentenceAroundOffset('First sentence. Second sentence here! Third.', 20)).toBe(
      'Second sentence here!',
    );

    expect(isPhraseCandidate('le monde')).toBe(true);
    expect(isPhraseCandidate('Bonjour')).toBe(false);
    expect(isPhraseCandidate('日本語')).toBe(true);
    expect(isPhraseCandidate('a'.repeat(161))).toBe(false);
  });

  it('extracts phrase and sentence context from a non-collapsed selection inside the chapter', () => {
    const paragraphNode = { textContent: 'Bonjour le monde. Au revoir.' };
    const textNode = {
      nodeType: 3,
      parentElement: { closest: () => paragraphNode },
    };
    const container = { contains: (node: unknown) => node === textNode } as unknown as HTMLElement;

    const selection = {
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: () => ({ commonAncestorContainer: textNode, startContainer: textNode }),
      toString: () => '  le   monde ',
    } as unknown as Selection;

    expect(extractSelectedPhrase(selection, container)).toEqual({
      text: 'le monde',
      sentence: 'Bonjour le monde.',
    });

    const outsideSelection = {
      isCollapsed: false,
      rangeCount: 1,
      getRangeAt: () => ({ commonAncestorContainer: {}, startContainer: {} }),
      toString: () => 'le monde',
    } as unknown as Selection;
    expect(extractSelectedPhrase(outsideSelection, container)).toBeNull();
  });
});
