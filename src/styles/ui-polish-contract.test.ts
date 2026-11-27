/**
 * UI polish contract: jsdom has no layout, so the rule text is read.
 *
 * - Minimal selected state: a soft tint alone does not distinguish (WCAG 1.4.11); `--bs-sel-wash` + marker bar are used in a single recipe on the chip,
 *   navigation, settings tab, collection row, dropdown option and reading cards.
 * - Minimal thin glyphs: the bookmark ribbon is not drawn at 0.6 opacity; the inner ring of the highlight drop is in the text secondary color.
 * - Library card tag: the grid tag fits its content (no fixed min-height) and stretches to the tallest tag in the row; in the shelf
 *   tag the author can be two lines if there is no progress; list columns switch to the plain layout at ~760/~608 css px.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string): string =>
  readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const shell = read('src/styles/shell.css');
const settings = read('src/styles/settings.css');
const reader = read('src/styles/reader.css');
const library = read('src/styles/library.css');
const notes = read('src/styles/notes.css');
const notebook = read('src/styles/notebook.css');
const ambient = read('src/styles/ambient.css');
const workshop = read('src/styles/workshop.css');

/** The `selector { ... }` body (first match); the test fails if not found. */
function block(source: string, selector: string): string {
  const at = source.indexOf(`${selector} {`);
  expect(at, `${selector} bulunamadı`).toBeGreaterThanOrEqual(0);
  return source.slice(at, source.indexOf('}', at));
}

/** Strips `@container` blocks (counting nested braces): the remaining text is unconditional rules. */
function withoutContainers(source: string): string {
  let rest = '';
  let i = 0;
  for (;;) {
    const at = source.indexOf('@container', i);
    if (at < 0) return rest + source.slice(i);
    rest += source.slice(i, at);
    let depth = 0;
    let j = at;
    do {
      if (source[j] === '{') depth += 1;
      else if (source[j] === '}') depth -= 1;
      j += 1;
    } while (j < source.length && depth > 0);
    i = j;
  }
}

describe('Sade seçili durum (RC4, WCAG 1.4.11)', () => {
  it('ortak yıkama ve işaret değişkenleri marker renginden türer', () => {
    const root = block(shell, "html[data-style='minimal']");
    expect(root).toContain(
      '--bs-sel-wash: color-mix(in srgb, var(--bs-color-marker) 26%, transparent)',
    );
    expect(root).toContain(
      '--bs-sel-bar-b: inset 0 calc(var(--bs-px) * -1) 0 var(--bs-color-marker)',
    );
    expect(root).toContain(
      '--bs-sel-bar-l: inset calc(var(--bs-px) * 1) 0 0 var(--bs-color-marker)',
    );
  });

  it.each([
    [shell, "html[data-style='minimal'] .bs-chip[aria-pressed='true']", '--bs-sel-bar-b'],
    [shell, "html[data-style='minimal'] .bs-nav[aria-current='page']", '--bs-sel-bar-l'],
    [shell, "html[data-style='minimal'] .bs-select-o[aria-selected='true']", '--bs-sel-bar-l'],
    [shell, "html[data-style='minimal'] .bs-menu-i[aria-checked='true']", '--bs-sel-bar-l'],
    [settings, "html[data-style='minimal'] .bs-se-tab[aria-selected='true']", '--bs-sel-bar-l'],
  ])('seçili bileşen yıkama + işaret taşır: %#', (source, selector, bar) => {
    const rule = block(source, selector);
    expect(rule).toContain('background: var(--bs-sel-wash)');
    expect(rule).toContain(`box-shadow: var(${bar})`);
  });

  it('okuma kartları ve tekerlek çipleri aynı yıkamayı alır', () => {
    const rule = block(
      reader,
      "html[data-style='minimal'] .bs-rd-look-card[aria-checked='true'],\nhtml[data-style='minimal'] .bs-rd-look-wheel .bs-chip[aria-checked='true']",
    );
    expect(rule).toContain('background: var(--bs-sel-wash)');
  });
});

