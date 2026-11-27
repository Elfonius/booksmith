import { describe, expect, it } from 'vitest';

import { SNIPPET_MAX_CHARS, resumeSnippet } from './resumeSnippet';

const PAGE =
  'Işık söndüğünde Marlow mektubu açmadı. Limanda fener yeniden yandı ve herkes sustu. ' +
  'Sabaha kadar kimse konuşmadı; yalnız dalgalar vardı. Ertesi gün mektup hâlâ masadaydı.';

describe('resumeSnippet (ADR-056)', () => {
  it('sayfanın başında ilk cümleyi döner', () => {
    expect(resumeSnippet(PAGE, 0)).toBe('Işık söndüğünde Marlow mektubu açmadı.');
  });

  it('okuma oranına yakın cümleyi seçer', () => {
    const middle = resumeSnippet(PAGE, 0.5);
    expect(middle).toBe('Sabaha kadar kimse konuşmadı; yalnız dalgalar vardı.');
    const end = resumeSnippet(PAGE, 1);
    expect(end).toBe('Ertesi gün mektup hâlâ masadaydı.');
  });

  it('Türkçe harfleri korur ve kapanış tırnağıyla biten cümleyi bütün alır', () => {
    const text =
      '“İğneyle kuyu kazmak ne demek, bilir misin?” diye sordu şişman adam. Sonra güldü.';
    expect(resumeSnippet(text, 0)).toBe('“İğneyle kuyu kazmak ne demek, bilir misin?”');
  });

  it('kısa cümleyi sonrakiyle birleştirir', () => {
    expect(
      resumeSnippet('Evet. Hayır. Belki de değil, dedi ve kapıyı usulca kapattı. Bitti.', 0),
    ).toBe('Evet. Hayır. Belki de değil, dedi ve kapıyı usulca kapattı.');
  });

  it('boşlukları tek aralığa indirir', () => {
    expect(resumeSnippet('  Işık\n\n  söndüğünde \t Marlow  mektubu açmadı.  ', 0)).toBe(
      'Işık söndüğünde Marlow mektubu açmadı.',
    );
  });

  it('uzun cümleyi kelime sınırında ≤ 160 karakterle keser', () => {
    const long = `${'kelime '.repeat(60)}bitti.`;
    const snippet = resumeSnippet(long, 0) ?? '';
    expect([...snippet].length).toBeLessThanOrEqual(SNIPPET_MAX_CHARS);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet.includes('kelim…')).toBe(false);
  });

  it('metin katmanı olmayan ya da harfsiz sayfada null döner', () => {
    expect(resumeSnippet('', 0)).toBeNull();
    expect(resumeSnippet('   \n  ', 0.5)).toBeNull();
    expect(resumeSnippet('12 — 13 — 14 • 15', 0)).toBeNull();
    expect(resumeSnippet('Sayfa 4', 0)).toBeNull();
  });

  it('geçersiz oranı 0..1 aralığına sıkıştırır', () => {
    expect(resumeSnippet(PAGE, Number.NaN)).toBe('Işık söndüğünde Marlow mektubu açmadı.');
    expect(resumeSnippet(PAGE, 9)).toBe('Ertesi gün mektup hâlâ masadaydı.');
    expect(resumeSnippet(PAGE, -3)).toBe('Işık söndüğünde Marlow mektubu açmadı.');
  });
});
