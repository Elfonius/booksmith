import { afterEach, describe, expect, it } from 'vitest';

import { en } from './en';
import { formatNumber, getLanguage, initLanguage, LANGUAGES, setLanguage, t } from './index';
import { tr } from './tr';

/** `{name}` placeholders (in order). */
function placeholders(value: string): string[] {
  return [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? '').sort();
}

const enKeys = Object.keys(en).sort();
const trKeys = Object.keys(tr).sort();

afterEach(() => {
  setLanguage('en');
});

describe('sözlük bütünlüğü', () => {
  it('EN ve TR anahtar kümeleri birebir eşit', () => {
    expect(trKeys).toEqual(enKeys);
  });

  it('hiçbir değer boş değil', () => {
    const empty = [
      ...Object.entries(en).filter(([, value]) => value.trim() === ''),
      ...Object.entries(tr).filter(([, value]) => value.trim() === ''),
    ];
    expect(empty).toEqual([]);
  });

  it('hiçbir değerde üç ASCII nokta yok: yarım bırakılan metin tek "…" karakteriyle yazılır (denetim Q5)', () => {
    const ascii = [...Object.entries(en), ...Object.entries(tr)].filter(([, value]) =>
      /[^.]\.\.\.(?!\.)/.test(value),
    );
    expect(ascii).toEqual([]);
  });

  it('Notlar, Yer imleri ve Defter arama kutusu yer tutucusu kısadır, tam ad aria-label anahtarındadır (denetim Q4)', () => {
    for (const area of ['notes', 'bookmarks', 'notebook'] as const) {
      for (const dict of [en, tr] as Array<Record<string, string>>) {
        const placeholder = dict[`${area}.search.placeholder`] ?? '';
        const label = dict[`${area}.search.label`] ?? '';
        expect(placeholder.length, area).toBeLessThanOrEqual(8);
        expect(label.length, area).toBeGreaterThan(placeholder.length);
      }
    }
  });

  it('her anahtarın yer tutucuları iki dilde aynı', () => {
    const mismatched: string[] = [];
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      const expected = placeholders(en[key]);
      const actual = placeholders(tr[key]);
      if (expected.join(',') !== actual.join(',')) mismatched.push(key);
    }
    expect(mismatched).toEqual([]);
  });
});

describe('parametre yerleştirme sınırları', () => {
  it('formats number parameters with Intl and selects the plural form', () => {
    expect(t('lib.count', { count: 1 })).toBe('1 book');
    expect(t('lib.count', { count: 1234 })).toBe('1,234 books');
    setLanguage('tr');
    expect(t('lib.count', { count: 1 })).toBe('1 kitap');
    expect(t('lib.count', { count: 1234 })).toBe('1.234 kitap');
    expect(t('lib.count.of', { shown: 1234, total: 5678 })).toBe('5.678 kitaptan 1.234');
  });

  it('leaves placeholders visible when the parameter is missing', () => {
    expect(t('lib.added')).toBe('{title} added to your library.');
    expect(t('lib.added', {})).toBe('{title} added to your library.');
    expect(t('lib.added', { other: 'x' })).toBe('{title} added to your library.');
    expect(t('lib.added', { title: 'Işık' })).toBe('Işık added to your library.');
  });

  it('ignores extra parameters and inserts replacement text literally', () => {
    expect(t('lib.added', { title: 'Işık', extra: 'x' })).toBe('Işık added to your library.');
    expect(t('lib.added', { title: '$& {title}' })).toBe('$& {title} added to your library.');
  });
});

describe('çeviri ve Intl', () => {
  it('EN varsayılan dilde parametreleri doldurur', () => {
    expect(t('reader.pageOf', { page: 3, pages: 10 })).toBe('3 / 10');
    expect(t('reader.searchResults', { index: 1, hits: 2 })).toBe('1 / 2 matches');
    expect(t('reader.noBookOpen')).toBe('No book is open');
  });

  it('TR diline geçince metin ve parametreler anında değişir', () => {
    setLanguage('tr');
    expect(t('reader.noBookOpen')).toBe('Açık kitap yok');
    expect(t('reader.pageOf', { page: 3, pages: 10 })).toBe('3 / 10');
    expect(t('reader.searchResults', { index: 1, hits: 2 })).toBe('1 / 2 eşleşme');
    expect(t('theme.smithy-night')).toBe('Demirhane · Gece');
  });

  it('sayı biçimi dile göre Intl kullanır', () => {
    expect(formatNumber(1234.5)).toBe('1,234.5');
    setLanguage('tr');
    expect(formatNumber(1234.5)).toBe('1.234,5');
  });
});

