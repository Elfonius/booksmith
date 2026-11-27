import { describe, expect, it } from 'vitest';

import { fold, foldWithMap } from './fold';

/**
 * The fold table — **exactly the same rows** as `TABLE` in the Rust `booksmith-core::fold` test.
 * The two twins count as matched only if they pass the same table.
 */
const TABLE: Array<[string, string]> = [
  ['IŞIK', 'isik'],
  ['ışık', 'isik'],
  ['İstanbul', 'istanbul'],
  ['Kâğıt', 'kagit'],
  ['ÇİÇEK', 'cicek'],
  ['ÖĞÜT', 'ogut'],
  ['Hikâye', 'hikaye'],
  ['é', 'e'],
  ['Iİıi', 'iiii'],
];

describe('fold', () => {
  it('Rust ile aynı tabloyu geçer', () => {
    for (const [input, expected] of TABLE) {
      expect(fold(input), `fold(${JSON.stringify(input)})`).toBe(expected);
    }
  });

  it('I + U+0307 düz i olur (Türkçe tuzağı)', () => {
    expect(fold('İ')).toBe('i');
    expect(fold('İstanbul')).toBe('istanbul');
  });

  it('boşlukları tekler ve kırpar (Unicode White_Space)', () => {
    expect(fold('  Işık \t\n  Şeker  ')).toBe('isik seker');
    expect(fold(' ışık ')).toBe('isik');
    expect(fold('\u0085ışık\u0085')).toBe('isik'); // Rust counts it, JS \s does not
    expect(fold('a﻿b')).toBe('a﻿b'); // Rust does not count whitespace, JS \s would
    expect(fold('')).toBe('');
    expect(fold('   ')).toBe('');
  });
});

describe('fold — Unicode boşluk ve işaret sınırları', () => {
  it('collapses every Unicode White_Space kind to one space', () => {
    expect(fold('a 　\u0085 b')).toBe('a b');
    expect(fold('　\t')).toBe('');
  });

  it('keeps zero-width space, which is not White_Space', () => {
    expect(fold('a​b')).toBe('a​b');
    expect(fold('​')).toBe('​');
  });

  it('drops a combining mark that has no base character', () => {
    expect(fold('́')).toBe('');
    expect(fold(' ́ ')).toBe('');
  });
});

describe('foldWithMap', () => {
  it('fold() ile aynı katlanmış metni verir', () => {
    for (const input of [
      '',
      'IŞIK',
      '  İstanbul  ',
      'Kâğıt üzerine ışık',
      'İ',
      'éx',
      'ẞ',
      '😀 x',
    ]) {
      expect(foldWithMap(input).folded, `fold(${JSON.stringify(input)})`).toBe(fold(input));
    }
  });

  it('katlanmış her birim özgün karaktere işaret eder (Rust map testiyle aynı)', () => {
    const { folded, map } = foldWithMap('  Işık   Şeker ');
    expect(folded).toBe('isik seker');
    expect(map).toEqual([2, 3, 4, 5, 6, 9, 10, 11, 12, 13]);
  });

  it('atılan birleşik işaretler haritada yer almaz', () => {
    const { folded, map } = foldWithMap('éx');
    expect(folded).toBe('ex');
    expect(map).toEqual([0, 2]);
  });

  it('map uzunluğu katlanmış metnin UTF-16 uzunluğuyla tutarlı', () => {
    for (const input of ['', 'IŞIK', 'İ', 'éx', 'ẞ', '😀 x', '  a  b  ']) {
      const { folded, map } = foldWithMap(input);
      expect(map.length, `map(${JSON.stringify(input)})`).toBe(folded.length);
      for (const at of map) {
        expect(Number.isInteger(at)).toBe(true);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(at).toBeLessThan(input.length);
      }
    }
  });

  it('map artan sırada ve özgün metnin sınırları içinde', () => {
    const { map } = foldWithMap('İstanbul̇ Kâğıt');
    for (let i = 1; i < map.length; i += 1) {
      expect(map[i]).toBeGreaterThanOrEqual(map[i - 1] ?? 0);
    }
  });

  it('tekleştirilen boşluk dizinin ilk karakterini gösterir', () => {
    const { folded, map } = foldWithMap('a   b');
    expect(folded).toBe('a b');
    expect(map[1]).toBe(1);
  });
});