describe('Sade ince glifler (RC6, WCAG 1.4.11)', () => {
  it('yer imi kurdelesi 0,6 opaklıkla çizilmez', () => {
    expect(block(reader, '.bs-rd-ribbon')).toContain('opacity: 0.85');
  });

  it('vurgu damlası Sade noktası iç halkayı metin renginde çizer', () => {
    const rule = block(reader, "html[data-style='minimal'] .bs-rd-hl-drop");
    expect(rule).toContain('inset 0 0 0 calc(var(--bs-border-width) * 2) var(--bs-color-text)');
  });
});

describe('Matris düzeltmeleri (2026-11-18, ikinci tur)', () => {
  it('yer imi kurdelesi okuma sayfasının rengini kullanır, uygulama temasınınkini değil (Sade açık + Koyu/Fener sayfa 1,8:1 idi)', () => {
    expect(block(reader, '.bs-rd-ribbon')).toContain('background: var(--bs-reader-muted)');
    const states = [
      ...reader.matchAll(
        /(?:^|\n)\.bs-rd-bmtab(?::hover|:focus-visible|\[aria-pressed='true'\]) \.bs-rd-ribbon[^{]*\{([^}]*)\}/g,
      ),
    ];
    expect(states.length).toBeGreaterThan(0);
    for (const state of states) {
      expect(state[1]).toContain('var(--bs-reader-link)');
      expect(state[1]).not.toContain('--bs-color-brass');
    }
  });

  it('arama açıkken (data-search) alt başlık ve kitap başlığı söner, alan daralır ve sağ grup etiketleri erken çekilir', () => {
    expect(block(reader, ".bs-rd-bar[data-search='1'] .bs-rd-t2")).toContain('display: none');
    expect(block(reader, ".bs-rd-bar[data-search='1'] .bs-rd-search-field")).toContain(
      'width: calc(var(--bs-px) * 80)',
    );
    expect(block(reader, ".bs-rd-bar[data-search='1'] .bs-rd-title")).toContain('display: none');
    // The title is not cut to "Sm…" at any width: the rule is unconditional, not inside any @container.
    expect(withoutContainers(reader)).toContain(".bs-rd-bar[data-search='1'] .bs-rd-title {");
    expect(reader).toContain(
      "@container (max-width: 1400px) {\n  .bs-rd-bar[data-search='1'] .bs-rd-g-r .bs-rd-tb-l",
    );
    const container1400 = /@container \(max-width: 1400px\) \{([\s\S]*?)\n\}/.exec(reader);
    expect(container1400?.[1] ?? '').not.toContain(".bs-rd-bar[data-search='1'] .bs-rd-title");
  });

  it('1100-1200 css px bandında alt başlık söner (Türkçe etiketler kısaltıyordu)', () => {
    expect(reader).toContain('@container (min-width: 1101px) and (max-width: 1200px)');
  });

  it('açılır liste satırı hover rengi row-hover (Sade Koyu state-hover yüzeyden 1/255 uzaktı)', () => {
    expect(block(shell, '.bs-select-o:hover')).toContain('background: var(--bs-color-row-hover)');
  });

  it('son kullanılan vurgu rengi halka dışarı taşmaz: işaret düğmenin zemini (kardeş damlalarla aynı boy)', () => {
    const rule = block(reader, "html[data-style='minimal'] .bs-rd-hl[aria-current='true']");
    expect(rule).toContain('background: var(--bs-color-state-selected)');
    expect(reader).not.toContain(
      "html[data-style='minimal'] .bs-rd-hl[aria-current='true'] .bs-rd-hl-drop",
    );
  });
});

describe('Dar pencerede taşma (%200)', () => {
  it('ses çubuğu satırı sarılır: durum metni plaket dışına taşmaz', () => {
    expect(block(ambient, '.bs-ws-sound-row')).toContain('flex-wrap: wrap');
    expect(block(ambient, '.bs-ws-status')).toContain('overflow-wrap: anywhere');
    // In Workshop the row is not `flex: none`: it must be able to shrink and wrap (at 200% "Off" overflowed the plaque).
    const row = block(workshop, "html[data-style='smithy'] .bs-wk .bs-ws-sound-row");
    expect(row).toContain('flex: 0 1 auto');
    expect(row).not.toContain('flex: none');
  });

  it('Demirhane "Devam et" şeridi dar pencerede etiket ve çubuğu bırakıp başlığı ve düğmeyi korur', () => {
    expect(library).toContain('@media (max-width: 47.5rem)');
    const rule = block(
      library,
      "html[data-style='smithy'] .bs-lib-home .bs-lr-body .bs-lib-card-h,\n  html[data-style='smithy'] .bs-lib-home .bs-lr-prog",
    );
    expect(rule).toContain('display: none');
  });
});