/**
 * Values that deliberately stay the same in TR and EN. Each entry carries a
 * justification; an untranslated string is not added here. If a new "same value"
 * match appears the test goes red and is triaged as translation debt.
 */
const UNTRANSLATED_ALLOWED = new Map<keyof typeof en, string>([
  ['brand.name', 'Marka adı; çevrilmez'],
  ['cirak.cite.book', 'Yalnız kitap adı ve konum yer tutucuları; metin yok'],
  ['cirak.memory.part.book', 'Yalnız kitap adı ve konum yer tutucuları; metin yok'],
  ['lang.en', 'Dil adı (endonim): İngilizce arayüzde de "English"'],
  ['lang.tr', 'Dil adı (endonim): her iki arayüzde de "Türkçe"'],
  ['lib.fmt.pdf', 'Format kısaltması'],
  ['lib.fmt.epub', 'Format kısaltması'],
  ['lib.fmt.cbz', 'Format kısaltması'],
  ['lib.fmt.cbr', 'Format kısaltması'],
  ['lib.fmt.docx', 'Format kısaltması'],
  ['lib.fmt.txt', 'Format kısaltması'],
  ['lib.fmt.md', 'Format kısaltması'],
  ['lib.kind.manga', 'Ödünç sözcük; Türkçede de "Manga"'],
  ['lib.kind1.manga', 'Ödünç sözcük; Türkçede de "Manga"'],
  ['lib.book.aria', 'Yalnız yer tutucu ve noktalama'],
  ['rd.page.total', 'Yalnız yer tutucu ve noktalama'],
  ['reader.pageOf', 'Yalnız yer tutucu ve noktalama'],
  ['reader.pagesOf', 'Yalnız yer tutucu ve noktalama'],
  ['reader.focus.summary', 'Yalnız yer tutucular ve ayraç (özet satırının biçimi)'],
  ['data.format.json', 'Format adı (JSON) iki dilde de aynı yazılır'],
  ['data.format.markdown', 'Format adı (Markdown) iki dilde de aynı yazılır'],
  ['echo.row.nopage', 'Yalnız kitap adı (yer tutucu); iki dilde de aynı yazılır'],
  ['rd.panel', 'Ödünç sözcük; Türkçede de "Panel"'],
  ['rd.k.bm.v', 'Tuş adı (B) çevrilmez'],
  ['rd.k.edge.v', 'Tuş adları (Home / End) çevrilmez'],
  ['rd.k.esc.v', 'Tuş adı (Esc) çevrilmez'],
  ['rd.k.fitp.v', 'Kısayol tuşları (Ctrl + 0) çevrilmez'],
  ['rd.k.fitw.v', 'Kısayol tuşları (Ctrl + 9) çevrilmez'],
  ['rd.k.help.v', 'Tuş adı (?) çevrilmez'],
  ['rd.k.note.v', 'Kısayol tuşları (Ctrl + N) çevrilmez'],
  ['rd.k.palette.v', 'Kısayol tuşları (Ctrl + K) çevrilmez'],
  ['pal.key.up', 'Ok simgesi çevrilmez'],
  ['pal.key.down', 'Ok simgesi çevrilmez'],
  ['pal.key.enter', 'Tuş adı (Enter) çevrilmez'],
  ['pal.key.esc', 'Tuş adı (Esc) çevrilmez'],
  ['rd.k.search.v', 'Kısayol tuşları (Ctrl + F) çevrilmez'],
  ['rd.k.zoom.v', 'Tuş adları (+ / −) çevrilmez'],
  ['rd.k.hist.v', 'Kısayol tuşları (Alt + ← · Alt + →) çevrilmez'],
  ['rd.k.toc.v', 'Tuş adı (T) çevrilmez'],
  ['rd.k.hl.v', 'Tuş aralığı (1 – 5) çevrilmez'],
  ['rd.k.notesel.v', 'Tuş adı (N) çevrilmez'],
  ['rd.k.full.v', 'Tuş adı (F11) çevrilmez'],
  [
    'settings.lang.ex.words',
    'Sıralama örneği: aynı dört kelime iki dilde de gösterilir (Intl sıralaması dile göre değişir)',
  ],
  ['settings.rt.sample', 'Okuma teması kartındaki örnek yazı ("Aa") çevrilmez'],
  ['typo.font.serif', 'Paketli yazı tipinin adı (Source Serif 4) çevrilmez'],
  ['typo.font.sans', 'Paketli yazı tipinin adı (Inter) çevrilmez'],
  ['typo.lines.normal', 'Ortak sözcük; Türkçede de "Normal"'],
  ['settings.cirak.family.anthropic', 'Sağlayıcı ailesi markası; çevrilmez'],
  ['settings.cirak.family.gemini', 'Sağlayıcı ailesi markası (Google Gemini); çevrilmez'],
  ['settings.about.art', 'Bölüm başlığı "Pixel art" iki dilde aynı yazılır'],
  ['settings.about.lic.ofl', 'Lisans kimliği; çevrilmez'],
  ['settings.about.name.serif', 'Yazı tipi adı; çevrilmez'],
  ['settings.about.notice.inter', 'Telif satırı; çevrilmez'],
  ['settings.about.notice.serif', 'Telif satırı; çevrilmez'],
  ['settings.about.notice.pixel', 'Telif satırı; çevrilmez'],
  ['settings.cirak.preset.openai', 'Sağlayıcı adı; çevrilmez'],
  ['settings.cirak.preset.opencodego', 'Sağlayıcı adı; çevrilmez'],
  ['ambient.glyph.play', 'Oynat simgesi (▶); iki dilde aynı'],
  ['ambient.glyph.pause', 'Duraklat simgesi (❚❚); iki dilde aynı'],
  ['settings.cirak.preset.ollama', 'Sağlayıcı adı; çevrilmez'],
  ['settings.cirak.preset.lmstudio', 'Sağlayıcı adı; çevrilmez'],
  ['settings.cirak.preset.anthropic', 'Sağlayıcı adı; çevrilmez'],
  ['settings.cirak.preset.gemini', 'Sağlayıcı adı; çevrilmez'],
  ['settings.cirak.preset.openrouter', 'Sağlayıcı adı ve sabit URL; çevrilmez'],
  ['settings.cirak.preset.deepseek', 'Sağlayıcı adı ve sabit URL; çevrilmez'],
  ['settings.cirak.provider.base.ph', 'URL yer tutucusu; çevrilmez'],
  ['settings.cirak.provider.model', 'Teknik alan adı; Türkçede de "Model"'],
]);

