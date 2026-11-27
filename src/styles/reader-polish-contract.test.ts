/**
 * Reader polish contract: the edge-crop window, the selected-row marker of a search result, the region-note
 * menu icon. These are only CSS/asset bindings; behavior tests are in the relevant component files.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const readerCss = readFileSync(resolve(root, 'src/styles/reader.css'), 'utf8');
const readerArtCss = readFileSync(resolve(root, 'src/styles/reader-art.css'), 'utf8');

/** Body of the `selector { ... }` block (first match); empty string if none. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return '';
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

describe('PDF kenar kırpma penceresi (ADR-061)', () => {
  it('pencere görünmeyen kenarı keser ve tam sayfa kabını konumlar', () => {
    const frame = rule(readerCss, '.bs-page-crop');
    expect(frame).toContain('overflow: hidden');
    expect(frame).toContain('position: relative');
    expect(rule(readerCss, '.bs-page-crop > .bs-page')).toContain('position: absolute');
  });

  it('tek sayfa yüzeyi, sürekli sayfa kabı ve çift sayfa yuvasında doğrudan çocuk kuralları var', () => {
    expect(readerCss).toContain('.bs-rd-zoom-surface > .bs-page-crop');
    expect(readerCss).toContain('.bs-rd-continuous-page-host > .bs-page-crop');
    expect(readerCss).toContain('.bs-rd-spread-slot > .bs-page-crop');
  });

  it('sürekli kip katman çerçevesi fare olaylarını tutmaz (bölge düğmeleri kendi tutar)', () => {
    expect(rule(readerCss, '.bs-rd-crop-clip')).toContain('pointer-events: none');
    expect(rule(readerCss, '.bs-rd-crop-clip')).toContain('overflow: hidden');
    expect(rule(readerCss, '.bs-rd-crop-frame')).toContain('pointer-events: none');
  });
});

describe('arama sonucu: seçili satırda işaretli parça', () => {
  it('seçili satırda <mark> ters çizilir (zemin on-selected, metin state-selected)', () => {
    const body = rule(readerCss, ".bs-rd-result[aria-selected='true'] .bs-rd-result-snip mark");
    expect(body).toContain('background: var(--bs-color-on-selected)');
    expect(body).toContain('color: var(--bs-color-state-selected)');
  });

  it('seçili olmayan satırda sarı vurgu aynen durur', () => {
    const body = rule(readerCss, '.bs-rd-result-snip mark');
    expect(body).toContain('var(--bs-hl-yellow-solid)');
  });
});

describe('bölge notu menü simgesi', () => {
  it('Demirhane "Diğer" menüsündeki bölge satırı kendi simgesini kullanır, küçük resim simgesini değil', () => {
    const body = rule(
      readerCss,
      "html[data-style='smithy'] #bs-rd-more-menu .bs-menu-i[data-id='region']::before",
    );
    expect(body).toContain('var(--bs-art-icon-region)');
    expect(body).not.toContain('thumbs');
  });

  it("simge token'ı gündüz ve gece için tanımlı ve dosyalar public/art altında var", () => {
    expect(readerArtCss).toContain('@property --bs-art-icon-region');
    expect(readerArtCss).toContain('--bs-art-icon-region:url(/art/day/icon-region.png)');
    expect(readerArtCss).toContain('--bs-art-icon-region:url(/art/night/icon-region.png)');
    expect(existsSync(resolve(root, 'public/art/day/icon-region.png'))).toBe(true);
    expect(existsSync(resolve(root, 'public/art/night/icon-region.png'))).toBe(true);
  });
});

describe('PDF sonsuz masa (ADR-064)', () => {
  it('PDF sahnesi her görünüm kipinde okuma ölçüsüne sıkışmaz ve saydamdır', () => {
    const sheet = rule(
      readerCss,
      ".bs-rd[data-bs-table='1'] .bs-rd-sheet,\n.bs-rd[data-bs-layout='spread'] .bs-rd-sheet",
    );
    expect(sheet).toContain('max-width: none');
    expect(sheet).toContain('background: transparent');
    expect(sheet).toContain('box-shadow: none');
  });

  it('sürekli kipte kâğıt zemini kalkar, her sayfa masada gölge taşır', () => {
    expect(rule(readerCss, ".bs-rd[data-bs-table='1'] .bs-rd-continuous")).toContain(
      'background: transparent',
    );
    expect(rule(readerCss, ".bs-rd[data-bs-table='1'] .bs-rd-continuous-page")).toContain(
      'var(--bs-shadow-2)',
    );
  });

  it('Reader tablo işaretini yalnız PDF için yazar', () => {
    const reader = readFileSync(resolve(root, 'src/screens/Reader.tsx'), 'utf8');
    expect(reader).toContain("data-bs-table={engineKind === 'pdf' ? '1' : undefined}");
  });
});
