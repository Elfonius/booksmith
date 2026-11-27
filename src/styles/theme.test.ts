import { describe, expect, it } from 'vitest';

import {
  APP_THEMES,
  READING_THEMES,
  isAppTheme,
  isReadingThemePreference,
  pxFor,
  resolveReadingTheme,
} from './theme';

describe('okuma teması çözümü', () => {
  it('dört uygulama teması beklenen okuma temasını verir (auto)', () => {
    const expected = {
      'smithy-night': 'lantern',
      'smithy-day': 'sepia',
      'minimal-dark': 'dark',
      'minimal-light': 'paper',
    } as const;
    for (const theme of APP_THEMES) {
      expect(resolveReadingTheme(theme, 'auto')).toBe(expected[theme]);
      expect(READING_THEMES).toContain(resolveReadingTheme(theme, 'auto'));
    }
  });

  it('açık okuma seçimi uygulama temasından bağımsızdır', () => {
    for (const theme of APP_THEMES) {
      for (const reading of READING_THEMES) {
        expect(resolveReadingTheme(theme, reading)).toBe(reading);
      }
    }
  });

  it('rejects empty, undefined and wrong-case values', () => {
    expect(isAppTheme('')).toBe(false);
    expect(isAppTheme(undefined)).toBe(false);
    expect(isAppTheme('SMITHY-DAY')).toBe(false);
    expect(isReadingThemePreference('')).toBe(false);
    expect(isReadingThemePreference(undefined)).toBe(false);
    expect(isReadingThemePreference('AUTO')).toBe(false);
  });

  it('öznitelik değerleri yalnız bilinen kümelerden kabul edilir', () => {
    expect(isAppTheme('smithy-day')).toBe(true);
    expect(isAppTheme('minimal-dark')).toBe(true);
    expect(isAppTheme('paper')).toBe(false);
    expect(isAppTheme(null)).toBe(false);
    expect(isReadingThemePreference('auto')).toBe(true);
    expect(isReadingThemePreference('lantern')).toBe(true);
    expect(isReadingThemePreference('light')).toBe(false);
  });
});

describe('sanat pikseli (--bs-px)', () => {
  it('round(2·dpr)/dpr tablosu: 1 / 1.25 / 1.5 / 2', () => {
    expect(pxFor(1)).toBe(2);
    expect(pxFor(1.25)).toBeCloseTo(2.4, 10);
    expect(pxFor(1.5)).toBe(2);
    expect(pxFor(2)).toBe(2);
  });

  it('geçersiz dpr 1 sayılır; en az 1 cihaz pikseli kuralı korunur', () => {
    expect(pxFor(0)).toBe(2);
    expect(pxFor(Number.NaN)).toBe(2);
    expect(pxFor(0.1)).toBe(10);
  });
});
