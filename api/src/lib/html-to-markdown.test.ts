import { describe, test, expect } from 'bun:test';
import { htmlToMarkdown } from './html-to-markdown';

describe('htmlToMarkdown on crafted input', () => {
  test('unclosed tags stay fast', () => {
    const started = performance.now();
    htmlToMarkdown('<a href="'.repeat(20_000));
    htmlToMarkdown('<p>'.repeat(100_000));
    htmlToMarkdown('<p><strong>x'.repeat(20_000) + '</p>');
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('closed tags still convert', () => {
    expect(htmlToMarkdown('<h1>T</h1><p>a <strong>b</strong> <a href="u">l</a></p>')).toBe(
      '# T\n\na **b** [l](u)',
    );
  });
});

describe('rich import content', () => {
  test('retains a GFM table, escaping pipes and cell line breaks', () => {
    expect(
      htmlToMarkdown(
        '<table><thead><tr><th>Name</th><th>Note</th></tr></thead><tbody><tr><td>A | B</td><td>one<br>two</td></tr></tbody></table>',
      ),
    ).toBe('| Name | Note |\n| --- | --- |\n| A \\| B | one<br>two |');
    expect(
      htmlToMarkdown(
        '<table><tr><td>one</td><td>two</td></tr><tr><td>three</td><td>four</td></tr></table>',
      ),
    ).toBe('|  |  |\n| --- | --- |\n| one | two |\n| three | four |');
  });

  test('reads single-quoted, lazy, picture and SVG image sources safely', () => {
    expect(
      htmlToMarkdown(
        "<figure><picture><source srcset='first.webp 1x, second.webp 2x'><img data-src='book (1).png' alt='a]b'></picture><figcaption>Caption</figcaption></figure>",
      ),
    ).toBe('![a\\]b](<book (1).png>)\n\n*Caption*');
    expect(
      htmlToMarkdown("<picture><source srcset='first.webp 1x, second.webp 2x'></picture>"),
    ).toBe('![](first.webp)');
    expect(htmlToMarkdown("<svg><image xlink:href='../art/图.svg'/></svg>")).toBe(
      '![](../art/图.svg)',
    );
  });

  test('keeps nested lists, ordered content and definition lists', () => {
    expect(
      htmlToMarkdown('<ol start="3"><li>First<ul><li>Nested</li></ul></li><li>Second</li></ol>'),
    ).toBe('3. First\n   - Nested\n4. Second');
    expect(htmlToMarkdown('<dl><dt>Term</dt><dd>Meaning</dd></dl>')).toBe('**Term**\n\nMeaning');
  });

  test('preserves code spacing and fences and quotes block contents', () => {
    expect(
      htmlToMarkdown('<pre><code class="language-js">  const x = `a`;\n    run();</code></pre>'),
    ).toBe('```js\n  const x = `a`;\n    run();\n```');
    expect(htmlToMarkdown('<blockquote><p>First</p><p>Second</p></blockquote><hr>')).toBe(
      '> First\n>\n> Second\n\n---',
    );
  });

  test('decodes astral entities and preserves URL bytes through prose normalization', () => {
    expect(htmlToMarkdown('<p>&#x1F98A; &#129418; &amp; &eacute;</p>')).toBe('🦊 🦊 & é');
    expect(
      htmlToMarkdown("<p>é <img src='https://example.org/é.png?q=a&amp;b=c' alt='photo'></p>"),
    ).toBe('é ![photo](https://example.org/é.png?q=a&b=c)');
  });
});

test('prefers the real lazy-loaded image over a placeholder src', () => {
  expect(htmlToMarkdown("<img src='placeholder.gif' data-src='chapter.png'>")).toBe(
    '![](chapter.png)',
  );
});

test('escapes pipes inside table code and preserves literal private-use text', () => {
  expect(
    htmlToMarkdown('<table><tr><th>Code</th></tr><tr><td><code>a|b</code></td></tr></table>'),
  ).toBe('| Code |\n| --- |\n| ` a\\|b ` |');
  expect(htmlToMarkdown('<p>\uE0000\uE001</p>')).toBe('\uE0000\uE001');
});

test('retains fenced code inside block quotes', () => {
  expect(htmlToMarkdown('<blockquote><pre>one\n  two</pre></blockquote>')).toBe(
    '> ```\n> one\n>   two\n> ```',
  );
});
