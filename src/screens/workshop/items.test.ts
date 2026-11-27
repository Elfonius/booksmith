import { describe, expect, it } from 'vitest';

import { en } from '../../i18n/en';
import { tr } from '../../i18n/tr';
import { greetingKey, spanKey } from './items';

describe('Atölye metin anahtarları (ADR-058)', () => {
  it('bilinmeyen selam/küme güvenli yedeğe düşer', () => {
    expect(greetingKey('nonsense')).toBe('wk.greet.welcome');
    expect(spanKey('nonsense')).toBe('wk.quote.months');
    expect(greetingKey('night')).toBe('wk.greet.night');
    expect(spanKey('year')).toBe('wk.quote.year');
  });

  it('beş selam iki dilde gerçek metindir; hitap yoktur', () => {
    for (const id of ['welcome', 'morning', 'afternoon', 'evening', 'night']) {
      const key = greetingKey(id);
      expect(en[key].length).toBeGreaterThan(5);
      expect(tr[key]).not.toBe(en[key]);
      expect(tr[key]).not.toMatch(/Usta/);
      expect(en[key]).not.toMatch(/Smith|Master|Striker|Journeyman|\{rank\}/);
      expect(tr[key]).not.toMatch(/\{rank\}/);
    }
  });

  it('unvan, eşya ve raf metinleri sözlükte yoktur (ADR-058)', () => {
    for (const dictionary of [en, tr] as Array<Record<string, string>>) {
      const stale = Object.keys(dictionary).filter((key) => /^wk\.(rank|item|shelf)\./.test(key));
      expect(stale).toEqual([]);
    }
  });
});
