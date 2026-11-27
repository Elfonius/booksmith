import { describe, expect, it } from 'vitest';

import {
  aroundPages,
  buildAroundChunks,
  charCount,
  MAX_CHUNK_CHARS,
  MAX_CONTEXT_CHARS,
  readPages,
  selectReadChunks,
  splitTextIntoChunks,
  type PageTextEntry,
} from './cirakContext';

function entry(page: number, text: string): PageTextEntry {
  return { page, ord: page - 1, locator: `p. ${page}`, text };
}

describe('cirakContext — spoiler sınırı, parçalama ve yerel eşleştirme', () => {
  it('aroundPages yalnızca ord <= furthestOrd olan mevcut ±1 sayfaları döndürür (negatif spoiler testi)', () => {
    // We are on page 5 and the furthest read is ord=4 (page 5): page 6 is NEVER included.
    expect(aroundPages(5, 4)).toEqual([4, 5]);
    // We went back to page 2 but the furthest read is still ord=4 (page 5): 1, 2, 3 included.
    expect(aroundPages(2, 4)).toEqual([1, 2, 3]);
    // We are on page 1 and ord=0: only 1.
    expect(aroundPages(1, 0)).toEqual([1]);
    // No progress (furthestOrd < 0): no page is returned.
    expect(aroundPages(5, -1)).toEqual([]);
  });

  it('readPages furthestOrd ötesine asla geçmez', () => {
    expect(readPages(4)).toEqual([1, 2, 3, 4, 5]);
    expect(readPages(0)).toEqual([1]);
    expect(readPages(-1)).toEqual([]);
  });

  it('buildAroundChunks ve selectReadChunks furthestOrd ötesindeki sayfaları kesinlikle dışlar', () => {
    const pages = [
      entry(1, 'Birinci sayfada fener yanıyor.'),
      entry(2, 'İkinci sayfada demirci çekiç dövüyor.'),
      entry(3, 'Üçüncü sayfada gizli kapı açılıyor.'),
      entry(4, 'SPOILER: Katil uşak çıktı.'),
      entry(5, 'SPOILER: Hazine bodrumda.'),
    ];
    // furthestOrd = 2 → only pages 1..3 allowed; 4 and 5 are NEVER returned even if they match the question exactly.
    const around = buildAroundChunks({
      pages,
      selectionText: null,
      currentPage: 3,
      currentLocator: 'p. 3',
      furthestOrd: 2,
    });
    expect(around.every((piece) => piece.ord <= 2)).toBe(true);
    expect(around.some((piece) => piece.text.includes('SPOILER'))).toBe(false);

    const matched = selectReadChunks({
      question: 'Katil kim, hazine nerede?',
      pages,
      selectionText: null,
      currentPage: 2,
      currentLocator: 'p. 2',
      furthestOrd: 2,
    });
    expect(matched.every((piece) => piece.ord <= 2)).toBe(true);
    expect(matched.some((piece) => piece.text.includes('SPOILER'))).toBe(false);
  });

  it('selectReadChunks Türkçe fold() ile eşleştirir (İ/I/ı/ş/ç) ve en ilgili <= 6 parçayı seçer', () => {
    const pages: PageTextEntry[] = [];
    for (let p = 1; p <= 12; p += 1) {
      pages.push(entry(p, `Sayfa ${p} sıradan açıklama metni içerir.`));
    }
    pages[1] = entry(2, 'IŞIK kulesindeki bekçi İstanbul gemisini izledi.');
    pages[6] = entry(7, 'İstanbul limanında ışık söndü, fırtına başladı.');
    pages[9] = entry(10, 'Sadece çınar ağacı vardı.');

    const selected = selectReadChunks({
      question: 'istanbul isik kulesi',
      pages,
      selectionText: null,
      currentPage: 10,
      currentLocator: 'p. 10',
      furthestOrd: 11,
    });
    expect(selected.length).toBeLessThanOrEqual(6);
    expect(selected.map((piece) => piece.page)).toEqual([2, 7]);
  });

  it('EPUB uzun bölümü (> 8000 karakter) MAX_CHUNK_CHARS sınırına bölünür', () => {
    const paragraph = 'Bu uzun bir EPUB bölümü paragrafıdır ve birden çok cümle içerir. ';
    const longChapter = Array.from({ length: 300 }, () => paragraph).join('\n\n');
    expect(charCount(longChapter)).toBeGreaterThan(MAX_CHUNK_CHARS);

    const parts = splitTextIntoChunks(longChapter, MAX_CHUNK_CHARS);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(charCount(part)).toBeGreaterThan(0);
      expect(charCount(part)).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    }

    const built = buildAroundChunks({
      pages: [entry(1, longChapter)],
      selectionText: null,
      currentPage: 1,
      currentLocator: 'ch. 1',
      furthestOrd: 0,
    });
    expect(built.length).toBe(parts.length);
    const total = built.reduce((sum, piece) => sum + charCount(piece.text), 0);
    expect(total).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
  });

  it('toplam karakter MAX_CONTEXT_CHARS sınırını aşmaz', () => {
    const hugePages = Array.from({ length: 12 }, (_, idx) =>
      entry(idx + 1, `anahtar ${'a'.repeat(7_500)}`),
    );
    const selected = selectReadChunks({
      question: 'anahtar',
      pages: hugePages,
      selectionText: null,
      currentPage: 1,
      currentLocator: 'p. 1',
      furthestOrd: 11,
    });
    expect(selected.length).toBeLessThanOrEqual(6);
    const total = selected.reduce((sum, piece) => sum + charCount(piece.text), 0);
    expect(total).toBeLessThanOrEqual(MAX_CONTEXT_CHARS);
  });
});
