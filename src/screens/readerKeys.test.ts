import { describe, expect, it } from 'vitest';

import { READER_SHORTCUT_GROUPS, readerKeyAction, type KeyInput } from './readerKeys';

const BASE: KeyInput = {
  key: '',
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  defaultPrevented: false,
  targetTag: 'BODY',
  targetRole: null,
  targetEditable: false,
  searchOpen: false,
};

const key = (overrides: Partial<KeyInput>): KeyInput => ({ ...BASE, ...overrides });

describe('readerKeyAction (okuyucu klavye eşlemesi)', () => {
  it.each<[string, Partial<KeyInput>, ReturnType<typeof readerKeyAction>]>([
    ['ArrowRight → sonraki sayfa', { key: 'ArrowRight' }, 'next'],
    ['PageDown → sonraki sayfa', { key: 'PageDown' }, 'next'],
    ['Space → sonraki sayfa', { key: ' ' }, 'next'],
    ['ArrowLeft → önceki sayfa', { key: 'ArrowLeft' }, 'prev'],
    ['PageUp → önceki sayfa', { key: 'PageUp' }, 'prev'],
    ['Shift+Space → önceki sayfa', { key: ' ', shiftKey: true }, 'prev'],
    ['Home → ilk sayfa', { key: 'Home' }, 'first'],
    ['End → son sayfa', { key: 'End' }, 'last'],
    ['Ctrl+f → arama aç', { key: 'f', ctrlKey: true }, 'open-search'],
    ['Ctrl+F (büyük harf) → arama aç', { key: 'F', ctrlKey: true }, 'open-search'],
    ['Meta+f → arama aç', { key: 'f', metaKey: true }, 'open-search'],
    ['Ctrl+n → not aç', { key: 'n', ctrlKey: true }, 'open-note'],
    ['Meta+N → not aç', { key: 'N', metaKey: true }, 'open-note'],
    ['Ctrl+n metin alanında → yerel', { key: 'n', ctrlKey: true, targetTag: 'INPUT' }, null],
    ['B → yer imi aç/kapat', { key: 'b' }, 'toggle-bookmark'],
    ['Shift+B → yer imi aç/kapat', { key: 'B', shiftKey: true }, 'toggle-bookmark'],
    ['B metin alanında → harf yazılır', { key: 'b', targetTag: 'TEXTAREA' }, null],
    ['? → kısayol yardımı', { key: '?', shiftKey: true }, 'open-help'],
    ['? metin alanında → harf yazılır', { key: '?', shiftKey: true, targetTag: 'INPUT' }, null],
    [
      'Ctrl+f alan içinde de arama aç',
      { key: 'f', ctrlKey: true, targetTag: 'INPUT' },
      'open-search',
    ],
    [
      'Ctrl+f düğme üstünde de arama aç',
      { key: 'f', ctrlKey: true, targetTag: 'BUTTON' },
      'open-search',
    ],
    ['Escape arama açıkken → aramayı kapat', { key: 'Escape', searchOpen: true }, 'close-search'],
    [
      'Escape düğme üstündeyken arama açıksa → aramayı kapat',
      { key: 'Escape', searchOpen: true, targetTag: 'BUTTON' },
      'close-search',
    ],
    ['Escape arama kapalıyken → yok', { key: 'Escape', searchOpen: false }, null],
    [
      'Escape metin alanındayken → yok (alan kendi işini yapar)',
      { key: 'Escape', searchOpen: true, targetTag: 'INPUT' },
      null,
    ],
    ['defaultPrevented ArrowRight → yok', { key: 'ArrowRight', defaultPrevented: true }, null],
    ['defaultPrevented Ctrl+f → yok', { key: 'f', ctrlKey: true, defaultPrevented: true }, null],
    ['Space BUTTON üstünde → yerel tıklama', { key: ' ', targetTag: 'BUTTON' }, null],
    ['Space SELECT üstünde → yerel', { key: ' ', targetTag: 'SELECT' }, null],
    ['Space INPUT içinde → yerel', { key: ' ', targetTag: 'INPUT' }, null],
    ['Space TEXTAREA içinde → yerel', { key: ' ', targetTag: 'TEXTAREA' }, null],
    ['ArrowLeft düzenlenebilir alanda → yerel', { key: 'ArrowLeft', targetEditable: true }, null],
    ['Space radio üstünde → yerel', { key: ' ', targetRole: 'radio' }, null],
    ['Space menuitem üstünde → yerel', { key: ' ', targetRole: 'menuitem' }, null],
    ['Space option üstünde → yerel', { key: ' ', targetRole: 'option' }, null],
    ['ArrowRight slider üstünde → yerel', { key: 'ArrowRight', targetRole: 'slider' }, null],
    ['Space tab üstünde → yerel', { key: ' ', targetRole: 'tab' }, null],
    ['Home INPUT içinde → imleç (yerel)', { key: 'Home', targetTag: 'INPUT' }, null],
    ['End TEXTAREA içinde → imleç (yerel)', { key: 'End', targetTag: 'TEXTAREA' }, null],
    ['Shift+ArrowRight → metin seçimi (yerel)', { key: 'ArrowRight', shiftKey: true }, null],
    ['Shift+ArrowLeft → metin seçimi (yerel)', { key: 'ArrowLeft', shiftKey: true }, null],
    ['Shift+Home → seçim (yerel)', { key: 'Home', shiftKey: true }, null],
    ['Shift+End → seçim (yerel)', { key: 'End', shiftKey: true }, null],
    ['Alt+ArrowRight → geçmişte ileri', { key: 'ArrowRight', altKey: true }, 'history-forward'],
    ['Alt+ArrowLeft → geçmişte geri', { key: 'ArrowLeft', altKey: true }, 'history-back'],
    ['Alt+Shift+ArrowLeft → yok', { key: 'ArrowLeft', altKey: true, shiftKey: true }, null],
    ['Alt+Ctrl+ArrowLeft → yok', { key: 'ArrowLeft', altKey: true, ctrlKey: true }, null],
    [
      'Alt+ArrowLeft metin alanında → yerel',
      { key: 'ArrowLeft', altKey: true, targetTag: 'INPUT' },
      null,
    ],
    [
      'Alt+ArrowLeft düzenlenebilir alanda → yerel',
      { key: 'ArrowLeft', altKey: true, targetEditable: true },
      null,
    ],
    ['F11 → tam ekran', { key: 'F11' }, 'toggle-fullscreen'],
    [
      'F11 metin alanında da tam ekran (işlev tuşu)',
      { key: 'F11', targetTag: 'INPUT' },
      'toggle-fullscreen',
    ],
    ['Ctrl+F11 → yok', { key: 'F11', ctrlKey: true }, null],
    ['T → panel / İçindekiler', { key: 't' }, 'toggle-panel'],
    ['Shift+T (büyük T) → panel', { key: 'T', shiftKey: true }, 'toggle-panel'],
    ['T metin alanında → harf yazılır', { key: 't', targetTag: 'INPUT' }, null],
    ['T düzenlenebilir alanda → yerel', { key: 't', targetEditable: true }, null],
    ['Ctrl+T → yok', { key: 't', ctrlKey: true }, null],
    ['1 seçim yokken → yok', { key: '1' }, null],
    ['1 seçiliyken → sarı vurgu', { key: '1', hasSelection: true }, 'highlight-1'],
    ['2 seçiliyken → yeşil vurgu', { key: '2', hasSelection: true }, 'highlight-2'],
    ['3 seçiliyken → mavi vurgu', { key: '3', hasSelection: true }, 'highlight-3'],
    ['4 seçiliyken → pembe vurgu', { key: '4', hasSelection: true }, 'highlight-4'],
    ['5 seçiliyken → mor vurgu', { key: '5', hasSelection: true }, 'highlight-5'],
    ['6 seçiliyken → yok', { key: '6', hasSelection: true }, null],
    [
      '1 seçiliyken metin alanında → yok',
      { key: '1', hasSelection: true, targetTag: 'INPUT' },
      null,
    ],
    ['Ctrl+1 seçiliyken → yok', { key: '1', hasSelection: true, ctrlKey: true }, null],
    [
      '1 seçiliyken düğme odağında → yerel (spec: yalnız okuma yüzeyi)',
      { key: '1', hasSelection: true, targetTag: 'BUTTON' },
      null,
    ],
    [
      'N seçiliyken kaydırıcı odağında → yerel',
      { key: 'n', hasSelection: true, targetRole: 'slider' },
      null,
    ],
    ['N seçim yokken → yok (Ctrl+N sayfa notu)', { key: 'n' }, null],
    ['N seçiliyken → seçime not', { key: 'n', hasSelection: true }, 'open-note'],
    [
      'N seçiliyken metin alanında → yok',
      { key: 'n', hasSelection: true, targetTag: 'TEXTAREA' },
      null,
    ],
    ['Ctrl+ArrowRight → yok', { key: 'ArrowRight', ctrlKey: true }, null],
    ['Meta+ArrowLeft → yok', { key: 'ArrowLeft', metaKey: true }, null],
    ['Shift+Ctrl+F → yok', { key: 'f', ctrlKey: true, shiftKey: true }, null],
    ['Alt+Ctrl+F → yok', { key: 'f', ctrlKey: true, altKey: true }, null],
    ['Ctrl+0 → sayfaya sığdır', { key: '0', ctrlKey: true }, 'zoom-fit-page'],
    ['Meta+0 → sayfaya sığdır', { key: '0', metaKey: true }, 'zoom-fit-page'],
    ['Ctrl+9 → genişliğe sığdır', { key: '9', ctrlKey: true }, 'zoom-fit-width'],
    ['Meta+9 → genişliğe sığdır', { key: '9', metaKey: true }, 'zoom-fit-width'],
    ['Ctrl+= → yakınlaştır', { key: '=', ctrlKey: true }, 'zoom-in'],
    ['Meta+= → yakınlaştır', { key: '=', metaKey: true }, 'zoom-in'],
    ['Ctrl++ → yakınlaştır', { key: '+', ctrlKey: true }, 'zoom-in'],
    ['Ctrl+- → uzaklaştır', { key: '-', ctrlKey: true }, 'zoom-out'],
    ['Meta+- → uzaklaştır', { key: '-', metaKey: true }, 'zoom-out'],
    ['+ → yakınlaştır (Ctrl gerekmez)', { key: '+' }, 'zoom-in'],
    ['= → yakınlaştır (Ctrl gerekmez)', { key: '=' }, 'zoom-in'],
    ['- → uzaklaştır (Ctrl gerekmez)', { key: '-' }, 'zoom-out'],
    [
      'Ctrl+= alan içinde de yakınlaştırır',
      { key: '=', ctrlKey: true, targetTag: 'INPUT' },
      'zoom-in',
    ],
    ['- INPUT içinde → yerel (metne yazılır)', { key: '-', targetTag: 'INPUT' }, null],
    ['- düğme üstünde → yerel', { key: '-', targetTag: 'BUTTON' }, null],
    ['Ctrl+Shift+0 → zoom değil', { key: '0', ctrlKey: true, shiftKey: true }, null],
    ['Ctrl+Alt+0 → zoom değil', { key: '0', ctrlKey: true, altKey: true }, null],
    ['ArrowUp → yukarı kaydır', { key: 'ArrowUp' }, 'scroll-up'],
    ['ArrowDown → aşağı kaydır', { key: 'ArrowDown' }, 'scroll-down'],
    ['Shift+ArrowUp → metin seçimi (yerel)', { key: 'ArrowUp', shiftKey: true }, null],
    ['Shift+ArrowDown → metin seçimi (yerel)', { key: 'ArrowDown', shiftKey: true }, null],
    ['ArrowDown metin alanında → yerel', { key: 'ArrowDown', targetTag: 'INPUT' }, null],
    ['ArrowUp düğme üstünde → yerel', { key: 'ArrowUp', targetTag: 'BUTTON' }, null],
    ['harf tuşu → yok', { key: 'a' }, null],
  ])('%s', (_label, overrides, expected) => {
    expect(readerKeyAction(key(overrides))).toBe(expected);
  });
});

