import { describe, expect, it } from 'vitest';

import { isUsableTitle, metadataArgs, readPdfMetadata, type PdfMetadataSource } from './metadata';

function source(
  numPages: number,
  info: unknown,
  xmp: Record<string, unknown> | null = null,
): PdfMetadataSource {
  return {
    numPages,
    getMetadata: () =>
      Promise.resolve({
        info,
        metadata: xmp === null ? null : { get: (name: string) => xmp[name] },
      }),
  };
}

describe('readPdfMetadata', () => {
  it('Info sözlüğünden başlık, yazar ve sayfa sayısını okur', async () => {
    const meta = await readPdfMetadata(
      source(214, { Title: '  Kâğıt\n Şehir ', Author: 'Mira  Aksoy' }),
    );
    expect(meta).toEqual({ title: 'Kâğıt Şehir', author: 'Mira Aksoy', pageCount: 214 });
  });

  it('XMP değeri Info sözlüğünden önce gelir; dizi olan yazar birleştirilir', async () => {
    const meta = await readPdfMetadata(
      source(
        10,
        { Title: 'Info Başlık', Author: 'Info Yazar' },
        { 'dc:title': 'XMP Başlık', 'dc:creator': ['Ada', 'Bora'] },
      ),
    );
    expect(meta).toMatchObject({ title: 'XMP Başlık', author: 'Ada, Bora' });
  });

  it('boş, yalnız boşluk ya da string olmayan alanlar null olur', async () => {
    expect(await readPdfMetadata(source(3, { Title: '   ', Author: 42 }))).toEqual({
      title: null,
      author: null,
      pageCount: 3,
    });
    expect(await readPdfMetadata(source(3, null))).toEqual({
      title: null,
      author: null,
      pageCount: 3,
    });
  });

  it('yer tutucu ve dışa aktarıcı dosya adı başlıkları elenir (İ/I katlamasıyla)', async () => {
    for (const title of [
      'Untitled',
      'UNTITLED-1',
      'Adsız',
      'ADSIZ',
      'Başlıksız belge',
      'Microsoft Word - rapor.docx',
      'taslak.INDD',
      'notlar.txt',
    ]) {
      const meta = await readPdfMetadata(source(5, { Title: title }));
      expect(meta.title, title).toBeNull();
    }
    // Instead of the filtered XMP title the Info title is tried.
    const meta = await readPdfMetadata(
      source(5, { Title: 'Gerçek Başlık' }, { 'dc:title': 'Untitled' }),
    );
    expect(meta.title).toBe('Gerçek Başlık');
    expect(isUsableTitle('Istanbul Notları')).toBe(true);
    expect(isUsableTitle(null)).toBe(false);
  });

  it('IPC yükünü sınırlar: çok uzun alanlar 1000 karakterde kesilir', async () => {
    const meta = await readPdfMetadata(
      source(5, { Title: 'ş'.repeat(5000), Author: 'ı'.repeat(5000) }),
    );
    expect(Array.from(meta.title ?? '')).toHaveLength(1000);
    expect(Array.from(meta.author ?? '')).toHaveLength(1000);
  });

  it('geçersiz sayfa sayısı gönderilmez', async () => {
    for (const pages of [0, -1, 1.5, Number.NaN, 1_000_001]) {
      expect((await readPdfMetadata(source(pages, {}))).pageCount, String(pages)).toBeNull();
    }
    expect((await readPdfMetadata(source(1_000_000, {}))).pageCount).toBe(1_000_000);
  });

  it('getMetadata reddederse ya da XMP okuması fırlatırsa fırlatmaz', async () => {
    const rejecting: PdfMetadataSource = {
      numPages: 7,
      getMetadata: () => Promise.reject(new Error('worker gone')),
    };
    expect(await readPdfMetadata(rejecting)).toEqual({ title: null, author: null, pageCount: 7 });

    const throwing: PdfMetadataSource = {
      numPages: 7,
      getMetadata: () =>
        Promise.resolve({
          info: { Title: 'Info Başlık' },
          metadata: {
            get: () => {
              throw new Error('bad xmp');
            },
          },
        }),
    };
    expect(await readPdfMetadata(throwing)).toMatchObject({ title: 'Info Başlık', pageCount: 7 });
  });
});

describe('metadataArgs', () => {
  it('CallMap book_update_metadata argümanını üretir', () => {
    expect(metadataArgs('b1', { title: 'T', author: null, pageCount: 12 })).toEqual({
      bookId: 'b1',
      title: 'T',
      author: null,
      pageCount: 12,
    });
  });
});
