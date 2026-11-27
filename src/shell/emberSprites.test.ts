/**
 * Ember-grain sprite set validator (statistics heat map).
 *
 * Source: `docs/design/identity/art-v2/tools/ember-sprites.mjs` (hand-written grids) ->
 * `build-ember-sprites.mjs` -> `art-v2/{day,night}/ember-<4|6|8>.png` -> `pnpm sync:art` -> `public/art`.
 * Rules: strip = 7 frames x size (frame = size x size), binary alpha (no partial alpha), corners cut
 * (bead), at most 10 colors (6 coal tones + 4 forge ramp), no red/fire in resting coal,
 * the forge ramp (`A8330C/DE640B/F59A2C/FFE38A`) rises with level, the two frames of level 3-4
 * differ only in the spark pixel (slow glow), the day/night silhouette is the same, contrast between
 * consecutive levels >= 1.5 (average relative luminance, WCAG ratio) and the cell is distinguishable from the ember bed (surface).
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
interface EmberModule {
  SIZES: number[];
  FRAME_NAMES: string[];
  FRAME_COUNT: number;
  RAMP: Record<string, string>;
  frameGrid(size: number, name: string): string[];
}
interface BuildModule {
  renderStrip(size: number, theme: 'day' | 'night'): Uint8Array;
}

const root = process.cwd();
const toolsUrl = (file: string): string =>
  pathToFileURL(resolve(root, 'docs/design/identity/art-v2/tools', file)).href;
const pngjs = (await import('pngjs' as string)) as PngModule;
const ember = (await import(toolsUrl('ember-sprites.mjs'))) as EmberModule;
const build = (await import(toolsUrl('build-ember-sprites.mjs'))) as BuildModule;

const THEMES = ['day', 'night'] as const;
const DIRS = [
  { label: 'art-v2', dir: resolve(root, 'docs/design/identity/art-v2') },
  { label: 'public/art', dir: resolve(root, 'public/art') },
] as const;
const MAX_COLORS = 10;
/** Lowest contrast ratio between consecutive levels (acceptance: >= 1.5). */
const MIN_LEVEL_CONTRAST = 1.5;
/** Lowest ratio for a readable ember against the bed (surface) the cell sits on; resting coal is deliberately dim. */
const MIN_EMBER_VS_BED = 1.5;

/** Level -> frame names (3 and 4 are two frames). */
const LEVELS: readonly (readonly string[])[] = [['0'], ['1'], ['2'], ['3a', '3b'], ['4a', '4b']];

interface Pixel {
  x: number;
  y: number;
  hex: string;
  alpha: number;
}