describe('Görünüm penceresi yüksekliği (portal)', () => {
  it('gövde max-height değeri okuyucu köküne bağlı değişken kullanmaz (portalda tanımsızdı: pencere 1.139 css px uzuyordu)', () => {
    const bodies = [...reader.matchAll(/(?:^|\n)\.bs-rd-lookbody \{([^}]*)\}/g)].map(
      (match) => match[1] ?? '',
    );
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.join('\n')).toContain('max-height: calc(100vh - calc(var(--bs-px) * 18))');
    expect(bodies.join('\n')).not.toContain('--bs-rd-bar-h');
    const pop = ".bs-pop.bs-rd-viewpop,\nhtml[data-style='minimal'] .bs-pop.bs-rd-viewpop";
    expect(block(reader, pop)).not.toContain('--bs-rd-bar-h');
  });
});

describe('Kütüphane kartı künyesi (RC1, RC5)', () => {
  it('Izgara künyesi içeriğe uyar: sabit min-height yok, satırın en yüksek künyesine uzar', () => {
    const plate = block(library, ".bs-lib[data-mode='grid'] .bs-bk-plate");
    expect(plate).not.toContain('min-height');
    expect(plate).toContain('flex: 1 1 auto');
    expect(block(library, ".bs-lib[data-mode='grid'] .bs-bk-link")).toContain('height: 100%');
    // The cover does not shrink: a `height: 100%` link + off-screen `content-visibility` would squeeze the cover and break the aspect ratio.
    expect(block(library, ".bs-lib[data-mode='grid'] .bs-bk-cover")).toContain('flex: none');
    expect(block(library, ".bs-lib[data-mode='grid'] .bs-bk-prog")).toContain('margin-top: auto');
  });

  it('Raf künyesi: başlık en çok 2 satır; ilerleme yoksa yazar 2 satıra kadar, varsa 1 satır', () => {
    expect(block(library, ".bs-lib[data-mode='shelf'] .bs-bk-title")).toContain(
      'max-height: calc(var(--bs-px) * 12)',
    );
    expect(block(library, ".bs-lib[data-mode='shelf'] .bs-bk-author")).toContain(
      'max-height: calc(var(--bs-px) * 6)',
    );
    const fresh = block(
      library,
      ".bs-lib[data-mode='shelf'] .bs-bk[data-state='new'] .bs-bk-author",
    );
    expect(fresh).toContain('-webkit-line-clamp: 2');
    expect(fresh).toContain('max-height: calc(var(--bs-px) * 12)');
  });

  it('Liste sütunları ~832 ve ~608 css px kırılma noktalarında sadeleşir; başlık hücreleri satırlarla aynı sınıfı taşır', () => {
    expect(library).toContain('@container bslibscroll (max-width: 52rem)');
    expect(library).toContain('@container bslibscroll (max-width: 38rem)');
    const tsx = readFileSync(resolve(process.cwd(), 'src/screens/Library.tsx'), 'utf8');
    for (const cls of ['bs-c-fmt', 'bs-c-type', 'bs-c-last', 'bs-c-time']) {
      expect(tsx, cls).toContain(`className="${cls}"`);
    }
  });

  it('Yer imleri grup başlığı dar sütunda kitap adını iki satıra sarar', () => {
    const title = block(notes, '.bs-bm-groups .bs-nt-gh-t');
    expect(title).toContain('-webkit-line-clamp: 2');
    expect(title).toContain('white-space: normal');
  });

  it('Defter boş durum ve günlük kasası dar (compact) düzende de tek sütundur (günlük sol sütuna sıkışmaz)', () => {
    const rule = block(
      notebook,
      ".bs-nb-body[data-empty],\nhtml[data-layout='compact'] .bs-nb-body[data-empty]",
    );
    expect(rule).toContain('grid-template-columns: minmax(0, 1fr)');
  });
});
