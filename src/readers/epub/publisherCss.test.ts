import { describe, expect, it } from 'vitest';

import {
  PUBLISHER_CLASS_PREFIX,
  compileStylesheet,
  publisherClassList,
  publisherFamilyName,
  rewriteFontFamily,
  rewriteFontSrc,
  sanitizeDeclaration,
  sanitizeDeclarations,
  sanitizeInlineStyle,
  scopeSelectorFor,
  scopeSelectorList,
  type CompileContext,
} from './publisherCss';

const SCOPE = scopeSelectorFor('k1');
const FONTS = new Map([
  ['OEBPS/fonts/Kitap.woff2', 'm5'],
  ['OEBPS/fonts/Kitap-Italic.otf', 'm6'],
]);

function context(overrides: Partial<CompileContext> = {}): CompileContext {
  return {
    bookId: 'book-1',
    baseHref: 'OEBPS/css/style.css',
    fontByHref: FONTS,
    familyPrefix: 'bsb1-',
    scope: SCOPE,
    fonts: true,
    ...overrides,
  };
}

const compile = (css: string, overrides: Partial<CompileContext> = {}): string =>
  compileStylesheet(css, context(overrides));

describe('publisherCss: allowlisted declarations', () => {
  const options = { fonts: true, familyPrefix: 'bsb1-' };

  it('keeps the safe typographic subset', () => {
    const kept = sanitizeDeclarations(
      `font-style: italic; font-weight: 700; text-align: justify; text-indent: 1.5em;
       letter-spacing: 0.05em; word-spacing: 0.1em; text-transform: uppercase;
       font-variant: small-caps; font-variant-caps: all-small-caps; font-size: 120%;
       font-feature-settings: "smcp" 1, "onum"; font-kerning: none; vertical-align: super`,
      options,
    );
    expect(Object.fromEntries(kept)).toEqual({
      'font-style': 'italic',
      'font-weight': '700',
      'text-align': 'justify',
      'text-indent': '1.5em',
      'letter-spacing': '0.05em',
      'word-spacing': '0.1em',
      'text-transform': 'uppercase',
      'font-variant': 'small-caps',
      'font-variant-caps': 'all-small-caps',
      'font-size': '120%',
      'font-feature-settings': '"smcp" 1, "onum"',
      'font-kerning': 'none',
      'vertical-align': 'super',
    });
  });

  it('drops positioning, layout, colour, animation and script-capable properties', () => {
    const kept = sanitizeDeclarations(
      `position: fixed; top: 0; left: 0; z-index: 9999; display: none; float: left;
       width: 100vw; height: 100vh; margin: 0; padding: 0; line-height: 3; color: red;
       background: url(https://evil.example/x.png); background-image: url(x.png);
       animation: spin 1s infinite; transition: all 1s; transform: scale(9);
       behavior: url(x.htc); -moz-binding: url(x.xml#a); content: "x"; cursor: url(x.cur), auto;
       opacity: 0; visibility: hidden; overflow: hidden; --x: 1; filter: blur(9px)`,
      options,
    );
    expect(kept).toEqual([]);
  });

  it('turns absolute font sizes into nothing and keeps relative ones (rem becomes em)', () => {
    expect(sanitizeDeclaration('font-size', '12px', options)).toBeNull();
    expect(sanitizeDeclaration('font-size', '12pt', options)).toBeNull();
    expect(sanitizeDeclaration('font-size', '2vw', options)).toBeNull();
    expect(sanitizeDeclaration('font-size', '1.2rem', options)).toBe('1.2em');
    expect(sanitizeDeclaration('font-size', '0.9em', options)).toBe('0.9em');
    expect(sanitizeDeclaration('font-size', '85%', options)).toBe('85%');
    expect(sanitizeDeclaration('font-size', 'small', options)).toBe('0.89em');
    expect(sanitizeDeclaration('font-size', 'larger', options)).toBe('1.2em');
    // Out of range: sizes that would break the page.
    expect(sanitizeDeclaration('font-size', '40em', options)).toBeNull();
    expect(sanitizeDeclaration('font-size', '1%', options)).toBeNull();
    expect(sanitizeDeclaration('font-size', '0em', options)).toBeNull();
  });

  it('bounds text-indent, letter-spacing and word-spacing; px is dropped', () => {
    expect(sanitizeDeclaration('text-indent', '1em', options)).toBe('1em');
    expect(sanitizeDeclaration('text-indent', '0', options)).toBe('0');
    expect(sanitizeDeclaration('text-indent', '-1.5em', options)).toBe('-1.5em');
    expect(sanitizeDeclaration('text-indent', '24px', options)).toBeNull();
    expect(sanitizeDeclaration('text-indent', '99em', options)).toBeNull();
    expect(sanitizeDeclaration('letter-spacing', '2em', options)).toBeNull();
    expect(sanitizeDeclaration('letter-spacing', 'normal', options)).toBe('normal');
    expect(sanitizeDeclaration('word-spacing', '5em', options)).toBeNull();
  });

  it('rejects calc/var/url/expression/attr, escapes, schemes and !important is stripped', () => {
    for (const value of [
      'calc(1em + 2px)',
      'var(--x)',
      'url(x)',
      'expression(alert(1))',
      'attr(data-x)',
      'env(safe-area-inset-top)',
      'javascript:alert(1)',
      'italic\\9',
      'bold; } body { display: none',
    ]) {
      expect(sanitizeDeclaration('font-weight', value, options), value).toBeNull();
      expect(sanitizeDeclaration('font-style', value, options), value).toBeNull();
    }
    expect(sanitizeDeclarations('text-align: center !important', options)).toEqual([
      ['text-align', 'center'],
    ]);
    // An unknown keyword is rejected.
    expect(sanitizeDeclaration('text-align', 'match-parent', options)).toBeNull();
    expect(sanitizeDeclaration('text-transform', 'full-width', options)).toBeNull();
    expect(sanitizeDeclaration('vertical-align', '99px', options)).toBeNull();
  });

  it('inline style: bounded length and the same allowlist', () => {
    expect(
      sanitizeInlineStyle('text-align: right; color: red; position: absolute', options),
    ).toEqual([['text-align', 'right']]);
    expect(sanitizeInlineStyle(`text-align: right; ${'x'.repeat(5000)}`, options)).toEqual([]);
  });
});

