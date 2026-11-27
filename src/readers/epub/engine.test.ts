// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { searchDocument } from '../pdf/search';
import { openEpub, type EpubOpenInfo } from './engine';
import { epubLocatorValue } from './locator';
import { PUBLISHER_SCOPE_ATTRIBUTE, publisherFamilyName } from './publisherCss';
import { memoryStyleSink } from './styleSink';

const INFO: EpubOpenInfo = {
  chapter_count: 2,
  title: 'Kızıl Haritacı',
  author: 'S. Dumas',
  language: 'tr',
  chapters: [
    { spine: 1, href: 'OEBPS/ch1.xhtml', byte_size: 100 },
    { spine: 2, href: 'OEBPS/ch2.xhtml', byte_size: 300 },
  ],
  outline: [
    { level: 1, title: 'Bir', spine: 1, fragment: 'bas' },
    { level: 2, title: 'İki', spine: 2, fragment: null },
  ],
  images: [{ asset_id: 'm0', href: 'OEBPS/img/cover.png', media_type: 'image/png' }],
};

const CHAPTERS: Record<number, { spine: number; href: string; html: string }> = {
  1: {
    spine: 1,
    href: 'OEBPS/ch1.xhtml',
    html: `<h1 id="bas">Bir</h1><p>Işık <strong>ve</strong> gölge.</p><img src="img/cover.png" alt="${'Kapak'}"/><script>alert(1)</script>`,
  },
  2: {
    spine: 2,
    href: 'OEBPS/ch2.xhtml',
    html: '<h1>İki</h1><p>İkinci bölüm.</p><a href="ch1.xhtml#bas">Geri</a>',
  },
};

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function opened() {
  return openEpub('book-1', INFO, (spine) => {
    const chapter = CHAPTERS[spine];
    if (chapter === undefined) throw new Error('missing chapter');
    return Promise.resolve(chapter);
  });
}

