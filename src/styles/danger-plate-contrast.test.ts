/**
 * Settings > Apprentice "Delete" button's red text must be >= 4.5:1 over the plate fill.
 * `docs/design/tools/check-contrast.mjs` does not check the plate sprite; this test reads the plate's center pixel
 * (`label-c`, `label-hover-c`) and, in Minimal, the `.bs-btn` background (`surface-raised`, `state-hover`) and
 * measures the WCAG 2.x ratio with `--bs-color-danger`. The threshold is not loosened.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface PngLike {
  width: number;
  height: number;
  data: Uint8Array;
}
interface PngModule {
  PNG: { sync: { read(buffer: Uint8Array): PngLike } };
}

const root = process.cwd();
const pngjs = (await import('pngjs' as string)) as PngModule;
const css = readFileSync(resolve(root, 'docs/design/identity/tokens.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

const blocks: { selector: string; decls: Record<string, string> }[] = [];
for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const decls: Record<string, string> = {};
  for (const decl of (match[2] ?? '').split(';')) {
    const index = decl.indexOf(':');
    if (index < 0) continue;
    const key = decl.slice(0, index).trim();
    if (key.startsWith('--')) decls[key] = decl.slice(index + 1).trim();
  }
  blocks.push({ selector: (match[1] ?? '').trim(), decls });
}
const baseTokens = blocks.find((block) => block.selector === ':root')?.decls ?? {};

function token(theme: string, name: string): [number, number, number] {
  const themed = blocks.find((block) => block.selector.includes(`data-theme="${theme}"`))?.decls;
  const all = { ...baseTokens, ...themed };
  let value = all[name];
  for (let i = 0; i < 8 && value !== undefined; i += 1) {
    const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value);
    if (ref === null) break;
    value = all[ref[1] ?? ''];
  }
  if (value === undefined || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`${theme} ${name}: çözülemedi (${String(value)})`);
  }
  return [1, 3, 5].map((k) => parseInt(value.slice(k, k + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (c: number): number => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function centre(dir: string, name: string): [number, number, number] {
  const png = pngjs.PNG.sync.read(readFileSync(resolve(root, 'public/art', dir, `${name}.png`)));
  const i = (png.width * (png.height >> 1) + (png.width >> 1)) << 2;
  return [png.data[i] ?? 0, png.data[i + 1] ?? 0, png.data[i + 2] ?? 0];
}

describe('Sil düğmesi: kırmızı metin plaka dolgusu üstünde okunur (bug #56)', () => {
  const MIN = 4.5;
  for (const [theme, dir] of [
    ['smithy-day', 'day'],
    ['smithy-night', 'night'],
  ] as const) {
    for (const plate of ['label-c', 'label-hover-c']) {
      it(`${theme} / ${plate}: >= ${MIN}`, () => {
        expect(ratio(token(theme, '--bs-color-danger'), centre(dir, plate))).toBeGreaterThanOrEqual(
          MIN,
        );
      });
    }
  }
  for (const theme of ['minimal-light', 'minimal-dark']) {
    it(`${theme} / surface-raised: >= ${MIN}`, () => {
      expect(
        ratio(token(theme, '--bs-color-danger'), token(theme, '--bs-color-surface-raised')),
      ).toBeGreaterThanOrEqual(MIN);
    });
  }
});