describe('çevrilmemiş değer taraması', () => {
  it('iki dilde aynı kalan değerler yalnız gerekçeli allowlist’tir', () => {
    const same = (Object.keys(en) as Array<keyof typeof en>)
      .filter((key) => en[key] === tr[key])
      .sort();
    expect(same).toEqual([...UNTRANSLATED_ALLOWED.keys()].sort());
  });
});

const PLURAL_SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
const PLURAL_KEY = new RegExp(`^(.*)\\.(${PLURAL_SUFFIXES.join('|')})$`);

/** The base of a plural key (`lib.count.one` → `lib.count`); otherwise null. */
function pluralBase(key: string): string | null {
  return PLURAL_KEY.exec(key)?.[1] ?? null;
}

describe('çoğul biçim bütünlüğü', () => {
  it('Intl.PluralRules kategorileri iki dilde de eksiksiz', () => {
    const dictionaries: Record<'en' | 'tr', Record<string, string>> = { en, tr };
    const bases = new Set<string>();
    const missing: string[] = [];

    for (const key of Object.keys(en)) {
      const base = pluralBase(key);
      if (base !== null) bases.add(base);
    }
    // So this test does not silently stay empty if no plural is used at all.
    expect(bases.size).toBeGreaterThan(0);

    for (const base of bases) {
      for (const language of ['en', 'tr'] as const) {
        const dictionary = dictionaries[language];
        if (!(base in dictionary)) missing.push(`${language}:${base} (taban yok)`);
        const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
        for (const category of categories) {
          const key = `${base}.${category}`;
          if (!(key in dictionary)) missing.push(`${language}:${key}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });
});

describe('varsayılan dil', () => {
  it('LANGUAGES sırası [en, tr] ve açılış dili en', () => {
    expect(LANGUAGES).toEqual(['en', 'tr']);
    // The Node test environment has no window/localStorage; initLanguage falls back to `en`.
    expect(initLanguage()).toBe('en');
    expect(getLanguage()).toBe('en');
  });
});

/**
 * Product sources (excluding the dictionary and test files) are loaded as raw text.
 * Since keys in label maps appear as quoted strings besides `t('...')`,
 * this scan also covers dynamic keys; usages with template
 * variables (`t(\`lib.kind1.${kind}\`)`) are matched as prefixes.
 */
const SOURCE_MODULES = import.meta.glob('/src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/**
 * There is no known dead key. A new unused key turns the test red;
 * the key must either be used or deleted from the dictionary.
 */
const KNOWN_UNUSED: ReadonlyArray<keyof typeof en> = [];

/**
 * A scan that resolves key usage in product sources. Since keys in label maps appear as
 * quoted strings besides `t('...')`, this scan also covers dynamic keys;
 * usages with template variables (`t(\`lib.kind1.${kind}\`)`) are matched as prefixes.
 */
function sourceUsage(): (key: string) => boolean {
  const quoted = new Set<string>();
  const templatePrefixes = new Set<string>();

  for (const [path, source] of Object.entries(SOURCE_MODULES)) {
    const normalized = path.replaceAll('\\', '/');
    if (normalized.includes('/i18n/') || /\.test\.tsx?$/.test(normalized)) continue;
    for (const match of source.matchAll(/(['"`])([^'"`\n]+)\1/g)) quoted.add(match[2] ?? '');
    // `t(\`lib.kind1.${kind}\`)` → `lib.kind1.`
    for (const match of source.matchAll(/`([^`$]*)\.\$\{/g)) {
      templatePrefixes.add(`${match[1] ?? ''}.`);
    }
  }

  const coveredByPrefix = (key: string): boolean =>
    [...templatePrefixes].some(
      (prefix) => key.startsWith(prefix) && !key.slice(prefix.length).includes('.'),
    );

  return (key: string): boolean => {
    if (quoted.has(key) || coveredByPrefix(key)) return true;
    const base = pluralBase(key);
    // Plural forms are produced in `t()` as `<base>.<category>`.
    return base !== null && (quoted.has(base) || coveredByPrefix(base));
  };
}

describe('kullanılmayan anahtar', () => {
  it('sözlükte yalnız bilinen ölü anahtarlar kullanılmıyor', () => {
    const isUsed = sourceUsage();
    const unused = (Object.keys(en) as Array<keyof typeof en>).filter((key) => !isUsed(key)).sort();

    expect(unused).toEqual([...KNOWN_UNUSED].sort());
  });
});

describe('ölü soon anahtarı', () => {
  // Red if a key named "soon" or saying "later slice"/"next stage" stays in the
  // dictionary and is used in no product source.
  // A used key (e.g. `lib.picker.soon`) is legitimate in this scan.
  const DEAD_SOON_PATTERN = /soon|later slice|next stage/i;

  it('no_unused_soon_keys', () => {
    const isUsed = sourceUsage();
    const dead = (Object.keys(en) as Array<keyof typeof en>)
      .filter(
        (key) =>
          DEAD_SOON_PATTERN.test(key) ||
          DEAD_SOON_PATTERN.test(en[key]) ||
          DEAD_SOON_PATTERN.test(tr[key]),
      )
      .filter((key) => !isUsed(key))
      .sort();

    expect(dead).toEqual([]);
  });
});

describe('boşluk denetimi', () => {
  it('değerlerin başında/sonunda boşluk yok; yalnız boşluklu değer de yok', () => {
    const padded = [
      ...Object.entries(en).filter(([, value]) => value !== value.trim()),
      ...Object.entries(tr).filter(([, value]) => value !== value.trim()),
    ];
    expect(padded).toEqual([]);
  });
});
