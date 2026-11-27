// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { epubAnchorId, resolveContentHref } from './paths';
import { neutralizeRawMarkup, sanitizeXhtml } from './sanitize';

interface PwnWindow extends Window {
  __bsPwned?: number;
}

const IMAGES = [{ asset_id: 'm0', href: 'OEBPS/img/cover.png', media_type: 'image/png' }];

function sanitize(html: string) {
  return sanitizeXhtml(html, {
    bookId: 'book-1',
    spine: 1,
    href: 'OEBPS/ch1.xhtml',
    images: IMAGES,
    chapterSpines: new Map([
      ['OEBPS/ch1.xhtml', 1],
      ['OEBPS/ch2.xhtml', 2],
    ]),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('EPUB sanitizer', () => {
  it('keeps allowlisted structure and rewrites anchors/images safely', () => {
    const chapter = sanitize(
      `<html><body>
        <h1 id="bas">Başlık</h1>
        <p class="x" style="color:red" onclick="evil()">Metin <strong>kalın</strong></p>
        <img src="img/cover.png" alt="${'Kapak'}" onerror="evil()" width="999" />
        <a href="ch2.xhtml#hedef">İkinci</a>
        <a href="https://evil.example/x">Dış</a>
        <iframe src="https://evil.example/x"></iframe>
        <script>alert(1)</script>
        <svg><script>alert(2)</script><text>svg</text></svg>
      </body></html>`,
    );
    expect(chapter.root.querySelector('script')).toBeNull();
    expect(chapter.root.querySelector('iframe')).toBeNull();
    expect(chapter.root.querySelector('svg')).toBeNull();
    expect(chapter.root.querySelector('p')?.hasAttribute('style')).toBe(false);
    expect(chapter.root.querySelector('p')?.hasAttribute('class')).toBe(false);
    expect(chapter.root.querySelector('p')?.hasAttribute('onclick')).toBe(false);
    expect(chapter.root.querySelector('h1')?.id).toBe(epubAnchorId(1, 'bas'));
    const image = chapter.root.querySelector('img');
    expect(image?.getAttribute('src')).toBe('http://bsasset.localhost/book/book-1/asset/m0');
    expect(image?.getAttribute('alt')).toBe('Kapak');
    expect(image?.getAttribute('onerror')).toBeNull();
    expect(image?.getAttribute('width')).toBeNull();
    expect(chapter.text).toContain('Metin kalın');
    expect(chapter.text).toContain('svg');
    const anchors = Array.from(chapter.root.querySelectorAll('a'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.textContent).toBe('İkinci');
    expect(anchors[0]?.getAttribute('href')).toBe(`#${epubAnchorId(2, 'hedef')}`);
    const external = chapter.root.querySelector('.bs-epub-external-link');
    expect(external?.textContent).toContain('Dış');
    expect(external?.textContent).toContain('https://evil.example/x');
    expect(external?.querySelector('a')).toBeNull();
    expect(chapter.links).toHaveLength(1);
    expect(chapter.links[0]?.spine).toBe(2);
  });

  it('drops external images and archive escapes to visible alt text only', () => {
    const chapter = sanitize(
      `<p><img src="http://evil.example/x.png" alt="${'Dış görsel'}" /></p>
       <p><img src="../../x.png" alt="${'Kaçış'}" /></p>
       <p><img src="img/unknown.png" alt="${'Yok'}" /></p>
       <p><a href="javascript:alert(1)">tıkla</a></p>`,
    );
    expect(chapter.root.querySelector('img')).toBeNull();
    expect(chapter.root.querySelectorAll('a')).toHaveLength(0);
    expect(chapter.text).toContain('Dış görsel');
    expect(chapter.text).toContain('Kaçış');
    expect(chapter.text).toContain('Yok');
    expect(chapter.root.querySelectorAll('.bs-epub-image-missing')).toHaveLength(3);
  });

  it('never calls fetch or Image for external resources', () => {
    const fetchSpy = vi.fn(() => Promise.resolve({}));
    class ImageSpy {
      src = '';
    }
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('Image', ImageSpy);
    sanitize(
      `<img src="https://evil.example/a.png" alt="a"/>
       <img src="img/cover.png" alt="b"/>
       <a href="https://evil.example/">dış</a>
       <iframe src="https://evil.example/"></iframe>`,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('neutralizes dangerous attributes before the inert parse (quotes/space/case variants)', () => {
    const markup = neutralizeRawMarkup(
      `<p STYLE = "color:red" OnClick='x()' data-evil="1">a</p>
       <img SRC=https://evil.example/a.png srcset="a 1x" onerror = "y()" />
       <a HREF = 'javascript:alert(1)'>b</a>
       <object data="https://evil.example/o"></object>
       <div onmouseover=evil()>c</div>`,
    );
    expect(markup).not.toMatch(/\son[a-z]+\s*=/i);
    expect(markup).not.toMatch(/\sstyle\s*=/i);
    expect(markup).not.toMatch(/\s(src|href|srcset|poster|data)\s*=/i);
    expect(markup).toContain('data-bs-raw-onclick');
    expect(markup).toContain('data-bs-raw-style');
    expect(markup).toContain('data-bs-raw-src');
    expect(markup).toContain('data-bs-raw-href');
  });

  it('never loads resources, runs handlers or logs errors while sanitizing/drawing hostile HTML', () => {
    const fetchSpy = vi.fn(() => Promise.resolve({}));
    class ImageSpy {
      src = '';
    }
    const xhrOpen = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const xhrSend = vi.spyOn(XMLHttpRequest.prototype, 'send');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('Image', ImageSpy);
    (window as PwnWindow).__bsPwned = undefined;

    const hostile = `<html xmlns="http://www.w3.org/1999/xhtml"><body>
      <p style="display:none">gizli</p>
      <img src="https://evil.example/x.png" srcset="https://evil.example/x.png 1x"
           onerror="window.__bsPwned = 1" alt="dış" />
      <iframe src="https://evil.example/frame"></iframe>
      <a href="javascript:window.__bsPwned = 2">bağlantı</a>
      <object data="https://evil.example/object"></object>
      <div ONCLICK = "window.__bsPwned = 3" data-evil="1">tıkla</div>
      <script>window.__bsPwned = 4</script>
    </body></html>`;
    const chapter = sanitize(hostile);
    document.body.append(chapter.root);
    for (const element of [chapter.root, ...Array.from(chapter.root.querySelectorAll('*'))]) {
      element.dispatchEvent(new Event('load'));
      element.dispatchEvent(new Event('error'));
      element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }

    expect(parseSpy).toHaveBeenCalled();
    for (const call of parseSpy.mock.calls) {
      const markup = call[0];
      expect(markup).not.toMatch(/(^|\s)on[a-z]+\s*=/i);
      expect(markup).not.toMatch(/(^|\s)style\s*=/i);
      expect(markup).not.toMatch(/(^|\s)(src|href|srcset|poster|data)\s*=/i);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhrOpen).not.toHaveBeenCalled();
    expect(xhrSend).not.toHaveBeenCalled();
    expect((window as PwnWindow).__bsPwned).toBeUndefined();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('keeps text offsets aligned with spans for search and highlighting', () => {
    const chapter = sanitize('<p>Işık <em>ve</em> gölge.</p>');
    expect(chapter.text).toBe('Işık ve gölge.');
    expect(chapter.spans.length).toBeGreaterThan(1);
    const rebuilt = chapter.spans.map((span) => chapter.text.slice(span.start, span.end)).join('');
    expect(rebuilt).toBe(chapter.text);
    for (const span of chapter.spans) {
      expect(span.end - span.start).toBe(span.node.data.length);
    }
  });
});

describe('EPUB content path resolution', () => {
  it('resolves relative paths and fragments inside the archive', () => {
    expect(resolveContentHref('OEBPS/ch1.xhtml', 'img/a.png')).toEqual({
      path: 'OEBPS/img/a.png',
      fragment: null,
    });
    expect(resolveContentHref('OEBPS/ch1.xhtml', '../ch2.xhtml#x')).toEqual({
      path: 'ch2.xhtml',
      fragment: 'x',
    });
    expect(resolveContentHref('OEBPS/ch1.xhtml', '#x')).toEqual({
      path: 'OEBPS/ch1.xhtml',
      fragment: 'x',
    });
  });

  it('rejects external, absolute and escaping references', () => {
    for (const href of [
      'https://evil.example/x',
      'javascript:alert(1)',
      '%6a%61%76%61%73%63%72%69%70%74%3aalert(1)',
      '%2f%2fevil.example/x',
      '/abs/x',
      '../../x',
      '..\\x',
      'a\nb',
    ]) {
      expect(resolveContentHref('OEBPS/ch1.xhtml', href), href).toBeNull();
    }
  });

  it('rewrites ids into a safe, per-spine namespace', () => {
    expect(epubAnchorId(3, 'Bölüm 1!')).toBe('bs-epub-3-B-l-m-1');
    expect(epubAnchorId(3, '')).toBe('bs-epub-3-a');
  });
});

describe('EPUB sanitizer: publisher styles (ADR-054)', () => {
  const publisher = { fonts: true, familyPrefix: 'bsb1-' } as const;

  function withPublisher(
    html: string,
    options: typeof publisher | { fonts: boolean; familyPrefix: string } = publisher,
  ) {
    return sanitizeXhtml(html, {
      bookId: 'book-1',
      spine: 1,
      href: 'OEBPS/ch1.xhtml',
      images: IMAGES,
      chapterSpines: new Map([['OEBPS/ch1.xhtml', 1]]),
      publisher: options,
    });
  }

  it('without publisher options class, style and style sources stay stripped (text extraction path)', () => {
    const chapter = sanitize(
      '<html><head><link rel="stylesheet" href="css/a.css"/><style>p{x:y}</style></head><body><p class="a" style="text-align:center">x</p></body></html>',
    );
    expect(chapter.root.querySelector('p')?.hasAttribute('class')).toBe(false);
    expect(chapter.root.querySelector('p')?.hasAttribute('style')).toBe(false);
    expect(chapter.styleSources).toEqual([]);
  });

  it('carries prefixed classes and only allowlisted inline declarations (CSSOM, never raw)', () => {
    const chapter = withPublisher(
      `<html><body><p class="note calibre1 x&quot;&gt;" style="text-align: center; color: red; position: fixed; background: url(https://evil.example/x.png); font-family: Georgia" onclick="evil()">Metin</p></body></html>`,
    );
    const paragraph = chapter.root.querySelector('p') as HTMLElement;
    expect(paragraph.className).toBe('bsx-note bsx-calibre1');
    expect(paragraph.style.getPropertyValue('text-align')).toBe('center');
    expect(paragraph.style.getPropertyValue('color')).toBe('');
    expect(paragraph.style.getPropertyValue('position')).toBe('');
    expect(paragraph.style.getPropertyValue('background')).toBe('');
    expect(paragraph.hasAttribute('onclick')).toBe(false);
    expect(paragraph.getAttribute('style') ?? '').not.toMatch(/evil|url|position|color/);
    expect(chapter.text).toBe('Metin');
  });

  it('app-font mode drops inline font-family; book mode keeps a renamed one with the system fallback', () => {
    const html =
      '<html><body><p style="font-family: Georgia, serif; font-style: italic">x</p></body></html>';
    const app = withPublisher(html, { fonts: false, familyPrefix: 'bsb1-' }).root.querySelector(
      'p',
    ) as HTMLElement;
    expect(app.style.getPropertyValue('font-family')).toBe('');
    expect(app.style.getPropertyValue('font-style')).toBe('italic');
    const book = withPublisher(html).root.querySelector('p') as HTMLElement;
    const family = book.style.getPropertyValue('font-family');
    expect(family).toContain('Georgia');
    expect(family).toContain('bsb1-');
  });

  it('lists link and style sources in document order and resolves link hrefs inside the archive only', () => {
    const chapter = withPublisher(
      `<html xmlns="http://www.w3.org/1999/xhtml"><head>
        <link rel="stylesheet" type="text/css" href="../css/a.css"/>
        <style type="text/css">p { text-align: center }</style>
        <link rel="stylesheet" href="https://evil.example/x.css"/>
        <link rel="stylesheet" href="//evil.example/y.css"/>
        <link rel="stylesheet" href="../../../etc/z.css"/>
        <link rel="alternate stylesheet" href="../css/night.css"/>
        <link rel="icon" href="../img/i.png"/>
        <link rel="stylesheet" href="javascript:alert(1)"/>
        <style type="text/javascript">alert(1)</style>
        <link rel="stylesheet" href="../css/b.css"/>
      </head><body><p>x</p></body></html>`,
    );
    expect(chapter.styleSources).toEqual([
      { kind: 'link', href: 'css/a.css' },
      { kind: 'inline', css: 'p { text-align: center }' },
      { kind: 'link', href: 'css/b.css' },
    ]);
    // Title content does not enter the text.
    expect(chapter.text).toBe('x');
  });

  it('never hands a real <style> element to the parser (CSP style-src-elem would report it)', () => {
    const markup = neutralizeRawMarkup(
      '<head><STYLE type="text/css">p { color: red }</STYLE ><style>a{}</style></head><p>x</p>',
    );
    expect(markup).not.toMatch(/<\/?style/i);
    expect(markup).toContain('<bs-style type="text/css">p { color: red }</bs-style>');
    const chapter = withPublisher(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><style>p { text-align: center }</style></head><body><p>x</p></body></html>',
    );
    expect(chapter.styleSources).toEqual([{ kind: 'inline', css: 'p { text-align: center }' }]);
    expect(chapter.text).toBe('x');
  });

  it('caps the number of style sources', () => {
    const links = Array.from(
      { length: 30 },
      (_, index) => `<link rel="stylesheet" href="c${index}.css"/>`,
    ).join('');
    const chapter = withPublisher(`<html><head>${links}</head><body><p>x</p></body></html>`);
    expect(chapter.styleSources).toHaveLength(8);
  });

  it('publisher options do not change the clean text or its offsets', () => {
    const html =
      '<html><body><h1 class="t" style="text-align:center">Başlık</h1><p class="a">Işık <em class="b">ve</em> gölge.</p></body></html>';
    const plain = sanitize(html);
    const styled = withPublisher(html);
    expect(styled.text).toBe(plain.text);
    expect(styled.spans.map((span) => [span.start, span.end])).toEqual(
      plain.spans.map((span) => [span.start, span.end]),
    );
  });
});
