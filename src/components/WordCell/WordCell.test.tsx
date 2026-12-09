import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values?.text ? `${key}:${String(values.text)}` : key,
}));

import WordCell from './index';

describe('WordCell', () => {
  it('renders gapped underline class and inner ink wrapper for saved level1-level3 words', () => {
    for (const [index, state] of (['level1', 'level2', 'level3'] as const).entries()) {
      const html = renderToStaticMarkup(<WordCell text="lingering" state={state} />);
      expect(html).toContain(`data-word-state="${state}"`);
      expect(html).toContain(`reader-saved-l${index + 1}`);
      expect(html).toContain('class="reader-word-ink"');
      expect(html).not.toContain('reader-word-selected');
      expect(html).not.toContain('data-smart-hint');
    }
  });

  it('overrides saved and smart-hint classes with reader-word-selected when active or phrase-highlighted', () => {
    const activeHtml = renderToStaticMarkup(<WordCell text="lingering" state="level1" isActive />);
    expect(activeHtml).toContain('reader-word-selected');
    expect(activeHtml).toContain('data-active-word="true"');
    expect(activeHtml).not.toContain('reader-saved-l1');
    expect(activeHtml).not.toContain('reader-smart-hint');

    const phraseHtml = renderToStaticMarkup(
      <WordCell
        text="ephemeral"
        state="new"
        highlightMode="smart"
        isSmartHint
        isPhraseHighlighted
      />,
    );
    expect(phraseHtml).toContain('reader-word-selected');
    expect(phraseHtml).toContain('data-phrase-highlighted="true"');
    expect(phraseHtml).not.toContain('reader-smart-hint');
  });

  it('applies reader-smart-hint only to unseen words in smart mode', () => {
    const smartNew = renderToStaticMarkup(
      <WordCell text="ephemeral" state="new" highlightMode="smart" isSmartHint />,
    );
    expect(smartNew).toContain('reader-smart-hint');
    expect(smartNew).toContain('data-smart-hint="true"');

    const smartSaved = renderToStaticMarkup(
      <WordCell text="earth" state="level2" highlightMode="smart" isSmartHint />,
    );
    expect(smartSaved).toContain('reader-saved-l2');
    expect(smartSaved).not.toContain('reader-smart-hint');
    expect(smartSaved).not.toContain('data-smart-hint');
  });

  it('wraps ruby annotations inside .reader-word-ink and sets overhang class when readingOverhangs is true', () => {
    const jaHtml = renderToStaticMarkup(
      <WordCell text="匂い" state="level1" reading="におい" readingOverhangs />,
    );
    expect(jaHtml).toContain(
      '<span class="reader-word-ink"><ruby class="reader-word-ruby-overhang">',
    );
    expect(jaHtml).toContain('<rt');
    expect(jaHtml).toContain('におい</rt>');

    const zhHtml = renderToStaticMarkup(
      <WordCell text="停留" state="level2" reading="tíng liú" readingOverhangs={false} />,
    );
    expect(zhHtml).toContain('<span class="reader-word-ink"><ruby>');
    expect(zhHtml).not.toContain('reader-word-ruby-overhang');
  });

  it('renders soft personal highlight washes alongside Scheme B underlines', () => {
    const amber = renderToStaticMarkup(
      <WordCell text="hello" state="level1" annotationColor="amber" />,
    );
    expect(amber).toContain('bg-amber-200/45 dark:bg-amber-400/20');
    expect(amber).toContain('reader-saved-l1');
    expect(amber).toContain('data-annotation-color="amber"');

    const sage = renderToStaticMarkup(<WordCell text="hello" state="new" annotationColor="sage" />);
    expect(sage).toContain('bg-emerald-200/40 dark:bg-emerald-400/20');

    const sky = renderToStaticMarkup(<WordCell text="hello" state="new" annotationColor="sky" />);
    expect(sky).toContain('bg-sky-200/40 dark:bg-sky-400/20');
  });
});
