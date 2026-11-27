// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TYPOGRAPHY,
  FONTS,
  LINE_SPACINGS,
  MARGINS,
  MEASURES,
  PRESETS,
  PRESET_NAMES,
  TYPOGRAPHY_SETTING_KEY,
  applyBookFont,
  applyTextLayout,
  bookFontFamily,
  layoutSignature,
  parseTypography,
  presetOf,
  serializeTypography,
  withField,
  withPreset,
} from './typography';

describe('typography', () => {
  it('Dengeli varsayılandır ve üç hazır ayar birbirinden farklıdır', () => {
    expect(DEFAULT_TYPOGRAPHY).toEqual({ preset: 'balanced', ...PRESETS.balanced });
    const signatures = PRESET_NAMES.map((name) => layoutSignature(PRESETS[name]));
    expect(new Set(signatures).size).toBe(3);
    // Three line spacings, three measures (55/66/80 characters), typeface: the book's own (default) + two bundled.
    expect(LINE_SPACINGS).toHaveLength(3);
    expect(MEASURES).toHaveLength(3);
    expect(FONTS).toEqual(['book', 'serif', 'sans']);
    // The publisher/document typeface is the default; app typefaces are optional.
    expect(DEFAULT_TYPOGRAPHY.font).toBe('book');
    expect(MARGINS).toHaveLength(3);
  });

  it('hazır ayar seçmek dört alanı birlikte yazar; tek alan değişince Özel olur', () => {
    const comfortable = withPreset('comfortable');
    expect(comfortable.preset).toBe('comfortable');
    expect(comfortable.lineSpacing).toBe('relaxed');
    const custom = withField(comfortable, 'font', 'sans');
    expect(custom.preset).toBe('custom');
    expect(custom.font).toBe('sans');
    expect(custom.lineSpacing).toBe('relaxed');
    // If a value becomes the same as a preset again its name comes back.
    expect(withField(custom, 'font', 'book').preset).toBe('comfortable');
    expect(withField(custom, 'font', 'serif').preset).toBe('custom');
    expect(presetOf(PRESETS.compact)).toBe('compact');
  });

  it('serileştirme tam beş alan yazar ve ayrıştırma onu aynen geri verir', () => {
    const custom = withField(withPreset('compact'), 'measure', 'narrow');
    const json = serializeTypography(custom);
    expect(Object.keys(JSON.parse(json) as object).sort()).toEqual([
      'font',
      'lineSpacing',
      'margin',
      'measure',
      'preset',
    ]);
    expect(parseTypography(json)).toEqual(custom);
    expect(TYPOGRAPHY_SETTING_KEY).toBe('reader.typography.layout');
  });

  it('eksik, bozuk ya da tanınmayan değer Dengeli olur; kısmi ayar uydurulmaz', () => {
    for (const bad of [
      undefined,
      null,
      '',
      'not json',
      '3',
      '[]',
      '{}',
      JSON.stringify({ lineSpacing: 'tight' }),
      JSON.stringify({ lineSpacing: 'huge', measure: 'wide', font: 'serif', margin: 'wide' }),
      JSON.stringify({ lineSpacing: 1.6, measure: 'wide', font: 'serif', margin: 'wide' }),
    ]) {
      expect(parseTypography(bad)).toEqual(DEFAULT_TYPOGRAPHY);
    }
    // If the saved preset name does not match the layout the layout wins.
    const lying = JSON.stringify({
      preset: 'comfortable',
      lineSpacing: 'tight',
      measure: 'wide',
      font: 'sans',
      margin: 'narrow',
    });
    expect(parseTypography(lying).preset).toBe('custom');
  });

  it('applyTextLayout yalnız dört veri özniteliği yazar (EPUB içeriğine CSS yok)', () => {
    const article = document.createElement('article');
    applyTextLayout(article, withPreset('comfortable'));
    expect(article.dataset.bsLines).toBe('relaxed');
    expect(article.dataset.bsMeasure).toBe('narrow');
    expect(article.dataset.bsFont).toBe('book');
    expect(article.dataset.bsMargin).toBe('wide');
    expect(article.getAttribute('style')).toBeNull();
    applyTextLayout(article, undefined);
    expect(article.dataset.bsLines).toBe('normal');
    expect(article.dataset.bsFont).toBe('book');
  });

  it('ADR-054 öncesi kayıtlı hazır ayar + serif, kitabın kendi yazı tipine yükselir; seçilmiş serif kalır', () => {
    const legacy = (preset: string, font: string): string =>
      JSON.stringify({
        preset,
        lineSpacing: preset === 'comfortable' ? 'relaxed' : 'normal',
        measure: preset === 'comfortable' ? 'narrow' : 'medium',
        font,
        margin: preset === 'comfortable' ? 'wide' : 'medium',
      });
    expect(parseTypography(legacy('balanced', 'serif'))).toEqual(DEFAULT_TYPOGRAPHY);
    expect(parseTypography(legacy('comfortable', 'serif')).preset).toBe('comfortable');
    expect(parseTypography(legacy('comfortable', 'serif')).font).toBe('book');
    // Custom save: the user chose the typeface manually.
    const chosen = parseTypography(legacy('custom', 'serif'));
    expect(chosen.font).toBe('serif');
    expect(chosen.preset).toBe('custom');
    // The Inter selection stays as it is.
    expect(parseTypography(legacy('balanced', 'sans')).font).toBe('sans');
    // The new save is a full round trip.
    expect(parseTypography(serializeTypography(DEFAULT_TYPOGRAPHY))).toEqual(DEFAULT_TYPOGRAPHY);
  });

  it('bookFontFamily yalnız güvenli yazı tipi adı kabul eder; applyBookFont CSSOM ile yazar', () => {
    expect(bookFontFamily('Calibri')).toBe('"Calibri"');
    expect(bookFontFamily(' Times New Roman ')).toBe('"Times New Roman"');
    expect(bookFontFamily('Segoe UI Semilight')).toBe('"Segoe UI Semilight"');
    for (const bad of [
      null,
      undefined,
      '',
      'Evil";}body{display:none',
      'url(x)',
      'A;B',
      'A\\B',
      'x'.repeat(65),
    ]) {
      expect(bookFontFamily(bad)).toBeNull();
    }
    const article = document.createElement('article');
    applyBookFont(article, 'Calibri');
    expect(article.dataset.bsBookFont).toBe('');
    expect(article.style.getPropertyValue('--bs-text-book-font')).toBe('"Calibri"');
    const plain = document.createElement('article');
    applyBookFont(plain, 'url(x)');
    expect(plain.hasAttribute('data-bs-book-font')).toBe(false);
    expect(plain.getAttribute('style')).toBeNull();
  });
});