function decode(dir: string, theme: string, size: number): { png: PngLike; pixels: Pixel[] } {
  const png = pngjs.PNG.sync.read(readFileSync(resolve(dir, theme, `ember-${size}.png`)));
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

function frameOf(pixels: Pixel[], size: number, frame: number): Pixel[] {
  return pixels.filter((pixel) => Math.floor(pixel.x / size) === frame && pixel.alpha === 255);
}

function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const v = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Average relative luminance of the opaque pixels of a set of frames. */
function meanLuminance(pixels: Pixel[]): number {
  return pixels.reduce((sum, pixel) => sum + luminance(pixel.hex), 0) / pixels.length;
}

/** The ground the cell sits on: plate fill (`label-c`) and ember bed (`surface-inset` token). */
function surfaces(theme: 'day' | 'night'): { plate: string; bed: string } {
  const plate = pngjs.PNG.sync.read(
    readFileSync(resolve(root, 'docs/design/identity/art-v2', theme, 'label-c.png')),
  );
  const first = [0, 1, 2].map((k) => (plate.data[k] ?? 0).toString(16).padStart(2, '0')).join('');
  const tokens = readFileSync(resolve(root, 'docs/design/identity/tokens.css'), 'utf8');
  const pal = (name: string): string => {
    const match = new RegExp(`--bs-pal-${name}:\\s*#([0-9A-Fa-f]{6})`).exec(tokens);
    if (match?.[1] === undefined) throw new Error(`palette token missing: ${name}`);
    return match[1].toLowerCase();
  };
  return { plate: first, bed: theme === 'day' ? pal('honey-5') : pal('soot-3') };
}

describe('ember sprite set (W3.2)', () => {
  it('lists three sizes and seven frames', () => {
    expect(ember.SIZES).toEqual([4, 6, 8]);
    expect(ember.FRAME_NAMES).toEqual(['0', '1', '2', '3a', '3b', '4a', '4b']);
  });

  for (const { label, dir } of DIRS) {
    for (const theme of THEMES) {
      for (const size of ember.SIZES) {
        describe(`${label} ${theme} ember-${size}`, () => {
          const { png, pixels } = decode(dir, theme, size);

          it('is a 7-frame horizontal strip of square frames', () => {
            expect(png.width).toBe(size * ember.FRAME_COUNT);
            expect(png.height).toBe(size);
          });

          it('has binary alpha only (no partial transparency)', () => {
            const partial = pixels.filter((pixel) => pixel.alpha !== 0 && pixel.alpha !== 255);
            expect(partial).toEqual([]);
          });

          it(`uses at most ${MAX_COLORS} colours`, () => {
            const colours = new Set(
              pixels.filter((pixel) => pixel.alpha === 255).map((p) => p.hex),
            );
            expect(colours.size).toBeLessThanOrEqual(MAX_COLORS);
          });

          it('cuts the corners of every frame (bead silhouette)', () => {
            // In 6 and 8 pixel frames all four corners are cut; in the 4x4 frame at least three (one corner holds a spark/outline).
            const need = size >= 6 ? 4 : 3;
            for (let frame = 0; frame < ember.FRAME_COUNT; frame += 1) {
              const open = (
                [
                  [0, 0],
                  [size - 1, 0],
                  [0, size - 1],
                  [size - 1, size - 1],
                ] as const
              ).filter(([cx, cy]) => {
                const pixel = pixels.find((p) => p.x === frame * size + cx && p.y === cy);
                return pixel?.alpha === 0;
              }).length;
              expect(open, `frame ${frame}`).toBeGreaterThanOrEqual(need);
            }
          });

          it('rests as coal: no ember ramp colour in frame 0', () => {
            const ramp = new Set(Object.values(ember.RAMP));
            expect(frameOf(pixels, size, 0).filter((p) => ramp.has(p.hex))).toEqual([]);
          });

          it('raises the brightest ramp colour with the level (1 -> 1, 2 -> 2, 3 -> 3, 4 -> 4)', () => {
            const rank = (frame: number): number => {
              const ramp = Object.entries(ember.RAMP);
              const found = frameOf(pixels, size, frame)
                .map((p) => ramp.findIndex(([, hex]) => hex === p.hex))
                .filter((index) => index >= 0);
              return found.length === 0 ? -1 : Math.max(...found);
            };
            // frame order: 0, 1, 2, 3a, 3b, 4a, 4b; 3b may touch 4 with a spark pixel
            expect([rank(0), rank(1), rank(2), rank(3), rank(5)]).toEqual([-1, 0, 1, 2, 3]);
            expect(rank(4)).toBeGreaterThanOrEqual(2);
            expect(rank(6)).toBe(3);
          });

          it('keeps the glow pair of levels 3 and 4 nearly identical (slow shimmer)', () => {
            const diff = (a: number, b: number): number => {
              const left = frameOf(pixels, size, a);
              const right = frameOf(pixels, size, b);
              return left.filter((p) => {
                const other = right.find((q) => q.x - b * size === p.x - a * size && q.y === p.y);
                return other?.hex !== p.hex;
              }).length;
            };
            expect(diff(3, 4)).toBeGreaterThan(0);
            expect(diff(3, 4)).toBeLessThanOrEqual(Math.ceil((size * size) / 8));
            expect(diff(5, 6)).toBeGreaterThan(0);
            expect(diff(5, 6)).toBeLessThanOrEqual(Math.ceil((size * size) / 8));
          });
        });
      }
    }
  }

  it('public/art copies are byte-identical to art-v2', () => {
    for (const theme of THEMES) {
      for (const size of ember.SIZES) {
        const a = readFileSync(resolve(DIRS[0].dir, theme, `ember-${size}.png`));
        const b = readFileSync(resolve(DIRS[1].dir, theme, `ember-${size}.png`));
        expect(Buffer.compare(a, b)).toBe(0);
      }
    }
  });

  it('PNGs equal the grid render (nothing hand-edited in the image)', () => {
    for (const theme of THEMES) {
      for (const size of ember.SIZES) {
        const onDisk = readFileSync(resolve(DIRS[0].dir, theme, `ember-${size}.png`));
        expect(Buffer.compare(onDisk, Buffer.from(build.renderStrip(size, theme)))).toBe(0);
      }
    }
  });

  it('every grid has the declared size', () => {
    for (const size of ember.SIZES) {
      for (const name of ember.FRAME_NAMES) {
        const rows = ember.frameGrid(size, name);
        expect(rows).toHaveLength(size);
        for (const row of rows) expect(row).toHaveLength(size);
      }
    }
  });

  it('day and night share the same silhouette (only colours differ)', () => {
    for (const size of ember.SIZES) {
      const day = decode(DIRS[0].dir, 'day', size).pixels.map((p) => p.alpha);
      const night = decode(DIRS[0].dir, 'night', size).pixels.map((p) => p.alpha);
      expect(day).toEqual(night);
    }
  });

  for (const theme of THEMES) {
    describe(`${theme} level separation`, () => {
      const { plate, bed } = surfaces(theme);
      for (const size of ember.SIZES) {
        const { pixels } = decode(DIRS[0].dir, theme, size);
        const levelMeans = LEVELS.map((frames) =>
          meanLuminance(
            frames.flatMap((name) => frameOf(pixels, size, ember.FRAME_NAMES.indexOf(name))),
          ),
        );

        it(`ember-${size}: consecutive levels differ by contrast >= ${MIN_LEVEL_CONTRAST}`, () => {
          for (let level = 1; level < levelMeans.length; level += 1) {
            const ratio = contrast(levelMeans[level] ?? 0, levelMeans[level - 1] ?? 0);
            expect(ratio, `level ${level - 1} -> ${level}`).toBeGreaterThanOrEqual(
              MIN_LEVEL_CONTRAST,
            );
          }
        });

        it(`ember-${size}: lit levels stand out from the plate and the bed (>= ${MIN_EMBER_VS_BED})`, () => {
          for (let level = 1; level < levelMeans.length; level += 1) {
            for (const surface of [plate, bed]) {
              expect(
                contrast(levelMeans[level] ?? 0, luminance(surface)),
                `level ${level} vs ${surface}`,
              ).toBeGreaterThanOrEqual(MIN_EMBER_VS_BED);
            }
          }
        });

        it(`ember-${size}: resting coal stays calm (above the bed, below level 1 glow)`, () => {
          const rest = levelMeans[0] ?? 0;
          expect(contrast(rest, luminance(bed))).toBeGreaterThan(1.05);
          expect(contrast(rest, luminance(bed))).toBeLessThan(
            contrast(levelMeans[1] ?? 0, luminance(bed)),
          );
        });
      }
    });
  }
});
