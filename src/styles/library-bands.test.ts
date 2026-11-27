/**
 * Library info band, tag and list contract.
 *
 * jsdom has no layout; so the rule text is read (source order = cascade order, same method as `library-layout.test.ts`).
 * Real pixel evidence: `pnpm matrix:real --views library,library-list,library-grid` and `pnpm shots:real` (exe).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string): string =>
  readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('src/styles/library.css');
const workshopCss = read('src/styles/workshop.css');

interface Rule {
  selectors: string[];
  decls: Record<string, string>;
}

/** Reads plain rules and `@media`/`@container` inner rules (flattened). */
function parseRules(source: string): Rule[] {
  const out: Rule[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '')
      .split(',')
      .map((selector) => selector.trim().replace(/\s+/g, ' '))
      .filter((selector) => selector !== '' && !selector.startsWith('@'));
    if (selectors.length === 0) continue;
    const decls: Record<string, string> = {};
    for (const declaration of (match[2] ?? '').split(';')) {
      const index = declaration.indexOf(':');
      if (index < 0) continue;
      const name = declaration.slice(0, index).trim();
      if (name !== '')
        decls[name] = declaration
          .slice(index + 1)
          .trim()
          .replace(/\s+/g, ' ');
    }
    out.push({ selectors, decls });
  }
  return out;
}

const rules = parseRules(css);
const workshopRules = parseRules(workshopCss);

function ruleFor(selector: string, from: Rule[] = rules): Record<string, string> | null {
  const hits = from.filter((rule) => rule.selectors.includes(selector));
  return hits.length === 0 ? null : (hits[hits.length - 1]?.decls ?? null);
}

/** The n inside `calc(var(--bs-px) * n)`. */
function art(value: string | undefined): number | null {
  const match = /^calc\(var\(--bs-px\) \* (\d+(?:\.\d+)?)\)$/.exec(String(value ?? '').trim());
  return match === null ? null : Number(match[1]);
}

describe('kayıp dosya künyesi (Q1): başlık + yalnız "Yeniden bağla"', () => {
  it('raf künyesinde yazar ve "Dosya bulunamadı" satırı gizlidir; bağlantı 92. piksele oturur', () => {
    const author = ruleFor(".bs-lib[data-mode='shelf'] .bs-bk[data-missing] .bs-bk-author");
    const miss = ruleFor(".bs-lib[data-mode='shelf'] .bs-bk[data-missing] .bs-bk-miss");
    expect(author?.display).toBe('none');
    expect(miss?.display).toBe('none');
    expect(art(ruleFor(".bs-lib[data-mode='shelf'] .bs-bk-relink")?.top)).toBe(92);
  });

  it('ızgara künyesinde son okuma/süre ve uyarı satırı gizlidir, bağlantıya yer ayrılır', () => {
    for (const part of ['.bs-bk-meta', '.bs-bk-miss']) {
      expect(ruleFor(`.bs-lib[data-mode='grid'] .bs-bk[data-missing] ${part}`)?.display).toBe(
        'none',
      );
    }
    expect(
      art(
        ruleFor(".bs-lib[data-mode='grid'] .bs-bk[data-missing] .bs-bk-plate")?.['padding-bottom'],
      ),
    ).toBeGreaterThanOrEqual(11);
    expect(
      art(
        ruleFor(
          ".bs-lib[data-mode='grid'][data-density='compact'] .bs-bk[data-missing] .bs-bk-plate",
        )?.['padding-bottom'],
      ),
    ).toBeGreaterThanOrEqual(11);
  });
});

describe('liste (Q3)', () => {
  it('ilerleme sütunu "%100" için yer taşır: 72 piksel, yüzde sağa yaslı sabit genişlik', () => {
    // The first rule is the full (7-column) layout; later ones are layouts that narrow with a container query (source order).
    // 72 art pixels is enough for '100%' (real exe matrix, library-list without clipping).
    const grid =
      rules.find((rule) => rule.selectors.includes('.bs-lib-listhead'))?.decls[
        'grid-template-columns'
      ] ?? '';
    const widths = [...grid.matchAll(/calc\(var\(--bs-px\) \* (\d+)\)/g)].map((m) => Number(m[1]));
    // 7 columns: cover, (1fr), format, type, progress, last read, duration.
    expect(widths).toEqual([14, 28, 34, 72, 48, 38]);
    const pct = ruleFor('.bs-bk-c-prog .bs-bk-pct');
    expect(pct?.['text-align']).toBe('right');
    expect(art(pct?.['min-width'])).toBeGreaterThanOrEqual(16);
    // Space to the left of the last-read column (the header row and rows from the same rule).
    const spaced = rules.find(
      (rule) => rule.selectors.includes('.bs-bk-c-last') && 'padding-left' in rule.decls,
    );
    expect(art(spaced?.decls['padding-left'])).toBeGreaterThanOrEqual(3);
    expect(spaced?.selectors).toContain('.bs-c-last');
  });

  it('Sade listede ilk sütun boş değildir: kapak mini kesiti gösterilir (background: none yok)', () => {
    const cover = ruleFor("html[data-style='minimal'] .bs-lib[data-mode='list'] .bs-bk-cover");
    expect(cover).not.toBeNull();
    expect(cover?.background).toBeUndefined();
    expect(art(cover?.width)).toBe(14);
    expect(art(cover?.height)).toBe(22);
    expect(cover?.['background-size']).toBeDefined();
  });
});

describe('Sade bilgi bandı (A2, Q3)', () => {
  it('"Kaldığın yerden" Sade\'de tek satırlık şerittir; not gizlidir', () => {
    const strip = ruleFor("html[data-style='minimal'] .bs-lib-home .bs-lib-resume");
    expect(strip?.display).toBe('flex');
    expect(ruleFor("html[data-style='minimal'] .bs-lib-home .bs-lr-note")?.display).toBe('none');
    expect(
      art(ruleFor("html[data-style='minimal'] .bs-lib-home .bs-lr-cover")?.height),
    ).toBeLessThanOrEqual(22);
  });

  it('Sade ipucu ve plaket şeridi üst çubuğa yapışmaz; düğmeleri alçaktır', () => {
    for (const [from, selector, button] of [
      [
        rules,
        "html[data-style='minimal'] .bs-lib-hint",
        "html[data-style='minimal'] .bs-lib-hint .bs-btn",
      ],
      [
        workshopRules,
        "html[data-style='minimal'] .bs-wk-today",
        "html[data-style='minimal'] .bs-wk-today .bs-btn",
      ],
    ] as const) {
      const margin = ruleFor(selector, from)?.margin ?? '';
      expect(margin.startsWith('calc(var(--bs-px) * 6)'), `${selector} üst boşluk`).toBe(true);
      expect(art(ruleFor(button, from)?.height)).toBeLessThanOrEqual(16);
    }
  });
});
