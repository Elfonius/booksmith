import { describe, expect, it, vi } from 'vitest';

import { ReaderEngineError } from './engine';
import { hasReader, openReaderEngine, readerKindOf } from './open';

const comicOpen = vi.hoisted(() => ({ openComic: vi.fn() }));
const epubOpen = vi.hoisted(() => ({ openEpub: vi.fn() }));
const pdfOpen = vi.hoisted(() => ({ openPdf: vi.fn() }));
const textOpen = vi.hoisted(() => ({ openText: vi.fn() }));
vi.mock('./comic/engine', () => ({ openComic: comicOpen.openComic }));
vi.mock('./epub/engine', () => ({ openEpub: epubOpen.openEpub }));
vi.mock('./pdf/engine', () => ({ openPdf: pdfOpen.openPdf }));
vi.mock('./text/engine', () => ({ openText: textOpen.openText }));

describe('format dispatch', () => {
  it('knows which formats have a reader', () => {
    expect(hasReader('pdf')).toBe(true);
    expect(hasReader('epub')).toBe(true);
    expect(hasReader('cbz')).toBe(true);
    expect(hasReader('cbr')).toBe(true);
    expect(hasReader('text')).toBe(true);
    for (const format of ['cbt', 'cb7', 'image', '', 'toString', '__proto__']) {
      expect(hasReader(format), format).toBe(false);
    }
    expect(readerKindOf('cbz')).toBe('comic');
    expect(readerKindOf('pdf')).toBe('pdf');
    expect(readerKindOf('text')).toBe('text');
    expect(readerKindOf('epub')).toBe('epub');
    // CBR uses the same comic engine.
    expect(readerKindOf('cbr')).toBe('comic');
    expect(readerKindOf('cb7')).toBeNull();
  });

  it('opens a PDF without any IPC call', async () => {
    const engine = { kind: 'pdf' };
    pdfOpen.openPdf.mockResolvedValue(engine);
    const call = vi.fn();
    await expect(openReaderEngine({ id: 'b1', format: 'pdf' }, { call })).resolves.toBe(engine);
    expect(pdfOpen.openPdf).toHaveBeenCalledWith('b1');
    expect(call).not.toHaveBeenCalled();
  });

  it('asks Rust for the comic info, then opens the comic engine with it', async () => {
    const info = { page_count: 12, title: null, author: null, right_to_left: true };
    const engine = { kind: 'comic' };
    comicOpen.openComic.mockReturnValue(engine);
    const call = vi.fn().mockResolvedValue(info);
    await expect(openReaderEngine({ id: 'c1', format: 'cbz' }, { call })).resolves.toMatchObject(
      engine,
    );
    expect(call).toHaveBeenCalledWith('comic_info', { bookId: 'c1' });
    expect(comicOpen.openComic).toHaveBeenCalledWith('c1', info, undefined, expect.any(Object));
  });

  it('opens a CBR with the same comic engine and the same comic_info call', async () => {
    const info = { page_count: 30, title: 'Seri #1', author: null, right_to_left: false };
    const engine = { kind: 'comic' };
    comicOpen.openComic.mockReturnValue(engine);
    const call = vi.fn().mockResolvedValue(info);
    await expect(openReaderEngine({ id: 'r1', format: 'cbr' }, { call })).resolves.toMatchObject(
      engine,
    );
    expect(call).toHaveBeenCalledWith('comic_info', { bookId: 'r1' });
    expect(comicOpen.openComic).toHaveBeenCalledWith('r1', info, undefined, expect.any(Object));
  });

  it('a DOCX is a text-format book: it opens through the text engine in Markdown mode', async () => {
    const info = { page_count: 3, title: 'Belge', markdown: true, outline: [] };
    const engine = { kind: 'text' };
    textOpen.openText.mockReturnValue(engine);
    const call = vi.fn().mockResolvedValueOnce(info);
    await expect(openReaderEngine({ id: 'd1', format: 'text' }, { call })).resolves.toBe(engine);
    expect(textOpen.openText.mock.calls.at(-1)?.[1]).toMatchObject({ markdown: true });
  });

  it('asks Rust for text info and loads pages one by one', async () => {
    const info = { page_count: 2, title: null, markdown: false, outline: [] };
    const engine = { kind: 'text' };
    textOpen.openText.mockReturnValue(engine);
    const call = vi
      .fn()
      .mockResolvedValueOnce(info)
      .mockResolvedValueOnce({ page: 1, text: 'ilk' });
    await expect(openReaderEngine({ id: 't1', format: 'text' }, { call })).resolves.toBe(engine);
    expect(call).toHaveBeenNthCalledWith(1, 'text_info', { bookId: 't1' });
    const loader = textOpen.openText.mock.calls[0]?.[2] as (page: number) => Promise<string>;
    await expect(loader(1)).resolves.toBe('ilk');
    expect(call).toHaveBeenNthCalledWith(2, 'text_page', { bookId: 't1', page: 1 });
  });

  it('asks Rust for EPUB info, then loads chapters one by one', async () => {
    const info = {
      chapter_count: 2,
      title: 'T',
      author: null,
      language: 'tr',
      chapters: [
        { spine: 1, href: 'a.xhtml', byte_size: 10 },
        { spine: 2, href: 'b.xhtml', byte_size: 20 },
      ],
      outline: [],
      images: [],
    };
    const chapter = { spine: 1, href: 'a.xhtml', html: '<p>Bir</p>' };
    const engine = { kind: 'epub' };
    epubOpen.openEpub.mockReturnValue(engine);
    const call = vi.fn().mockResolvedValueOnce(info).mockResolvedValueOnce(chapter);
    await expect(openReaderEngine({ id: 'e1', format: 'epub' }, { call })).resolves.toBe(engine);
    expect(call).toHaveBeenNthCalledWith(1, 'epub_info', { bookId: 'e1' });
    const loader = epubOpen.openEpub.mock.calls[0]?.[2] as (
      spine: number,
    ) => Promise<typeof chapter>;
    await expect(loader(1)).resolves.toBe(chapter);
    expect(call).toHaveBeenNthCalledWith(2, 'epub_chapter', { bookId: 'e1', spine: 1 });
  });

  it('EPUB CSS comes from the book own asset over bsasset only (ADR-054)', async () => {
    epubOpen.openEpub.mockReturnValue({ kind: 'epub' });
    const call = vi.fn().mockResolvedValueOnce({ chapter_count: 1, chapters: [], outline: [] });
    await openReaderEngine({ id: 'e2', format: 'epub' }, { call });
    const options = epubOpen.openEpub.mock.calls.at(-1)?.[3] as {
      loadStyle: (assetId: string) => Promise<string>;
    };
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, text: () => Promise.resolve('p { text-align: left }') })
      .mockResolvedValueOnce({ ok: false, text: () => Promise.resolve('hata') });
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await expect(options.loadStyle('m4')).resolves.toBe('p { text-align: left }');
      expect(fetchSpy).toHaveBeenCalledWith('http://bsasset.localhost/book/e2/asset/m4');
      // A failed response means empty CSS (no publisher style; the book is still readable).
      await expect(options.loadStyle('m5')).resolves.toBe('');
      // If the id does not match the protocol format no URL is produced.
      await expect(options.loadStyle('../x')).rejects.toThrow(TypeError);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a Rust archive error propagates untouched (the reader shows its code)', async () => {
    const error = { code: 'invalid-archive', message: 'x' };
    const call = vi.fn().mockRejectedValue(error);
    await expect(openReaderEngine({ id: 'c1', format: 'cbz' }, { call })).rejects.toBe(error);
  });

  it('refuses a format without a reader with a stable code', async () => {
    const call = vi.fn();
    const attempt = openReaderEngine({ id: 'x1', format: 'cb7' }, { call });
    await expect(attempt).rejects.toMatchObject({ code: 'unsupported-format' });
    await expect(attempt).rejects.toBeInstanceOf(ReaderEngineError);
    expect(call).not.toHaveBeenCalled();
  });
});