describe('EPUB reader engine', () => {
  it('reports capabilities, metadata, outline and byte-weighted progress', async () => {
    const engine = await opened();
    expect(engine.kind).toBe('epub');
    expect(engine.pageCount).toBe(2);
    expect(engine.capabilities).toMatchObject({
      text: true,
      outline: true,
      readingDirection: false,
      textZoom: true,
    });
    await expect(engine.readMetadata()).resolves.toEqual({
      title: 'Kızıl Haritacı',
      author: 'S. Dumas',
      pageCount: 2,
    });
    const outline = await engine.readOutline();
    expect(outline[0]?.fragment).toBe('bas');
    expect(outline[0]?.children[0]?.page).toBe(2);
    expect(engine.progressPercent(1, 0)).toBe(0);
    expect(engine.progressPercent(2, 0.5)).toBeCloseTo(0.625);
    // Turkish search from the single `fold()` source: "isik" → "Işık".
    const hits = await searchDocument(engine, 'isik');
    expect(hits.hits[0]).toMatchObject({ page: 1, quote: 'Işık' });
    await engine.close();
  });

  it('applies the reading layout only through data attributes, content CSS stays stripped (P-F)', async () => {
    const hostile: EpubOpenInfo = INFO;
    const engine = await openEpub('book-1', hostile, (spine) =>
      Promise.resolve({
        spine,
        href: 'OEBPS/ch1.xhtml',
        html: '<h1 style="font-size:99px" class="big">Bir</h1><p style="line-height:9;font-family:Comic Sans MS" class="x">Işık.</p>',
      }),
    );
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, {
      layout: { lineSpacing: 'relaxed', measure: 'narrow', font: 'sans', margin: 'wide' },
    });
    const article = view.container.querySelector('article') as HTMLElement;
    expect(article.dataset.bsLines).toBe('relaxed');
    expect(article.dataset.bsMeasure).toBe('narrow');
    expect(article.dataset.bsFont).toBe('sans');
    expect(article.dataset.bsMargin).toBe('wide');
    // The book's own style/class is not carried over: it cannot override the text layout.
    expect(article.querySelector('[style]')).toBeNull();
    expect(article.querySelector('.big, .x')).toBeNull();
    // Default Balanced.
    const plain = await engine.renderPageView(host, 1, { replace: true });
    expect((plain.container.querySelector('article') as HTMLElement).dataset.bsLines).toBe(
      'normal',
    );
    await engine.close();
  });

  it('renders one sanitized chapter at a time with the shared typography', async () => {
    const engine = await opened();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, { fontScale: 1.5 });
    expect(view.pageNumber).toBe(1);
    expect(view.container.classList.contains('bs-page-epub')).toBe(true);
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe(
      'http://bsasset.localhost/book/book-1/asset/m0',
    );
    expect(view.text).toContain('Işık ve gölge.');
    expect(view.container.querySelector('article')?.getAttribute('style')).toContain(
      '--bs-text-font-scale: 1.5',
    );
    await expect(engine.pageText(2)).resolves.toContain('İkinci bölüm.');
    expect(() => engine.pageText(3)).toThrowError(
      expect.objectContaining({ code: 'page-out-of-range' }),
    );
    await engine.close();
    await expect(engine.pageText(1)).rejects.toMatchObject({ code: 'closed' });
  });

  it('draws hostile markup without loads, handlers, CSP logs or console errors', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve({}));
    class ImageSpy {
      src = '';
    }
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('Image', ImageSpy);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pwnWindow = window as Window & { __bsEpubPwned?: number };
    pwnWindow.__bsEpubPwned = undefined;
    const hostileInfo: EpubOpenInfo = {
      ...INFO,
      chapter_count: 1,
      chapters: [{ spine: 1, href: 'OEBPS/ch1.xhtml', byte_size: 100 }],
      outline: [],
      images: [],
    };
    const engine = openEpub('book-hostile', hostileInfo, () =>
      Promise.resolve({
        spine: 1,
        href: 'OEBPS/ch1.xhtml',
        html: `<html xmlns="http://www.w3.org/1999/xhtml"><body>
          <p style="display:none">gizli</p>
          <img src="https://evil.example/x.png" onerror="window.__bsEpubPwned = 1" alt="dış" />
          <iframe src="https://evil.example/frame"></iframe>
          <a href="javascript:window.__bsEpubPwned = 2">bağlantı</a>
          <script>window.__bsEpubPwned = 3</script>
          <p>Metin gövdesi.</p>
        </body></html>`,
      }),
    );
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1);
    view.container.dispatchEvent(new Event('load'));
    view.container.dispatchEvent(new Event('error'));
    view.container.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.querySelector('iframe')).toBeNull();
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.text).toContain('Metin gövdesi.');
    expect(pwnWindow.__bsEpubPwned).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    await engine.close();
  });

  it('notifies the host when an internal link needs another chapter', async () => {
    const engine = await opened();
    const host = document.createElement('div');
    document.body.append(host);
    await engine.renderPageView(host, 2);
    const listener = vi.fn();
    engine.onInternalLink(listener);
    const anchor = host.querySelector('a');
    expect(anchor).not.toBeNull();
    anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(listener).toHaveBeenCalledWith(1, 'bas');
    await engine.close();
  });

  it('paints highlights only on their spine and reports missing rects', async () => {
    const rect = {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 20,
      width: 100,
      height: 20,
      toJSON: () => ({}),
    } as DOMRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect);
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => [rect] as unknown as DOMRectList,
    });
    const engine = await opened();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1);
    expect(view.setHighlights([])).toEqual([]);
    expect(
      view.setHighlights([{ id: 'a', color: 'yellow', locator: epubLocatorValue(1, 0, 4, 'Işık') }])
        .length,
    ).toBeGreaterThan(0);
    const failure = vi.fn();
    view.setHighlights(
      [{ id: 'b', color: null, locator: epubLocatorValue(1, 999, 1000, 'x') }],
      failure,
    );
    expect(failure).toHaveBeenCalledTimes(1);
    await engine.close();
  });
});

