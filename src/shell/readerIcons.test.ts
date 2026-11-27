/**
 * Reader icon family validator.
 *
 * Source: `docs/design/identity/art-v2/tools/reader-icons.mjs` (hand-written 16×16 grids) ->
 * `build-reader-icons.mjs` -> `art-v2/{day,night}/icon-<name>.png` -> `pnpm sync:art` -> `public/art`.
 * Rule set (same bar as the sidebar): 16×16, binary alpha, at most 12 colors (outline included),
 * a single 1 pixel outline (day `#290c04`, night `#1e0903`: same as the existing `icon-*` twins), bounding-box
 * center at most 1 pixel off the canvas center, day/night differ ONLY in the outline.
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
const icons = (await import(toolsUrl('reader-icons.mjs'))) as IconsModule;
const build = (await import(toolsUrl('build-reader-icons.mjs'))) as BuildModule;

const THEMES = ['day', 'night'] as const;
const DIRS = [
  { label: 'art-v2', dir: resolve(root, 'docs/design/identity/art-v2') },
  { label: 'public/art', dir: resolve(root, 'public/art') },
] as const;
const MAX_COLORS = 12;

interface Pixel {
  x: number;
  y: number;
  hex: string;
  alpha: number;
}

function decode(dir: string, theme: string, name: string): { png: PngLike; pixels: Pixel[] } {
  const bytes = readFileSync(resolve(dir, theme, `icon-${name}.png`));
  const png = pngjs.PNG.sync.read(bytes);
  const pixels: Pixel[] = [];
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (png.width * y + x) << 2;
      const hex = [0, 1, 2]
        .map((c) => (png.data[i + c] ?? 0).toString(16).padStart(2, '0'))
        .join('');
      pixels.push({ x, y, hex, alpha: png.data[i + 3] ?? 0 });
    }
  }
  return { png, pixels };
}

function isOpaque(pixels: Pixel[], x: number, y: number): boolean {
  if (x < 0 || y < 0 || x > 15 || y > 15) return false;
  return (pixels[16 * y + x]?.alpha ?? 0) === 255;
}

describe('okuyucu simge ailesi (W1)', () => {
  it('lists_the_reader_icon_names_the_ui_uses', () => {
    // All the names used by the bar, panel tabs and the search bar are in the grid source.
    for (const name of [
      'arrowl',
      'arrowr',
      'x',
      'chevd',
      'panel',
      'aa',
      'markline',
      'thumbs',
      'toc',
      'pagenote',
      'quill',
      'marker',
      'spark',
      'more',
      'sound',
      'timer',
      'notebook',
      'zoomin',
      'zoomout',
      'language',
      'data',
    ]) {
      expect(icons.NAMES, name).toContain(name);
    }
    expect(icons.NAMES.length).toBeGreaterThanOrEqual(19);
  });

  for (const { label, dir } of DIRS) {
    for (const theme of THEMES) {
      describe(`${label} ${theme}`, () => {
        for (const name of icons.NAMES) {
          it(`${name}: 16x16, ikili alfa, <=12 renk, tek 1 px anahat, merkez +-1`, () => {
            const { png, pixels } = decode(dir, theme, name);
            expect([png.width, png.height]).toEqual([16, 16]);

            // binary alpha
            const partial = pixels.filter((p) => p.alpha !== 0 && p.alpha !== 255);
            expect(partial, 'kısmi alfa').toEqual([]);

            // color count (outline included)
            const colors = new Set(pixels.filter((p) => p.alpha === 255).map((p) => p.hex));
            expect(colors.size).toBeLessThanOrEqual(MAX_COLORS);
            expect(colors.size).toBeGreaterThanOrEqual(3);

            // outline: every opaque pixel touching transparent (or the canvas edge) is in the outline color
            const outline = icons.OUTLINE[theme];
            const edge = pixels.filter(
              (p) =>
                p.alpha === 255 &&
                [
                  [1, 0],
                  [-1, 0],
                  [0, 1],
                  [0, -1],
                ].some(([dx, dy]) => !isOpaque(pixels, p.x + (dx ?? 0), p.y + (dy ?? 0))),
            );
            expect(edge.length).toBeGreaterThan(0);
            expect(
              edge.filter((p) => p.hex !== outline).map((p) => `${p.x},${p.y}:${p.hex}`),
              'anahat rengi dışında kenar pikseli',
            ).toEqual([]);

            // bounding-box center
            const opaque = pixels.filter((p) => p.alpha === 255);
            const minX = Math.min(...opaque.map((p) => p.x));
            const maxX = Math.max(...opaque.map((p) => p.x));
            const minY = Math.min(...opaque.map((p) => p.y));
            const maxY = Math.max(...opaque.map((p) => p.y));
            expect(Math.abs((minX + maxX) / 2 - 7.5), 'yatay merkez').toBeLessThanOrEqual(1);
            expect(Math.abs((minY + maxY) / 2 - 7.5), 'dikey merkez').toBeLessThanOrEqual(1);
          });
        }
      });
    }
  }

  it('png_files_are_exactly_what_the_grid_source_renders', () => {
    // The source grid is the single truth: the PNG is not edited by hand (`build-reader-icons.mjs` regenerates it).
    for (const { dir } of DIRS) {
      for (const theme of THEMES) {
        for (const name of icons.NAMES) {
          const file = readFileSync(resolve(dir, theme, `icon-${name}.png`));
          expect(Buffer.compare(file, Buffer.from(build.renderIcon(name, theme))), name).toBe(0);
        }
      }
    }
  });

  it('day_and_night_differ_only_in_the_outline_colour', () => {
    for (const name of icons.NAMES) {
      const day = decode(DIRS[0].dir, 'day', name).pixels;
      const night = decode(DIRS[0].dir, 'night', name).pixels;
      day.forEach((pixel, index) => {
        const other = night[index];
        expect(other?.alpha, `${name} ${pixel.x},${pixel.y} alfa`).toBe(pixel.alpha);
        if (pixel.alpha === 0) return;
        if (pixel.hex === icons.OUTLINE.day) {
          expect(other?.hex, `${name} ${pixel.x},${pixel.y}`).toBe(icons.OUTLINE.night);
        } else {
          expect(other?.hex, `${name} ${pixel.x},${pixel.y}`).toBe(pixel.hex);
        }
      });
    }
  });

  it('bug43_toolbar_and_settings_icons_have_a_consistent_ink_weight', () => {
    // Reader bar and Settings tab icons must be the same weight. Minimum ink box
    // (outline included, on a 16x16 canvas): rivets 16x6 (three side by side), Aa 16x15, bookmarks/cabinet 16x16, bubbles 16x15.
    // `fullscreen` is from the sidebar family (outside `NAMES`): the Codex grid (`codex-grids.json`) produces its PNG.
    const MIN_INK: Record<string, [number, number]> = {
      more: [16, 6],
      aa: [16, 15],
      fullscreen: [16, 16],
      language: [16, 15],
      data: [16, 16],
    };
    for (const { dir } of DIRS) {
      for (const theme of THEMES) {
        for (const [name, [minW, minH]] of Object.entries(MIN_INK)) {
          const { png, pixels } = decode(dir, theme, name);
          expect([png.width, png.height], `${name} boyut`).toEqual([16, 16]);
          const opaque = pixels.filter((p) => p.alpha === 255);
          const w = Math.max(...opaque.map((p) => p.x)) - Math.min(...opaque.map((p) => p.x)) + 1;
          const h = Math.max(...opaque.map((p) => p.y)) - Math.min(...opaque.map((p) => p.y)) + 1;
          expect(w, `${name} ${theme} mürekkep genişliği`).toBeGreaterThanOrEqual(minW);
          expect(h, `${name} ${theme} mürekkep yüksekliği`).toBeGreaterThanOrEqual(minH);
          const colors = new Set(opaque.map((p) => p.hex));
          expect(colors.size, `${name} renk`).toBeLessThanOrEqual(MAX_COLORS);
          expect(
            pixels.filter((p) => p.alpha !== 0 && p.alpha !== 255),
            `${name} kısmi alfa`,
          ).toEqual([]);
        }
      }
    }
  });
});
