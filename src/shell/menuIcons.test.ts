/**
 * Menu icon family validator (12x12).
 *
 * Source: `docs/design/identity/art-v2/tools/menu-icons.mjs` (hand-written grids) ->
 * `build-menu-icons.mjs` -> `art-v2/{day,night}/menu-<name>.png` -> `pnpm sync:art` -> `public/art`.
 * Rules (same as the reader icons): 12x12, binary alpha, at most 12 colors (outline included), a single 1 pixel outline
 * (day `#290c04`, night `#1e0903`), the bounding-box center at most 1 pixel off the canvas center,
 * day/night differ ONLY in the outline, the generated PNG is byte-for-byte the same as the grid, the product copy is the same as the source.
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
  PNG: { sync: { read(buffer: Uint8Array): PngLike } };
}
interface IconsModule {
  NAMES: string[];
  OUTLINE: { day: string; night: string };
}
interface BuildModule {
  renderIcon(name: string, theme: 'day' | 'night'): Uint8Array;
}

const root = process.cwd();
const toolsUrl = (file: string): string =>
  pathToFileURL(resolve(root, 'docs/design/identity/art-v2/tools', file)).href;
const pngjs = (await import('pngjs' as string)) as PngModule;
const icons = (await import(toolsUrl('menu-icons.mjs'))) as IconsModule;
const build = (await import(toolsUrl('build-menu-icons.mjs'))) as BuildModule;

const THEMES = ['day', 'night'] as const;
const DIRS = [
  { label: 'art-v2', dir: resolve(root, 'docs/design/identity/art-v2') },
  { label: 'public/art', dir: resolve(root, 'public/art') },
] as const;
const MAX_COLORS = 12;
const EXPECTED = ['open', 'shelf', 'queue', 'folder', 'bin', 'info'].map((name) => `menu-${name}`);

interface Pixel {
  x: number;
  y: number;
  hex: string;
  alpha: number;
}

function decode(dir: string, theme: string, name: string): { png: PngLike; pixels: Pixel[] } {
  const png = pngjs.PNG.sync.read(readFileSync(resolve(dir, theme, `${name}.png`)));
  const pixels: Pixel[] = [];
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (png.width * y + x) << 2;
      const hex = [0, 1, 2]
        .map((k) => (png.data[i + k] ?? 0).toString(16).padStart(2, '0'))
        .join('');
      pixels.push({ x, y, hex, alpha: png.data[i + 3] ?? 0 });
    }
  }
  return { png, pixels };
}

describe('menü simgeleri (12x12)', () => {
  it('bildirilen küme: açık kitap, rafa ekle, sıra, klasör, çöp, bilgi', () => {
    expect(icons.NAMES).toEqual(EXPECTED);
  });

  for (const name of EXPECTED) {
    describe(name, () => {
      for (const theme of THEMES) {
        for (const { label, dir } of DIRS) {
          it(`${theme} / ${label}: ızgaradan üretilen PNG ile bayt bayt aynı`, () => {
            const expected = Buffer.from(build.renderIcon(name, theme));
            expect(readFileSync(resolve(dir, theme, `${name}.png`))).toEqual(expected);
          });
        }

        it(`${theme}: 12x12, ikili alfa, en çok ${MAX_COLORS} renk, tek anahat rengi`, () => {
          const { png, pixels } = decode(resolve(root, 'public/art'), theme, name);
          expect([png.width, png.height]).toEqual([12, 12]);
          const opaque = pixels.filter((pixel) => pixel.alpha > 0);
          for (const pixel of pixels) expect([0, 255]).toContain(pixel.alpha);
          expect(new Set(opaque.map((pixel) => pixel.hex)).size).toBeLessThanOrEqual(MAX_COLORS);
          // The outer boundary is always outline: the edge pixels of the visible box are in the outline color.
          const outline = icons.OUTLINE[theme];
          const minX = Math.min(...opaque.map((p) => p.x));
          const maxX = Math.max(...opaque.map((p) => p.x));
          const minY = Math.min(...opaque.map((p) => p.y));
          const maxY = Math.max(...opaque.map((p) => p.y));
          for (const pixel of opaque) {
            if (pixel.x === minX || pixel.x === maxX || pixel.y === minY || pixel.y === maxY) {
              expect(pixel.hex).toBe(outline);
            }
          }
          // The bounding-box center is at most 1 pixel off the canvas center.
          expect(Math.abs((minX + maxX) / 2 - 5.5)).toBeLessThanOrEqual(1);
          expect(Math.abs((minY + maxY) / 2 - 5.5)).toBeLessThanOrEqual(1);
        });
      }

      it('gündüz/gece farkı yalnız anahat', () => {
        const day = decode(resolve(root, 'public/art'), 'day', name).pixels;
        const night = decode(resolve(root, 'public/art'), 'night', name).pixels;
        let differing = 0;
        day.forEach((pixel, index) => {
          const other = night[index];
          expect(other?.alpha).toBe(pixel.alpha);
          if (pixel.alpha === 0 || other === undefined) return;
          if (pixel.hex !== other.hex) {
            differing += 1;
            expect([pixel.hex, other.hex]).toEqual([icons.OUTLINE.day, icons.OUTLINE.night]);
          }
        });
        expect(differing).toBeGreaterThan(0);
      });
    });
  }
});