describe('EPUB reader engine: the book own typefaces (ADR-054)', () => {
  const STYLED: EpubOpenInfo = {
    ...INFO,
    fonts: [{ asset_id: 'm5', href: 'OEBPS/fonts/Kitap.woff2', media_type: 'font/woff2' }],
    styles: [{ asset_id: 'm4', href: 'OEBPS/css/book.css', media_type: 'text/css' }],
  };
  const CSS = `
    @import url("https://evil.example/x.css");
    @font-face { font-family: "Kitap"; src: url(../fonts/Kitap.woff2) format("woff2"), url(https://evil.example/f.woff2) }
    @font-face { font-family: "Dis"; src: url(https://evil.example/f.woff2) }
    body { font-family: "Kitap", Georgia, serif; text-align: justify; margin: 0; color: red; position: fixed }
    p.dropcap::first-letter { font-size: 300%; font-variant: small-caps }
    h1 { text-transform: uppercase; font-size: 2em; line-height: 1 }
    #app, .bs-library { display: none }
  `;
  const CHAPTER_HTML = `<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="css/book.css"/></head><body><h1>Bir</h1><p class="dropcap">Işık ve gölge.</p></body></html>`;

  function styled(info: EpubOpenInfo = STYLED, css: string | Error = CSS) {
    const sink = memoryStyleSink();
    const loadStyle = vi.fn((assetId: string) => {
      if (assetId !== 'm4') return Promise.resolve('');
      return css instanceof Error ? Promise.reject(css) : Promise.resolve(css);
    });
    const engine = openEpub(
      'book-1',
      info,
      (spine) => Promise.resolve({ spine, href: 'OEBPS/ch1.xhtml', html: CHAPTER_HTML }),
      { loadStyle, styleSink: sink },
    );
    return { engine, sink, loadStyle };
  }

  const layout = (font: 'book' | 'serif' | 'sans') =>
    ({ lineSpacing: 'normal', measure: 'medium', font, margin: 'medium' }) as const;

  const keyOf = (container: HTMLElement): string =>
    container.querySelector('.bs-epub-chapter')?.getAttribute(PUBLISHER_SCOPE_ATTRIBUTE) ?? '';

  it('book typeface mode (the default) installs the scoped publisher sheet with the renamed @font-face', async () => {
    const { engine, sink, loadStyle } = styled();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1); // no layout given = default = book
    const key = keyOf(view.container);
    expect(key).toMatch(/^e\d+-b-[0-9a-f]{8}$/);
    const css = sink.sheets.get(key) ?? '';
    const instance = /^e(\d+)-/.exec(key)?.[1];
    const family = publisherFamilyName(`bsb${instance}-`, 'Kitap');
    expect(css).toContain(
      `@font-face { font-family: "${family}"; src: url("http://bsasset.localhost/book/book-1/asset/m5") format("woff2")`,
    );
    // No external resource, @import, position/color/margin/line spacing or app selectors.
    expect(css).not.toMatch(
      /evil|@import|position:|color:|margin:|line-height:|[ ;]display:|#app|bs-library/,
    );
    expect(css).toContain(
      `[${PUBLISHER_SCOPE_ATTRIBUTE}~="${key}"] { font-family: "${family}", "Kitap"`,
    );
    expect(css).toContain('text-align: justify');
    expect(css).toContain('p.bsx-dropcap::first-letter');
    expect(css).toContain('h1 { text-transform: uppercase; font-size: 2em; }');
    expect(loadStyle).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('p')?.className).toBe('bsx-dropcap');
    await engine.close();
  });

  it('app typeface mode keeps the other publisher formatting but no font family and no @font-face', async () => {
    const { engine, sink } = styled();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, { layout: layout('sans') });
    const key = keyOf(view.container);
    expect(key).toMatch(/^e\d+-a-/);
    const css = sink.sheets.get(key) ?? '';
    expect(css).not.toMatch(/font-family|@font-face|bsasset/);
    expect(css).toContain('text-align: justify');
    expect(css).toContain('text-transform: uppercase');
    expect((view.container.querySelector('article') as HTMLElement).dataset.bsFont).toBe('sans');
    // When the mode changes the same chapter is redrawn with the book's typefaces; the two style keys are separate.
    const again = await engine.renderPageView(host, 1, { layout: layout('book'), replace: true });
    const bookKey = keyOf(again.container);
    expect(bookKey).not.toBe(key);
    expect(sink.sheets.get(bookKey)).toContain('@font-face');
    await engine.close();
  });

  it('text, selection locator and search offsets are identical in both modes (CSS never touches the text)', async () => {
    const { engine } = styled();
    const host = document.createElement('div');
    document.body.append(host);
    const book = await engine.renderPageView(host, 1, { layout: layout('book') });
    const bookText = book.text;
    const app = await engine.renderPageView(host, 1, { layout: layout('serif'), replace: true });
    expect(app.text).toBe(bookText);
    const paragraph = app.container.querySelector('p')?.firstChild as Text;
    const range = document.createRange();
    range.setStart(paragraph, 0);
    range.setEnd(paragraph, 4);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const locator = app.selectionToLocator(selection);
    expect(locator).toMatchObject({ type: 'epub', spine: 1 });
    expect(bookText.slice(locator?.start, locator?.end)).toBe('Işık');
    await expect(engine.pageText(1)).resolves.toBe(bookText);
    const hits = await searchDocument(engine, 'isik');
    expect(hits.hits[0]).toMatchObject({ page: 1, quote: 'Işık' });
    await engine.close();
  });

  it('a failing or missing stylesheet never blocks reading', async () => {
    const failing = styled(STYLED, new Error('boom'));
    const host = document.createElement('div');
    document.body.append(host);
    const view = await failing.engine.renderPageView(host, 1);
    expect(view.text).toContain('Işık ve gölge.');
    expect(keyOf(view.container)).toBe('');
    expect(failing.sink.sheets.size).toBe(0);
    await failing.engine.close();

    // If the book manifest has no CSS (old/mock response) the loader is never called.
    const plain = styled(INFO);
    const plainView = await plain.engine.renderPageView(host, 1, { replace: true });
    expect(plain.loadStyle).not.toHaveBeenCalled();
    expect(plainView.text).toContain('Işık ve gölge.');
    await plain.engine.close();

    // With no sink (adoptedStyleSheets unsupported) publisher style is not applied, the book is readable.
    const noSink = openEpub(
      'book-1',
      STYLED,
      (spine) => Promise.resolve({ spine, href: 'OEBPS/ch1.xhtml', html: CHAPTER_HTML }),
      { loadStyle: () => Promise.resolve(CSS), styleSink: null },
    );
    const noSinkView = await noSink.renderPageView(host, 1, { replace: true });
    expect(noSinkView.text).toContain('Işık ve gölge.');
    expect(keyOf(noSinkView.container)).toBe('');
    await noSink.close();
  });

  it('close removes the installed sheets; two books never share family names', async () => {
    const first = styled();
    const second = styled();
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);
    const a = await first.engine.renderPageView(hostA, 1);
    const b = await second.engine.renderPageView(hostB, 1);
    const keyA = keyOf(a.container);
    const keyB = keyOf(b.container);
    expect(keyA).not.toBe(keyB);
    const familyOf = (css: string): string =>
      /font-family: "(bsb\d+-[0-9a-f]+)"/.exec(css)?.[1] ?? '';
    expect(familyOf(first.sink.sheets.get(keyA) ?? '')).not.toBe(
      familyOf(second.sink.sheets.get(keyB) ?? ''),
    );
    await first.engine.close();
    expect(first.sink.sheets.size).toBe(0);
    expect(second.sink.sheets.size).toBe(1);
    await second.engine.close();
  });

  it('reports bookTypeface only when the EPUB carries fonts or CSS', async () => {
    const withFonts = styled();
    const without = styled(INFO);
    expect(withFonts.engine.capabilities.bookTypeface).toBe(true);
    expect(without.engine.capabilities.bookTypeface).toBe(false);
    await withFonts.engine.close();
    await without.engine.close();
  });
});