describe('publisherCss: font-family', () => {
  const options = { familyPrefix: 'bsb1-' };

  it('renames each family to a book-private name and keeps the original as the system fallback', () => {
    const value = rewriteFontFamily('"Kitap Serif", Georgia, serif', options);
    const kitap = publisherFamilyName('bsb1-', 'Kitap Serif');
    const georgia = publisherFamilyName('bsb1-', 'Georgia');
    expect(value).toBe(
      `"${kitap}", "Kitap Serif", "${georgia}", "Georgia", var(--bs-font-reading), serif`,
    );
    expect(kitap.startsWith('bsb1-')).toBe(true);
  });

  it('a publisher face called Inter or Source Serif 4 cannot replace the app fonts', () => {
    const inter = rewriteFontFamily('Inter', options) ?? '';
    expect(inter).toContain(`"${publisherFamilyName('bsb1-', 'Inter')}"`);
    expect(publisherFamilyName('bsb1-', 'Inter')).not.toBe('Inter');
    const css = compile(`@font-face { font-family: "Inter"; src: url(../fonts/Kitap.woff2) }`);
    expect(css).toContain(`font-family: "${publisherFamilyName('bsb1-', 'Inter')}"`);
    expect(css).not.toMatch(/font-family: "Inter"/);
  });

  it('keeps monospace/sans-serif generics without forcing the app serif ahead of them', () => {
    expect(rewriteFontFamily('Menlo, monospace', options)).toBe(
      `"${publisherFamilyName('bsb1-', 'Menlo')}", "Menlo", monospace`,
    );
    expect(rewriteFontFamily('sans-serif', options)).toBe('sans-serif');
    expect(rewriteFontFamily('serif', options)).toBe('var(--bs-font-reading), serif');
  });

  it('rejects unsafe family names and CSS-wide keywords', () => {
    for (const value of [
      'Evil"; } body { display:none',
      '"a\\"b"',
      'url(x)',
      'Georgia, url(x)',
      '"Ev<il"',
      'inherit',
      '',
    ]) {
      expect(rewriteFontFamily(value, options), value).toBeNull();
    }
  });

  it('in app-font mode the publisher family is dropped everywhere', () => {
    expect(
      sanitizeDeclaration('font-family', 'Georgia', { fonts: false, familyPrefix: 'x-' }),
    ).toBeNull();
    const css = compile(
      `@font-face { font-family: K; src: url(../fonts/Kitap.woff2) } p { font-family: K; text-align: center }`,
      { fonts: false },
    );
    expect(css).not.toContain('font-family');
    expect(css).not.toContain('@font-face');
    expect(css).toContain('text-align: center');
  });
});

