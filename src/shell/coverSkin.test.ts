/**
 * Cover skin validator: a 40x60 transparent leather layer (spine, brass corner guards, embossed
 * lines; no inner frame) overlays the Smithy covers.
 *
 * Source: `art-v2/tools/cover-skin.mjs` -> `build-cover-skin.mjs` -> `art-v2/{day,night}/cover-skin.png` -> `pnpm sync:art`
 * -> `public/art`. Rules (same as the reader/Workshop icons): binary alpha, at most 12 colors, day/night differ ONLY in
 * the outline, the PNG generated from the grid is byte-for-byte the same, the product copy is the same as the source. Also: center transparent, at least
 * 70% of the cover art stays visible, spine is 3 px dark leather + 1 px highlight. CSS contract: Smithy only, whole-multiple scale, badge/seal in
 * the skin's safe box.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

interface PngLike {
  width: number;
  height: number;
  data: Uint8Array;
}
interface PngModule {
  PNG: { sync: { read(buffer: Buffer): PngLike } };
}
interface SkinModule {
  NAMES: string[];
  WIDTH: number;
  HEIGHT: number;
  OUTLINE: { day: string; night: string };
  CLEAR: { x0: number; y0: number; x1: number; y1: number };
}
interface BuildModule {
  renderSprite(name: string, theme: 'day' | 'night'): Uint8Array;
}

const root = process.cwd();
const toolsUrl = (file: string): string =>
  pathToFileURL(resolve(root, 'docs/design/identity/art-v2/tools', file)).href;
const pngjs = (await import('pngjs' as string)) as PngModule;
const skin = (await import(toolsUrl('cover-skin.mjs'))) as SkinModule;
const build = (await import(toolsUrl('build-cover-skin.mjs'))) as BuildModule;

const read = (relative: string): Buffer => readFileSync(resolve(root, relative));
const decode = (bytes: Buffer): PngLike => pngjs.PNG.sync.read(bytes);
const hex = (data: Uint8Array, i: number): string =>
  [0, 1, 2].map((k) => (data[i + k] ?? 0).toString(16).padStart(2, '0')).join('');
const alphaAt = (png: PngLike, x: number, y: number): number =>
  png.data[(png.width * y + x) * 4 + 3] ?? 0;
const colourAt = (png: PngLike, x: number, y: number): string =>
  hex(png.data, (png.width * y + x) * 4);

function colours(png: PngLike): Set<string> {
  const found = new Set<string>();
  for (let i = 0; i < png.data.length; i += 4)
    if ((png.data[i + 3] ?? 0) > 0) found.add(hex(png.data, i));
  return found;
}

const day = decode(read('public/art/day/cover-skin.png'));
const night = decode(read('public/art/night/cover-skin.png'));

describe('Kapak cilt kaplaması (40x60)', () => {
  it('her tema için ızgaradan üretilen PNG ile art-v2 ve public/art kopyası birebir', () => {
    expect(skin.NAMES).toEqual(['cover-skin']);
    for (const theme of ['day', 'night'] as const) {
      const expected = build.renderSprite('cover-skin', theme);
      expect(read(`docs/design/identity/art-v2/${theme}/cover-skin.png`)).toEqual(
        Buffer.from(expected),
      );
      expect(read(`public/art/${theme}/cover-skin.png`)).toEqual(Buffer.from(expected));
    }
  });

  it('40x60, ikili alfa, en çok 12 renk, gündüz/gece farkı yalnız anahat', () => {
    for (const png of [day, night]) {
      expect([png.width, png.height]).toEqual([skin.WIDTH, skin.HEIGHT]);
      expect([skin.WIDTH, skin.HEIGHT]).toEqual([40, 60]);
      for (let i = 3; i < png.data.length; i += 4) expect([0, 255]).toContain(png.data[i]);
      expect(colours(png).size).toBeLessThanOrEqual(12);
    }
    let differing = 0;
    for (let i = 0; i < day.data.length; i += 4) {
      expect(day.data[i + 3]).toBe(night.data[i + 3]);
      if ((day.data[i + 3] ?? 0) === 0) continue;
      const a = hex(day.data, i);
      const b = hex(night.data, i);
      if (a !== b) {
        differing += 1;
        expect([a, b]).toEqual([skin.OUTLINE.day, skin.OUTLINE.night]);
      }
    }
    expect(differing).toBeGreaterThan(0);
  });

  it('merkez alan tamamen saydam ve kapak sanatının en az %70 kadarı görünür kalır', () => {
    const { x0, y0, x1, y1 } = skin.CLEAR;
    for (let y = y0; y <= y1; y += 1)
      for (let x = x0; x <= x1; x += 1) expect(alphaAt(day, x, y)).toBe(0);
    let opaque = 0;
    for (let y = 0; y < day.height; y += 1)
      for (let x = 0; x < day.width; x += 1) if (alphaAt(day, x, y) > 0) opaque += 1;
    expect(1 - opaque / (day.width * day.height)).toBeGreaterThanOrEqual(0.7);
  });

  it('omurga: sol 3 px koyu deri (anahat + 2 ton) ve 1 px parlak vurgu, köşe korumaları arasında tam boy', () => {
    for (let y = 3; y < day.height - 3; y += 1) {
      expect(colourAt(day, 0, y)).toBe(skin.OUTLINE.day);
      expect(colourAt(day, 1, y)).toBe('4e1c28');
      expect(colourAt(day, 2, y)).toBe('8c2a1e');
      expect(colourAt(day, 3, y)).toBe('b84a2a');
      expect(alphaAt(day, 4, y)).toBe(0);
    }
  });

  it('dört köşede 2x2 pirinç koruma (omurga köşeleri dahil)', () => {
    const brass = new Set(['7a4414', 'c0791f', 'f2b52f', 'fbde80']);
    for (const [gx, gy] of [
      [1, 1],
      [37, 1],
      [1, 57],
      [37, 57],
    ] as const)
      for (let dy = 0; dy < 2; dy += 1)
        for (let dx = 0; dx < 2; dx += 1)
          expect(brass.has(colourAt(day, gx + dx, gy + dy))).toBe(true);
  });

  it('üst ve alt kabartma çizgisi vardır; iç çerçeve yoktur (kapağın kendi çerçevesi çift çizgi olmasın)', () => {
    for (let x = 4; x < 37; x += 1) {
      expect(colourAt(day, x, 1)).toBe('b84a2a');
      expect(colourAt(day, x, 58)).toBe('4e1c28');
    }
    // The old inner frame (x6..35 / y5..54) was removed: not a single opaque pixel may remain on that ring.
    for (let x = 6; x <= 35; x += 1) {
      expect(alphaAt(day, x, 5)).toBe(0);
      expect(alphaAt(day, x, 54)).toBe(0);
    }
    for (let y = 5; y <= 54; y += 1) {
      expect(alphaAt(day, 6, y)).toBe(0);
      expect(alphaAt(day, 35, y)).toBe(0);
    }
  });
});

describe('Kapak cilt kaplaması CSS sözleşmesi', () => {
  const css = readFileSync(resolve(root, 'src/styles/library.css'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );
  const block = (selector: string): string => {
    const at = css.indexOf(selector);
    expect(at).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };

  it('yalnız Demirhane: ::before kapağın tamamını örter, tam kat ölçek, piksel görünümü', () => {
    const rule = block("html[data-style='smithy'] .bs-bk-cover::before");
    expect(rule).toContain('inset: 0');
    expect(rule).toContain('var(--bs-art-cover-skin)');
    expect(rule).toContain('100% 100%');
    expect(rule).toContain('image-rendering: pixelated');
    expect(rule).toContain('pointer-events: none');
    // Minimal gets no skin.
    expect(css).not.toMatch(/html\[data-style='minimal'\][^{]*bs-bk-cover::before/);
    // The cover box is 40x60 art pixels x --k: the skin scales by whole multiples in the same box.
    const cover = block('.bs-bk-cover {');
    expect(cover).toContain('calc(var(--bs-px) * 40 * var(--k))');
    expect(cover).toContain('calc(var(--bs-px) * 60 * var(--k))');
  });

  it('biçim rozeti ve mühür kaplamanın güvenli kutusuna oturur (köşe koruma/omurgayı örtmez)', () => {
    const kind = block("html[data-style='smithy'] .bs-lib[data-mode] .bs-bk-kind");
    const stamp = block("html[data-style='smithy'] .bs-lib[data-mode] .bs-bk-stamp");
    // badge 11 px: 6 from the right edge, 7 from the top art pixels (inside the skin's safe box x8..33 / y7..52); seal 12 px: left 8, bottom 8.
    expect(kind).toContain('right: calc(var(--bs-px) * 6 * var(--k))');
    expect(kind).toContain('top: calc(var(--bs-px) * 7 * var(--k))');
    expect(stamp).toContain('left: calc(var(--bs-px) * 8 * var(--k))');
    expect(stamp).toContain('bottom: calc(var(--bs-px) * 8 * var(--k))');
  });

  it('liste görünümü kaplamayı gizler (11x11 küçük kapak: 1 px çizgiler yok olurdu)', () => {
    const rule = block(".bs-lib[data-mode='list'] .bs-bk-cover::before");
    expect(rule).toContain('display: none');
  });
});
