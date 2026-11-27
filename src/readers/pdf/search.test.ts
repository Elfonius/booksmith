import { describe, expect, it } from 'vitest';

import { fold } from './fold';
import {
  DEFAULT_MAX_HITS,
  searchContext,
  searchDocument,
  searchPage,
  searchTerms,
  type SearchSource,
} from './search';

// Search core: no PDF/DOM needed; a fake `pageText` provider is enough.
// (search works through `pageText()` + `fold()`; it is not PDF.js's finder.)

interface FakeSource extends SearchSource {
  /** Pages for which `pageText()` was called (in order). */
  calls: number[];
}

function sourceOf(pages: readonly string[]): FakeSource {
  const calls: number[] = [];
  return {
    pageCount: pages.length,
    calls,
    async pageText(pageNumber: number): Promise<string> {
      calls.push(pageNumber);
      return pages[pageNumber - 1] ?? '';
    },
  };
}

describe('searchTerms', () => {
  it('sorguyu katlar, boşluktan böler ve aynı terimi tekilleştirir', () => {
    expect(searchTerms('IŞIK')).toEqual(['isik']);
    expect(searchTerms('  GECE   ışık ')).toEqual(['gece', 'isik']);
    expect(searchTerms('ışık ışık IŞIK')).toEqual(['isik']);
    expect(fold('Kâğıt')).toBe('kagit');
    expect(searchTerms('Kâğıt')).toEqual(['kagit']);
  });

  it('boş / yalnız boşluk / yalnız birleşik işaret sorgusu terim üretmez', () => {
    expect(searchTerms('')).toEqual([]);
    expect(searchTerms('   \t\n ')).toEqual([]);
    expect(searchTerms('́')).toEqual([]);
  });

  it('splits on every folded whitespace kind and dedupes across them', () => {
    expect(searchTerms('a b')).toEqual(['a', 'b']);
    expect(searchTerms('a\u0085　b')).toEqual(['a', 'b']);
    expect(searchTerms('IŞIK\u0085ışık')).toEqual(['isik']);
    expect(searchTerms('́\u0085')).toEqual([]);
  });

  it('keeps punctuation and regex metacharacters as literal terms', () => {
    expect(searchTerms('c++')).toEqual(['c++']);
    expect(searchTerms('.*')).toEqual(['.*']);
    expect(searchTerms('a\\b')).toEqual(['a\\b']);
    expect(searchTerms('(c)')).toEqual(['(c)']);
  });
});

describe('searchDocument — Türkçe katlama', () => {
  it('büyük/küçük harf ve Türkçe karakter duyarsız: isik ≡ ISIK ≡ ışık', async () => {
    const source = sourceOf(['IŞIK yandı', 'ışık söndü', 'İŞIK']);
    for (const query of ['isik', 'ISIK', 'ışık', 'IŞIK']) {
      const result = await searchDocument(source, query);
      expect(
        result.hits.map((hit) => hit.page),
        `sorgu ${query}`,
      ).toEqual([1, 2, 3]);
      expect(result.terms).toEqual(['isik']);
    }
  });

  it('önek/ortada eşleşme: "ışıkların" içinde "isik" ve "siklar"', async () => {
    const source = sourceOf(['ışıkların']);
    const prefix = await searchDocument(source, 'isik');
    expect(prefix.hits).toHaveLength(1);
    expect(prefix.hits[0]?.quote).toBe('ışık');
    const infix = await searchDocument(source, 'siklar');
    expect(infix.hits).toHaveLength(1);
    expect(infix.hits[0]?.quote).toBe('şıklar');
  });

  it('alıntı özgün metinden gelir (katlanmış biçim değil)', async () => {
    const result = await searchDocument(sourceOf(['ÖĞÜT verdi']), 'ogut');
    expect(result.hits[0]?.quote).toBe('ÖĞÜT');
  });

  it('satır sonu boşluğa katlanır: iki satıra yayılan sorgu sayfayı eşler', async () => {
    const text = 'ışık\nşeker';
    const result = await searchDocument(sourceOf([text]), 'isik seker');
    expect(result.hits.map((hit) => [hit.quote, hit.startChar, hit.endChar])).toEqual([
      ['ışık', 0, 4],
      ['şeker', 5, 10],
    ]);
  });

  it('NEGATİF KONTROL: katlamasız toLowerCase bu metinlerde bulamaz', async () => {
    const text = 'IŞIK yandı, ışık söndü';
    // `toLowerCase` does not fold Turkish letters: "işik" / "ışık", not "isik".
    expect(text.toLowerCase().includes('isik')).toBe(false);
    expect(text.toLowerCase().includes('ISIK'.toLowerCase())).toBe(false);
    const istanbul = 'İstanbul';
    expect(istanbul.toLowerCase().includes('istanbul')).toBe(false);
    // In the same texts, search with fold() finds it.
    const result = await searchDocument(sourceOf([text]), 'isik');
    expect(result.hits).toHaveLength(2);
    expect(await searchDocument(sourceOf([istanbul]), 'istanbul')).toMatchObject({
      hits: [{ page: 1, quote: 'İstanbul' }],
    });
  });
});

