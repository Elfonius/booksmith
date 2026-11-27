// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { isTextEngine, isTextPageView } from '../engine';
import { searchDocument } from '../pdf/search';
import { openText, type TextOpenInfo } from './engine';

const INFO: TextOpenInfo = {
  page_count: 2,
  title: 'Kızıl Haritacı',
  markdown: false,
  outline: [],
};

const PAGES = ['Birinci paragraf.\n\nIşık burada.', 'İkinci sayfa.'];

async function open(pages = PAGES, info: TextOpenInfo = INFO) {
  return openText('t1', info, async (page) => pages[page - 1] ?? '');
}

describe('metin motoru', () => {
  it('sayfayı DOM olarak çizer, metni tek tek verir ve canvas kullanmaz', async () => {
    const engine = await open();
    expect(engine.kind).toBe('text');
    expect(engine.sourceFormat).toBe('text');
    expect(engine.capabilities).toMatchObject({ text: true, outline: false, textZoom: true });
    expect(isTextEngine(engine)).toBe(true);
    expect(await engine.pageText(1)).toBe(PAGES[0]);

    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, { fit: { width: 600, height: 800 } });
    expect(host.querySelector('.bs-page-text')).not.toBeNull();
    expect(host.querySelector('canvas')).toBeNull();
    expect(isTextPageView(view)).toBe(true);
    if (!isTextPageView(view)) return;
    expect(view.text).toBe(PAGES[0]);
    expect(view.container.querySelectorAll('p')).toHaveLength(2);
    expect(view.width).toBe(600);
    expect(engine.pageCount).toBe(2);
    await engine.close();
  });

  it('yazı boyutunu sayfa ölçeği yerine uygular', async () => {
    const engine = await open();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, {
      fit: { width: 600, height: 800 },
      fontScale: 1.5,
    });
    const article = view.container.querySelector('article');
    expect(article?.getAttribute('style')).toContain('1.5');
    // Body + heading hierarchy scale by the same multiplier (no inline font-size).
    expect((article as HTMLElement).style.getPropertyValue('--bs-text-font-scale')).toBe('1.5');
    await engine.close();
  });

  it('yazı düzenini veri öznitelikleriyle uygular (satır aralığı, ölçü, yazı tipi, kenar boşluğu)', async () => {
    const engine = await open();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, {
      fit: { width: 600, height: 800 },
      layout: { lineSpacing: 'tight', measure: 'wide', font: 'sans', margin: 'narrow' },
    });
    const article = view.container.querySelector('article') as HTMLElement;
    expect(article.dataset.bsLines).toBe('tight');
    expect(article.dataset.bsMeasure).toBe('wide');
    expect(article.dataset.bsFont).toBe('sans');
    expect(article.dataset.bsMargin).toBe('narrow');
    const plain = await engine.renderPageView(host, 1, {
      fit: { width: 600, height: 800 },
      replace: true,
    });
    expect((plain.container.querySelector('article') as HTMLElement).dataset.bsLines).toBe(
      'normal',
    );
    await engine.close();
  });

  it('seçimi sayfa içi karakter aralığına çevirir (Türkçe ofsetler)', async () => {
    const engine = await open();
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, { fit: { width: 600, height: 800 } });
    expect(isTextPageView(view)).toBe(true);
    if (!isTextPageView(view)) return;
    const first = view.container.querySelector('p')?.firstChild;
    expect(first).toBeInstanceOf(Text);
    if (first === null || first === undefined) return;
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(first, 7);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const locator = view.selectionToLocator(selection);
    expect(locator).toMatchObject({
      v: 1,
      type: 'text',
      page: 1,
      start: 0,
      end: 7,
      quote: 'Birinci',
    });
    const moved = await engine.renderPageView(host, 2, { fit: { width: 600, height: 800 } });
    expect(isTextPageView(moved)).toBe(true);
    if (!isTextPageView(moved)) return;
    expect(moved.selectionToLocator(selection)).toBeNull();
    await engine.close();
  });

  it('arama Türkçe fold ile I/İ/ı ayrımını yapar ve yasak toLowerCase kullanmaz', async () => {
    const engine = await open(['IŞIK ışık İstanbul içinde.', 'Başka sayfa.']);
    const result = await searchDocument(engine, 'isik');
    expect(result.hits.length).toBeGreaterThanOrEqual(2);
    expect(result.hits.every((hit) => hit.page === 1)).toBe(true);
    expect(result.terms).toEqual(['isik']);
    const dotted = await searchDocument(engine, 'İSTANBUL');
    expect(dotted.hits).toHaveLength(1);
    await engine.close();
  });

  it('Markdown başlıklarından içindekiler ağacı kurar ve ham HTML çalıştırmaz', async () => {
    const info: TextOpenInfo = {
      page_count: 1,
      title: 'Kızıl Haritacı',
      markdown: true,
      outline: [
        { level: 1, title: 'Kızıl Haritacı', page: 1 },
        { level: 2, title: 'Bölüm', page: 1 },
        { level: 3, title: 'Alt', page: 1 },
      ],
    };
    const engine = await open(
      ['# Kızıl Haritacı\n\n<script>alert(1)</script>\n\n## Bölüm\n\n### Alt'],
      info,
    );
    expect(engine.capabilities.outline).toBe(true);
    expect(engine.sourceFormat).toBe('markdown');
    const outline = await engine.readOutline();
    expect(outline).toHaveLength(1);
    expect(outline[0]?.children[0]?.title).toBe('Bölüm');
    expect(outline[0]?.children[0]?.children[0]?.title).toBe('Alt');

    const host = document.createElement('div');
    document.body.append(host);
    await engine.renderPageView(host, 1, { fit: { width: 600, height: 800 } });
    expect(host.querySelector('script')).toBeNull();
    expect(host.textContent).toContain('<script>alert(1)</script>');
    await engine.close();
  });

  it('DOCX belge yazı tipi adı "Kitabın kendi" için güvenli bir değişkene yazılır; TXT/MD ve güvensiz ad uygulama yazı tipinde kalır (ADR-054)', async () => {
    const base: TextOpenInfo = {
      page_count: 1,
      title: 'Belge',
      markdown: true,
      docx: true,
      outline: [],
    };
    const withFont = await open(['# Belge\n\nMetin'], { ...base, font: 'Calibri' });
    expect(withFont.capabilities.bookTypeface).toBe(true);
    const host = document.createElement('div');
    document.body.append(host);
    const view = await withFont.renderPageView(host, 1, {
      layout: { lineSpacing: 'normal', measure: 'medium', font: 'book', margin: 'medium' },
    });
    const article = view.container.querySelector('article') as HTMLElement;
    expect(article.dataset.bsFont).toBe('book');
    expect(article.hasAttribute('data-bs-book-font')).toBe(true);
    expect(article.style.getPropertyValue('--bs-text-book-font')).toBe('"Calibri"');
    // The book's text does not change: the typeface is only a CSS variable.
    expect(isTextPageView(view) ? view.text : null).toBe('Belge\nMetin');
    await withFont.close();

    for (const font of [null, undefined, 'Evil";}x{', 'url(x)']) {
      const plain = await open(['# Belge\n\nMetin'], { ...base, docx: false, font });
      expect(plain.capabilities.bookTypeface).toBe(false);
      const plainView = await plain.renderPageView(host, 1, { replace: true });
      const plainArticle = plainView.container.querySelector('article') as HTMLElement;
      expect(plainArticle.hasAttribute('data-bs-book-font')).toBe(false);
      expect(plainArticle.style.getPropertyValue('--bs-text-book-font')).toBe('');
      await plain.close();
    }
  });

  it('DOCX kaynağı Markdown yoluyla çizilir: etiket docx, seçim biçimli metinde doğru ofseti verir', async () => {
    const info: TextOpenInfo = {
      page_count: 1,
      title: 'Belge',
      markdown: true,
      docx: true,
      outline: [{ level: 1, title: 'Belge', page: 1 }],
    };
    // Rust `docx.rs` output format: heading, bold/italic, escaped markers, image marker.
    const page = String.raw`# Belge

Önce **kalın** ve *italik* \*yıldız\* kaldı.

Şekil: ![](x)`;
    const engine = await open([page], info);
    expect(engine.sourceFormat).toBe('docx');
    const host = document.createElement('div');
    document.body.append(host);
    const view = await engine.renderPageView(host, 1, { fit: { width: 600, height: 800 } });
    expect(isTextPageView(view)).toBe(true);
    if (!isTextPageView(view)) return;
    expect(view.text).toBe('Belge\nÖnce kalın ve italik *yıldız* kaldı.\nŞekil: [image]');
    expect(view.container.querySelector('strong')?.textContent).toBe('kalın');
    expect(view.container.querySelector('img')).toBeNull();
    // Select the word `kalın` (bold): the offset is over the plain text, marker characters are not counted.
    const strong = view.container.querySelector('strong')?.firstChild;
    expect(strong).toBeInstanceOf(Text);
    if (strong === null || strong === undefined) return;
    const range = document.createRange();
    range.setStart(strong, 0);
    range.setEnd(strong, 5);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    expect(view.selectionToLocator(selection)).toMatchObject({
      type: 'text',
      page: 1,
      start: 11,
      end: 16,
      quote: 'kalın',
    });
    const found = await searchDocument(engine, 'KALIN');
    expect(found.hits).toHaveLength(1);
    await engine.close();
  });

  it('boş sayfa sayısı, iptal ve kapanış hata kodları kararlıdır', async () => {
    await expect(
      Promise.resolve().then(() => openText('t1', { ...INFO, page_count: 0 }, async () => '')),
    ).rejects.toMatchObject({ code: 'no-pages' });

    const engine = await open();
    const controller = new AbortController();
    controller.abort();
    await expect(
      engine.renderPageView(document.createElement('div'), 1, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    await engine.close();
    await expect(engine.pageText(1)).rejects.toMatchObject({ code: 'closed' });
  });
});