describe('publisherCss: @font-face sources', () => {
  const ctx = {
    bookId: 'book-1',
    baseHref: 'OEBPS/css/style.css',
    fontByHref: FONTS,
    familyPrefix: 'bsb1-',
  };

  it('resolves only the book own font files and rewrites them to bsasset URLs', () => {
    expect(rewriteFontSrc('url(../fonts/Kitap.woff2) format("woff2")', ctx)).toBe(
      'url("http://bsasset.localhost/book/book-1/asset/m5") format("woff2")',
    );
    expect(rewriteFontSrc(`url('../fonts/Kitap-Italic.otf'), url(../fonts/Kitap.woff2)`, ctx)).toBe(
      'url("http://bsasset.localhost/book/book-1/asset/m6"), url("http://bsasset.localhost/book/book-1/asset/m5")',
    );
  });

  it('drops hostile or foreign sources', () => {
    for (const src of [
      'url(https://evil.example/f.woff2)',
      'url(http://localhost:1420/f.woff2)',
      'url(//evil.example/f.woff2)',
      'url(data:font/woff2;base64,d09GMgABAAAAAA==)',
      'url("javascript:alert(1)")',
      'url(../../../etc/passwd)',
      'url(../../outside.woff2)',
      'url(file:///C:/Windows/Fonts/arial.ttf)',
      'url(../fonts/Unknown.woff2)',
      'url(..\\fonts\\Kitap.woff2)',
      'local("Georgia")',
      'url(../fonts/Kitap.woff2) format("svg")',
      'url(../fonts/Kitap.woff2) format("embedded-opentype")',
      'url(../fonts/Kitap.woff2?#iefix)x',
      'url(../fonts/Kitap.woff2) , url(',
    ]) {
      const result = rewriteFontSrc(src, ctx);
      expect(result === null || /^url\("http:\/\/bsasset\.localhost\//.test(result), src).toBe(
        true,
      );
      // No external address or escape leaks in any case.
      expect(result ?? '').not.toMatch(/evil|javascript|data:|file:|localhost:1420|\.\.|passwd/);
    }
    expect(rewriteFontSrc('url(https://evil.example/f.woff2)', ctx)).toBeNull();
    expect(rewriteFontSrc('url(../../../etc/passwd)', ctx)).toBeNull();
    expect(rewriteFontSrc('url(data:font/woff2;base64,AAAA)', ctx)).toBeNull();
    expect(rewriteFontSrc('url("javascript:alert(1)")', ctx)).toBeNull();
    expect(rewriteFontSrc('local("Georgia")', ctx)).toBeNull();
    expect(rewriteFontSrc('url(../fonts/Kitap.woff2) format("svg")', ctx)).toBeNull();
  });

  it('a mixed list keeps only the valid entry; a rule with no valid source is removed entirely', () => {
    const css = compile(
      `@font-face { font-family: "Kitap"; font-weight: bold; font-style: italic;
         src: url(https://evil.example/x.woff2), url(../fonts/Kitap.woff2) format("woff2");
         unicode-range: U+0000-00FF, U+0131 }
       @font-face { font-family: "Kotu"; src: url(https://evil.example/x.woff2) }
       @font-face { src: url(../fonts/Kitap.woff2) }`,
    );
    expect(css.match(/@font-face/g)).toHaveLength(1);
    expect(css).toContain(
      'src: url("http://bsasset.localhost/book/book-1/asset/m5") format("woff2")',
    );
    expect(css).toContain('font-weight: bold');
    expect(css).toContain('font-style: italic');
    expect(css).toContain('unicode-range: U+0000-00FF, U+0131');
    expect(css).toContain('font-display: swap');
    expect(css).not.toMatch(/evil|Kotu/);
  });

  it('rejects a malformed unicode-range and weights outside the allowlist', () => {
    const css = compile(
      `@font-face { font-family: K; src: url(../fonts/Kitap.woff2); unicode-range: U+0000}body{x:y}; font-weight: 5000 }`,
    );
    expect(css).not.toContain('5000');
  });
});

describe('publisherCss: selectors are scoped and stripped to a safe grammar', () => {
  it('prefixes every selector with the chapter scope and maps html/body to the scope itself', () => {
    expect(scopeSelectorList('p', SCOPE)).toBe(`${SCOPE} p`);
    expect(scopeSelectorList('body', SCOPE)).toBe(SCOPE);
    expect(scopeSelectorList('html, body', SCOPE)).toBe(`${SCOPE}, ${SCOPE}`);
    expect(scopeSelectorList('html body p', SCOPE)).toBe(`${SCOPE} p`);
    expect(scopeSelectorList('body > p', SCOPE)).toBe(`${SCOPE} > p`);
    expect(scopeSelectorList('div.note > p + p', SCOPE)).toBe(
      `${SCOPE} div.${PUBLISHER_CLASS_PREFIX}note > p + p`,
    );
    expect(scopeSelectorList('h1,h2 , H3', SCOPE)).toBe(`${SCOPE} h1, ${SCOPE} h2, ${SCOPE} h3`);
    expect(scopeSelectorList('p:first-child', SCOPE)).toBe(`${SCOPE} p:first-child`);
    expect(scopeSelectorList('p::first-letter', SCOPE)).toBe(`${SCOPE} p::first-letter`);
    expect(scopeSelectorList('li:nth-child(2n+1)', SCOPE)).toBe(`${SCOPE} li:nth-child(2n+1)`);
    expect(scopeSelectorList('*', SCOPE)).toBe(`${SCOPE} *`);
  });

  it('drops selectors that could escape the scope or reach app/hostile targets', () => {
    for (const selector of [
      '#id',
      'p#id',
      '[onclick]',
      'a[href^="javascript:"]',
      'p::before',
      'p::after',
      'a:hover',
      'a:visited',
      ':root',
      ':is(p, div)',
      ':not(p)',
      ':has(img)',
      'body.cls',
      'div body',
      'body + div',
      'svg',
      'script',
      'iframe',
      'button',
      'input',
      '.bs-app-shell',
      'p\\:x',
      'p{',
      '@media',
      'html > :first-child + body',
      'p::first-letter span',
    ]) {
      const result = scopeSelectorList(selector, SCOPE);
      // It is either rejected or becomes a scoped selector with only the `bsx-` prefix (it cannot reach an app class).
      expect(result === null || result.startsWith(SCOPE), selector).toBe(true);
      expect((result ?? '').replaceAll(SCOPE, ''), selector).not.toMatch(/[#[{@\\]/);
    }
    expect(scopeSelectorList('#id', SCOPE)).toBeNull();
    expect(scopeSelectorList('p::before', SCOPE)).toBeNull();
    expect(scopeSelectorList('svg', SCOPE)).toBeNull();
    expect(scopeSelectorList('.bs-app-shell', SCOPE)).toBe(
      `${SCOPE} .${PUBLISHER_CLASS_PREFIX}bs-app-shell`,
    );
  });

  it('publisher classes never collide with app classes (bsx- prefix, safe tokens only)', () => {
    expect(publisherClassList('calibre1 note_a bs-text-article')).toBe(
      'bsx-calibre1 bsx-note_a bsx-bs-text-article',
    );
    expect(publisherClassList('ok "><img src=x onerror=1> 9bad')).toBe('bsx-ok');
    expect(publisherClassList('a b c d e f g h i j')).toBe(
      'bsx-a bsx-b bsx-c bsx-d bsx-e bsx-f bsx-g bsx-h',
    );
  });
});

describe('publisherCss: compileStylesheet', () => {
  it('compiles an ordinary publisher stylesheet to scoped, safe rules', () => {
    const css = compile(`
      /* yorum */
      body { font-family: "Kitap", serif; text-align: justify; margin: 0; color: #333 }
      h1.chapter { font-size: 2em; text-align: center; text-transform: uppercase; page-break-before: always }
      p.first::first-letter { font-size: 300%; font-weight: bold }
      p + p { text-indent: 1.2em }
      .small-caps { font-variant: small-caps; letter-spacing: 0.05em }
    `);
    const lines = css.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain(
      `${SCOPE} { font-family: "${publisherFamilyName('bsb1-', 'Kitap')}"`,
    );
    expect(lines[0]).toContain('text-align: justify');
    expect(lines[0]).not.toMatch(/margin|color/);
    // `body { font-family }` also reaches headings (the app's heading rule would break inheritance).
    expect(lines[1]?.startsWith(`${SCOPE} :is(h1, h2, h3, h4, h5, h6) { font-family: `)).toBe(true);
    expect(lines[2]).toContain(`${SCOPE} h1.${PUBLISHER_CLASS_PREFIX}chapter`);
    expect(lines[2]).toContain('text-transform: uppercase');
    expect(lines[2]).not.toContain('page-break');
    expect(lines[3]).toContain('::first-letter');
    expect(lines[4]).toContain(`${SCOPE} p + p { text-indent: 1.2em; }`);
    expect(lines[5]).toContain(`.${PUBLISHER_CLASS_PREFIX}small-caps`);
  });

  it('drops @import, @media, @page, @keyframes and every other at-rule, including nested blocks', () => {
    const css = compile(`
      @import url("https://evil.example/x.css");
      @import "other.css";
      @charset "utf-8";
      @namespace svg url(http://www.w3.org/2000/svg);
      @media (max-width: 600px) { p { text-align: center } }
      @page { margin: 0 }
      @keyframes spin { from { text-indent: 0 } to { text-indent: 9em } }
      @supports (display: grid) { p { text-align: right } }
      p { text-align: left }
    `);
    expect(css).toBe(`${SCOPE} p { text-align: left; }`);
  });

  it('survives malformed, unbalanced and adversarial CSS without leaking anything', () => {
    const hostile = [
      'p { text-align: center',
      '} } } p { text-align: center }',
      'p { text-align: center; } @media { p { x: y } ',
      'p { font-family: "unterminated; text-align: right }',
      'p { text-align: center } /* unterminated comment',
      'p { background: url(data:text/css,}p{display:none}) }',
      '@font-face { font-family: K; src: url(../fonts/Kitap.woff2',
      'p{text-align:center}'.repeat(10),
      '\u0000p { text-align: center }',
      'p { text-align: cen\\74 er }',
      'a { text-align: center; } </style><script>alert(1)</script>',
    ];
    for (const source of hostile) {
      const css = compile(source);
      expect(css, source).not.toMatch(/<|script|javascript|evil|expression|url\(|@import|data:/i);
      for (const line of css.split('\n').filter((item) => item !== '')) {
        expect(line.startsWith(SCOPE) || line.startsWith('@font-face'), line).toBe(true);
      }
    }
  });

  it('caps the input size and the rule count', () => {
    expect(compile(`p { text-align: center }${' '.repeat(1024 * 1024)}`)).toBe('');
    const many = 'p{text-align:center}'.repeat(6000);
    expect(compile(many).split('\n').length).toBeLessThanOrEqual(4000);
  });

  it('a pathological nesting depth stays linear (no ReDoS / stack growth)', () => {
    const start = performance.now();
    compile(`${'p'.repeat(50000)}{text-align:center}`);
    compile(`@media ${'{'.repeat(20000)}`);
    compile(`a${' '.repeat(20000)}b { text-align: center }`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