describe('searchDocument — isabet biçimi ve sınırlar', () => {
  it('tek isabet: sayfa, karakter aralığı, alıntı, terim ve bağlam', async () => {
    const result = await searchDocument(sourceOf(['Bir ışık gibi']), 'ışık');
    expect(result).toMatchObject({
      hits: [
        {
          page: 1,
          startChar: 4,
          endChar: 8,
          quote: 'ışık',
          term: 'isik',
          context: {
            before: 'Bir ',
            match: 'ışık',
            after: ' gibi',
            clippedStart: false,
            clippedEnd: false,
          },
        },
      ],
      truncated: false,
      terms: ['isik'],
    });
  });

  it('aynı sayfadaki isabetler konum sırasında', async () => {
    const result = await searchDocument(sourceOf(['ışık, sonra IŞIK, sonra ışık']), 'isik');
    expect(result.hits).toHaveLength(3);
    const starts = result.hits.map((hit) => hit.startChar);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(result.hits.every((hit) => hit.page === 1)).toBe(true);
  });

  it('çakışan eşleşme iki kez sayılmaz', async () => {
    const result = await searchDocument(sourceOf(['aaaa']), 'aa');
    expect(result.hits).toHaveLength(2);
    expect(result.hits.map((hit) => hit.startChar)).toEqual([0, 2]);
  });

  it('çok terim VE: yalnız bütün terimlerin geçtiği sayfa isabet üretir', async () => {
    const source = sourceOf(['gece ışık vardı', 'gece karanlıktı', 'ışık']);
    const result = await searchDocument(source, 'gece ışık');
    expect(result.hits.every((hit) => hit.page === 1)).toBe(true);
    expect(result.hits.map((hit) => hit.quote)).toEqual(['gece', 'ışık']);
    expect(new Set(result.hits.map((hit) => hit.term))).toEqual(new Set(['gece', 'isik']));
    expect(result.terms).toEqual(['gece', 'isik']);
  });

  it('terimler arası sıra değil sayfa düzeyi VE (basit ve dürüst)', async () => {
    // "ışık" and "gece" appear in reverse order; the page still matches.
    const result = await searchDocument(sourceOf(['ışık gece']), 'gece ışık');
    expect(result.hits).toHaveLength(2);
  });

  it('sayfalar artan sırada taranır ve tüm sayfalar dahildir (1 tabanlı)', async () => {
    const pages = ['yok', 'ışık', 'yok', 'ışık', 'yok', 'ışık'];
    const source = sourceOf(pages);
    const result = await searchDocument(source, 'isik');
    expect(result.hits.map((hit) => hit.page)).toEqual([2, 4, 6]);
    expect(source.calls).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('boş sorgu: isabet yok, hiçbir sayfa okunmaz', async () => {
    const source = sourceOf(['ışık']);
    const result = await searchDocument(source, '   ');
    expect(result).toMatchObject({ hits: [], truncated: false, terms: [] });
    expect(source.calls).toEqual([]);
  });

  it('özel karakterler sözdizimi hatası vermez, harfiyen aranır (c++, ", -, OR)', async () => {
    expect(await searchDocument(sourceOf(['c++ ve c#']), 'c++')).toMatchObject({
      hits: [{ quote: 'c++' }],
    });
    expect((await searchDocument(sourceOf(['alıntı "söz"']), '"')).hits).toHaveLength(2);
    expect((await searchDocument(sourceOf(['gözet-leme']), '-')).hits).toHaveLength(1);
    // `OR` is not an operator: as a plain substring it also finds "or" inside "word".
    const orResult = await searchDocument(sourceOf(['word or ward']), 'OR');
    expect(orResult.hits).toHaveLength(2);
    expect(orResult.hits.map((hit) => hit.quote)).toEqual(['or', 'or']);
  });

  it('treats regular-expression characters as literal text', async () => {
    const text = 'a.*b (c) [d] \\ e';
    expect((await searchDocument(sourceOf([text]), '.*')).hits.map((hit) => hit.quote)).toEqual([
      '.*',
    ]);
    // NEGATIVE CONTROL: `.` is a plain substring; it does not match every character like a regex.
    expect((await searchDocument(sourceOf(['abc']), '.')).hits).toEqual([]);
    const paren = await searchDocument(sourceOf(['a(b']), '(');
    expect(paren.hits.map((hit) => hit.quote)).toEqual(['(']);
    expect((await searchDocument(sourceOf(['a[b']), '[')).hits).toHaveLength(1);
    expect((await searchDocument(sourceOf(['a\\b']), '\\')).hits).toHaveLength(1);
    expect((await searchDocument(sourceOf(['a$b^c']), '$')).hits).toHaveLength(1);
  });

  it('500+ isabet tavanı: varsayılan 500, `truncated` doğru', async () => {
    const source = sourceOf(['a'.repeat(600)]);
    const capped = await searchDocument(source, 'a');
    expect(DEFAULT_MAX_HITS).toBe(500);
    expect(capped.hits).toHaveLength(500);
    expect(capped.truncated).toBe(true);

    const small = await searchDocument(source, 'a', { maxHits: 10 });
    expect(small.hits).toHaveLength(10);
    expect(small.truncated).toBe(true);

    const wide = await searchDocument(source, 'a', { maxHits: 1000 });
    expect(wide.hits).toHaveLength(600);
    expect(wide.truncated).toBe(false);
  });

  it('maxHits 0: isabet tutulmaz ama varlık bildirilir; geçersiz değer varsayılana döner', async () => {
    const source = sourceOf(['ışık']);
    expect(await searchDocument(source, 'isik', { maxHits: 0 })).toMatchObject({
      hits: [],
      truncated: true,
    });
    expect((await searchDocument(source, 'isik', { maxHits: Number.NaN })).hits).toHaveLength(1);
  });
});

describe('searchContext — sonuç satırı bağlamı', () => {
  const hitOf = (text: string, needle: string) => {
    const startChar = text.indexOf(needle);
    return { startChar, endChar: startChar + needle.length, quote: needle };
  };

  it('eşleşmenin önünü ve sonunu boşluksuz biçimde döndürür', () => {
    const text = 'Gece boyunca ışık yandı, sabah söndü.';
    const hit = hitOf(text, 'ışık');
    expect(searchContext(text, hit)).toEqual({
      before: 'Gece boyunca ',
      match: 'ışık',
      after: ' yandı, sabah söndü.',
      clippedStart: false,
      clippedEnd: false,
    });
  });

  it('uzun metinde kelime sınırında ~60 karakterlik pencere keser', () => {
    const text = `${'başlangıç '.repeat(20)}aranan kelime${' devam'.repeat(20)}`;
    const hit = hitOf(text, 'aranan');
    const context = searchContext(text, hit);
    expect(context.clippedStart).toBe(true);
    expect(context.clippedEnd).toBe(true);
    expect(context.match).toBe('aranan');
    expect(context.before.length).toBeLessThanOrEqual(26);
    expect(context.after.length).toBeLessThanOrEqual(40);
    expect(context.before.startsWith('başlangıç')).toBe(true);
    expect(context.after.startsWith(' kelime')).toBe(true);
  });

  it('katlanmış aramada özgün Türkçe metni ve eşleşmeyi korur', () => {
    const text = 'Sabah IŞIK, akşam ışık.';
    const result = searchPage(text, 1, ['isik']);
    expect(result).toHaveLength(2);
    expect(result[0]?.quote).toBe('IŞIK');
    expect(result[0]?.context).toMatchObject({
      match: 'IŞIK',
      before: 'Sabah ',
      after: ', akşam ışık.',
    });
  });

  it('sınır dışı ve NaN aralıkları güvenle kırpar', () => {
    const text = 'kısa metin';
    expect(
      searchContext(text, { startChar: Number.NaN, endChar: Number.NaN, quote: 'metin' }),
    ).toMatchObject({ match: 'metin', clippedStart: false, clippedEnd: false });
    expect(
      searchContext(text, { startChar: -5, endChar: 0, quote: '' }, { before: -1, after: -1 }),
    ).toMatchObject({ before: '', match: '', after: '', clippedStart: false, clippedEnd: true });
  });
});

describe('searchPage — saf sayfa araması', () => {
  it('terim yoksa, metin boşsa ya da terim metinden uzunsa isabet yok', () => {
    expect(searchPage('ışık', 1, [])).toEqual([]);
    expect(searchPage('', 1, ['isik'])).toEqual([]);
    expect(searchPage('ışık', 1, ['isikkk'])).toEqual([]);
  });

  it('katlanmış haritayı kullanır: birleşik işaretli metin doğru aralığı verir', () => {
    const text = 'éx'; // "éx" — NFD form
    const hits = searchPage(text, 1, ['ex']);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ startChar: 0, endChar: 3, quote: text });
  });

  // An empty term: `indexOf('', from)` does not advance; there must be no infinite loop.
  it('empty_or_whitespace_terms_return_empty_immediately', () => {
    expect(searchPage('abc', 1, [''])).toEqual([]);
    expect(searchPage('abc', 1, [' '])).toEqual([]);
    expect(searchPage('abc', 1, ['', '\t'])).toEqual([]);
  });
});
