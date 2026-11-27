/**
 * Text selection CSS contract test: translucent selection in the PDF text layer (the ink under it stays readable),
 * `color: inherit` on the TXT/EPUB/MD reading surface and a translucent `--bs-reader-selection` in all 5 reading themes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const tokensCss = readFileSync(resolve(root, 'docs/design/identity/tokens.css'), 'utf8');
const readerCss = readFileSync(resolve(root, 'src/styles/reader.css'), 'utf8');
const pdfTextLayerCss = readFileSync(resolve(root, 'src/readers/pdf/text-layer.css'), 'utf8');
const textCss = readFileSync(resolve(root, 'src/readers/text/text.css'), 'utf8');

function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return '';
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

const READING_THEMES = ['paper', 'sepia', 'dark', 'eink', 'lantern'] as const;

describe('metin seçimi CSS sözleşmesi', () => {
  it('tüm okuma temalarında --bs-reader-selection yarı saydamdır (alfa < 1)', () => {
    for (const theme of READING_THEMES) {
      const marker = `[data-reading-theme="${theme}"]`;
      const blockStart = tokensCss.indexOf(marker);
      expect(blockStart, `${theme} bloğu bulunamadı`).toBeGreaterThanOrEqual(0);
      const open = tokensCss.indexOf('{', blockStart);
      const close = tokensCss.indexOf('}', open);
      const body = tokensCss.slice(open + 1, close);
      const match = body.match(/--bs-reader-selection:\s*([^;]+);/);
      expect(match, `${theme} --bs-reader-selection bulunamadı`).not.toBeNull();
      const val = match?.[1]?.trim() ?? '';
      const alphaMatch = val.match(/^rgb\(\s*\d+\s+\d+\s+\d+\s*\/\s*(0?\.\d+)\s*\)$/);
      expect(alphaMatch, `${theme} seçim rengi yarı saydam değil: ${val}`).not.toBeNull();
      const alpha = Number(alphaMatch?.[1]);
      expect(alpha).toBeGreaterThan(0);
      expect(alpha).toBeLessThan(1);
    }
  });

  it('PDF metin katmanı seçimi --bs-reader-selection kullanır ve mürekkebi örtmez', () => {
    const body = rule(pdfTextLayerCss, '.bs-text-layer ::selection');
    expect(body).toContain('background: var(--bs-reader-selection)');
    expect(body).toContain('color: transparent');
  });

  it('TXT/EPUB/MD seçimi --bs-reader-selection ve color: inherit kullanır', () => {
    const readerSel = rule(readerCss, '.bs-rd-view ::selection');
    expect(readerSel).toContain('background: var(--bs-reader-selection)');
    expect(readerSel).toContain('color: inherit');

    const textSel = rule(textCss, '.bs-text-article ::selection');
    expect(textSel).toContain('background: var(--bs-reader-selection)');
    expect(textSel).toContain('color: inherit');
  });
});
