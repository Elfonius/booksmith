import { describe, expect, it } from 'vitest';

import {
  BOOK_RESULT_MAX,
  RECENT_MAX,
  parseRecent,
  pushRecent,
  queryTokens,
  rankCommands,
} from './search';
import type { PaletteCommand } from './types';

const noop = (): void => undefined;

function command(
  id: string,
  group: PaletteCommand['group'],
  label: string,
  extra: Partial<PaletteCommand> = {},
): PaletteCommand {
  return { id, group, label, run: noop, ...extra };
}

const COMMANDS: PaletteCommand[] = [
  command('book:1', 'books', 'Don Kişot', { detail: 'Cervantes', onlyWithQuery: true }),
  command('book:2', 'books', 'Işık Avcıları', { detail: 'Tuna Ay', onlyWithQuery: true }),
  command('book:3', 'books', 'ISPARTA Günlüğü', { onlyWithQuery: true }),
  command('go.library', 'go', 'Go to Library', { keywords: 'kutuphane kitaplik' }),
  command('go.settings', 'go', 'Go to Settings', { keywords: 'ayarlar' }),
  command('act.add-book', 'actions', 'Add a book', { keywords: 'kitap ekle' }),
  command('theme.smithy-night', 'appearance', 'Theme: Smithy · Night'),
];

const ids = (rows: ReturnType<typeof rankCommands>): string[] => rows.map((row) => row.command.id);

describe('rankCommands: Türkçe fold() araması', () => {
  it('kişot sorgusu Don Kişot kitabını bulur (aksan ve büyük/küçük harf farkı yok)', () => {
    expect(ids(rankCommands(COMMANDS, 'kişot'))).toEqual(['book:1']);
    expect(ids(rankCommands(COMMANDS, 'kisot'))).toEqual(['book:1']);
    expect(ids(rankCommands(COMMANDS, 'DON KİŞOT'))).toEqual(['book:1']);
  });

  it('İ/I tuzağı: isik -> Işık, ISPARTA <- ısparta', () => {
    expect(ids(rankCommands(COMMANDS, 'isik'))).toEqual(['book:2']);
    expect(ids(rankCommands(COMMANDS, 'ısparta'))).toEqual(['book:3']);
    expect(ids(rankCommands(COMMANDS, 'İSPARTA'))).toEqual(['book:3']);
  });

  it('yazar (ikincil metin) ve ek sözcükler (iki dil) aranır', () => {
    expect(ids(rankCommands(COMMANDS, 'cervantes'))).toEqual(['book:1']);
    expect(ids(rankCommands(COMMANDS, 'kutuphane'))).toEqual(['go.library']);
    expect(ids(rankCommands(COMMANDS, 'AYARLAR'))).toEqual(['go.settings']);
  });

  it('her sözcük eşleşmelidir (VE); eşleşmeyen sorgu boş döner', () => {
    expect(ids(rankCommands(COMMANDS, 'don xyz'))).toEqual([]);
    expect(ids(rankCommands(COMMANDS, 'add book'))).toEqual(['act.add-book']);
  });

  it('eşleşen aralıklar özgün etikete geri eşlenir (İ iki kod birimi değil, tek harf)', () => {
    const [row] = rankCommands(COMMANDS, 'kisot');
    expect(row?.marks).toEqual([[4, 9]]);
    expect('Don Kişot'.slice(4, 9)).toBe('Kişot');
  });

  it('sözcük başı eşleşmesi sözcük içi eşleşmenin önüne geçer', () => {
    const list = [
      command('a', 'go', 'Library tools'),
      command('b', 'go', 'Sublibrary'),
      command('c', 'go', 'Go to Library'),
    ];
    // "lib": a is word start (high), c is word start ("library" second word), b is inside a word.
    expect(ids(rankCommands(list, 'lib'))).toEqual(['a', 'c', 'b']);
  });

  it('kitap sonuçları sınırlıdır', () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      command(`book:${index}`, 'books', `Kitap ${index}`, { onlyWithQuery: true }),
    );
    expect(rankCommands(many, 'kitap').length).toBe(BOOK_RESULT_MAX);
  });

  it('queryTokens katlanmış ve boşlukları sıkıştırılmış sözcükler verir', () => {
    expect(queryTokens('  İŞÇİ   Kişot ')).toEqual(['isci', 'kisot']);
  });
});

describe('rankCommands: boş sorgu ve son kullanılanlar', () => {
  it('boş sorguda kitaplar listelenmez; gruplar sırayla gelir', () => {
    const rows = rankCommands(COMMANDS, '');
    expect(ids(rows)).toEqual(['go.library', 'go.settings', 'act.add-book', 'theme.smithy-night']);
    expect(rows.every((row) => row.marks.length === 0)).toBe(true);
  });

  it('son kullanılanlar en üstte ve ayrı grupta; tekrar yok; bilinmeyen kimlik atlanır', () => {
    const rows = rankCommands(COMMANDS, '', ['act.add-book', 'gone', 'book:1']);
    expect(rows.map((row) => `${row.group}:${row.command.id}`)).toEqual([
      'recent:act.add-book',
      'recent:book:1',
      'go:go.library',
      'go:go.settings',
      'appearance:theme.smithy-night',
    ]);
  });

  it('son kullanılan sayısı sınırlıdır', () => {
    const many = Array.from({ length: 9 }, (_, index) =>
      command(`c${index}`, 'actions', `C${index}`),
    );
    const rows = rankCommands(
      many,
      '',
      many.map((entry) => entry.id),
    );
    expect(rows.filter((row) => row.group === 'recent').length).toBe(RECENT_MAX);
  });
});

describe('son kullanılanlar kalıcılığı', () => {
  it('pushRecent en yeniyi başa alır, tekrarsız, en çok RECENT_MAX', () => {
    let recent: string[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) recent = pushRecent(recent, id);
    expect(recent).toEqual(['b', 'f', 'e', 'd', 'c']);
  });

  it('parseRecent bozuk değeri boş liste sayar', () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent('not json')).toEqual([]);
    expect(parseRecent('{"a":1}')).toEqual([]);
    expect(parseRecent('["x",3,"","y"]')).toEqual(['x', 'y']);
  });
});