describe('tek tuş kısayolları kapalıyken (WCAG 2.1.4)', () => {
  it.each<[string, Partial<KeyInput>]>([
    ['B', { key: 'b' }],
    ['T', { key: 't' }],
    ['?', { key: '?', shiftKey: true }],
    ['+', { key: '+' }],
    ['-', { key: '-' }],
    ['1 seçiliyken', { key: '1', hasSelection: true }],
    ['N seçiliyken', { key: 'n', hasSelection: true }],
  ])('%s çalışmaz', (_label, overrides) => {
    expect(readerKeyAction(key({ ...overrides, singleKeys: false }))).toBeNull();
  });

  it.each<[string, Partial<KeyInput>, ReturnType<typeof readerKeyAction>]>([
    ['ok sayfa çevirir', { key: 'ArrowRight' }, 'next'],
    ['Boşluk sayfa çevirir', { key: ' ' }, 'next'],
    ['Ctrl+F arama', { key: 'f', ctrlKey: true }, 'open-search'],
    ['Ctrl+N not', { key: 'n', ctrlKey: true }, 'open-note'],
    ['Ctrl++ yakınlaştırma', { key: '=', ctrlKey: true }, 'zoom-in'],
    ['Alt+← geçmiş', { key: 'ArrowLeft', altKey: true }, 'history-back'],
    ['F11 tam ekran', { key: 'F11' }, 'toggle-fullscreen'],
  ])('%s çalışır', (_label, overrides, expected) => {
    expect(readerKeyAction(key({ ...overrides, singleKeys: false }))).toBe(expected);
  });
});

describe('READER_SHORTCUT_GROUPS (kısayol yardımı tablosu)', () => {
  it('has the five groups and real B / ? rows', () => {
    expect(READER_SHORTCUT_GROUPS.map((group) => group.id)).toEqual([
      'read',
      'zoom',
      'search',
      'mark',
      'win',
    ]);
    const rows = READER_SHORTCUT_GROUPS.flatMap((group) => group.rows);
    expect(rows.some((row) => row.keysKey === 'rd.k.bm.v')).toBe(true);
    expect(rows.some((row) => row.keysKey === 'rd.k.help.v')).toBe(true);
  });

  it('B and ? in the table match the key mapping', () => {
    expect(readerKeyAction(key({ key: 'b' }))).toBe('toggle-bookmark');
    expect(readerKeyAction(key({ key: '?', shiftKey: true }))).toBe('open-help');
  });

  it('every binding the table lists is produced by the real mapping (single source)', () => {
    for (const group of READER_SHORTCUT_GROUPS) {
      for (const row of group.rows) {
        for (const binding of row.bindings) {
          expect(readerKeyAction(key(binding.sample)), `${row.labelKey} ${binding.action}`).toBe(
            binding.action,
          );
        }
      }
    }
  });

  it('every action the mapping can produce is listed in the table (no hidden shortcut)', () => {
    const listed = new Set(
      READER_SHORTCUT_GROUPS.flatMap((group) =>
        group.rows.flatMap((row) => row.bindings.map((binding) => binding.action)),
      ),
    );
    const everyAction: NonNullable<ReturnType<typeof readerKeyAction>>[] = [
      'next',
      'prev',
      'scroll-up',
      'scroll-down',
      'first',
      'last',
      'open-search',
      'open-note',
      'toggle-bookmark',
      'open-help',
      'zoom-in',
      'zoom-out',
      'zoom-fit-page',
      'zoom-fit-width',
      'history-back',
      'history-forward',
      'toggle-fullscreen',
      'toggle-panel',
      'toggle-region',
      'highlight-1',
      'highlight-2',
      'highlight-3',
      'highlight-4',
      'highlight-5',
    ];
    for (const action of everyAction) expect(listed.has(action), action).toBe(true);
  });

  it('rows marked single stop working when single keys are off; the others keep working', () => {
    for (const group of READER_SHORTCUT_GROUPS) {
      for (const row of group.rows) {
        for (const binding of row.bindings) {
          const off = readerKeyAction(key({ ...binding.sample, singleKeys: false }));
          if (row.single) expect(off, `${row.labelKey} ${binding.action}`).toBeNull();
          else expect(off, `${row.labelKey} ${binding.action}`).toBe(binding.action);
        }
      }
    }
  });

  it('marks the scroll row so ↑/↓ never turns a page', () => {
    const scrollRow = READER_SHORTCUT_GROUPS.flatMap((group) => group.rows).find((row) =>
      row.bindings.some((binding) => binding.action === 'scroll-up'),
    );
    expect(scrollRow?.labelKey).toBe('personalize.wheel.scroll');
    expect(scrollRow?.keys).toEqual(['pal.key.up', 'pal.key.down']);
    expect(scrollRow?.bindings.map((binding) => binding.action)).toEqual([
      'scroll-up',
      'scroll-down',
    ]);
    // The page-turn row does not include ↑/↓: ↓ at the end of a page does not go to the next page.
    const pageRow = READER_SHORTCUT_GROUPS.flatMap((group) => group.rows).find(
      (row) => row.labelKey === 'rd.k.page',
    );
    expect(pageRow?.bindings.some((binding) => binding.sample.key === 'ArrowDown')).toBe(false);
  });

  it('marks the two selection rows so the dialog can hide them without text support', () => {
    const selectionRows = READER_SHORTCUT_GROUPS.flatMap((group) => group.rows).filter(
      (row) => row.needsSelection === true,
    );
    expect(selectionRows.map((row) => row.labelKey)).toEqual(['rd.k.hl', 'rd.k.notesel']);
  });

  it('marks the region row so the dialog can hide it without region notes (PDF, comics only)', () => {
    const regionRows = READER_SHORTCUT_GROUPS.flatMap((group) => group.rows).filter(
      (row) => row.needsRegion === true,
    );
    expect(regionRows.map((row) => row.labelKey)).toEqual(['rd.k.region']);
    expect(readerKeyAction(key({ key: 'R' }))).toBe('toggle-region');
    expect(readerKeyAction(key({ key: 'r', singleKeys: false }))).toBeNull();
    // In text input letters are typed, the tool does not open.
    expect(readerKeyAction(key({ key: 'r', targetTag: 'TEXTAREA' }))).toBeNull();
    expect(readerKeyAction(key({ key: 'r', ctrlKey: true }))).toBeNull();
  });
});
