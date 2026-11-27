/**
 * Workshop sprite validator: the 12x12 "Forged" seal and the 16x16 "Workshop" sidebar icon.
 *
 * Source: `art-v2/tools/workshop-sprites.mjs` (seal grid) and `reader-icons.mjs` `I.workshop` ->
 * `build-workshop-sprites.mjs` / `build-reader-icons.mjs` -> `art-v2/{day,night}` -> `pnpm sync:art` -> `public/art`.
 * Rules (same as the reader icons): binary alpha, at most 12 colors (seal 5), single outline, day/night differ ONLY in
 * the outline, the generated PNG is byte-for-byte the same as the grid, the product copy is the same as the source, item sprites are ready art-v2 files.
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
interface SpritesModule {
  NAMES: string[];
  PROPS: string[];
  SIZE: number;
  OUTLINE: { day: string; night: string };
}
interface BuildModule {
  renderSprite(name: string, theme: 'day' | 'night'): Uint8Array;
}
interface IconBuildModule {
  renderIcon(name: string, theme: 'day' | 'night'): Uint8Array;
}

const root = process.cwd();
const toolsUrl = (file: string): string =>
  pathToFileURL(resolve(root, 'docs/design/identity/art-v2/tools', file)).href;
const pngjs = (await import('pngjs' as string)) as PngModule;
const sprites = (await import(toolsUrl('workshop-sprites.mjs'))) as SpritesModule;
const build = (await import(toolsUrl('build-workshop-sprites.mjs'))) as BuildModule;
const iconBuild = (await import(toolsUrl('build-reader-icons.mjs'))) as IconBuildModule;

const read = (relative: string): Buffer => readFileSync(resolve(root, relative));
const decode = (bytes: Buffer): PngLike => pngjs.PNG.sync.read(bytes);
const hex = (data: Uint8Array, i: number): string =>
  [0, 1, 2].map((k) => (data[i + k] ?? 0).toString(16).padStart(2, '0')).join('');

function colours(png: PngLike): Set<string> {
  const found = new Set<string>();
  for (let i = 0; i < png.data.length; i += 4)
    if ((png.data[i + 3] ?? 0) > 0) found.add(hex(png.data, i));
  return found;
}

describe('Atölye mühürü (12x12)', () => {
  it('her tema için ızgaradan üretilen PNG ile art-v2 ve public/art kopyası birebir', () => {
    for (const theme of ['day', 'night'] as const) {
      const expected = build.renderSprite('seal', theme);
      expect(read(`docs/design/identity/art-v2/${theme}/seal.png`)).toEqual(Buffer.from(expected));
      expect(read(`public/art/${theme}/seal.png`)).toEqual(Buffer.from(expected));
    }
  });

  it('12x12, ikili alfa, en çok 5 renk, gündüz/gece farkı yalnız anahat', () => {
    const day = decode(read('public/art/day/seal.png'));
    const night = decode(read('public/art/night/seal.png'));
    for (const png of [day, night]) {
      expect([png.width, png.height]).toEqual([12, 12]);
      for (let i = 3; i < png.data.length; i += 4) expect([0, 255]).toContain(png.data[i]);
      expect(colours(png).size).toBeLessThanOrEqual(5);
    }
    const outline = { day: sprites.OUTLINE.day, night: sprites.OUTLINE.night };
    let differing = 0;
    for (let i = 0; i < day.data.length; i += 4) {
      const a = hex(day.data, i);
      const b = hex(night.data, i);
      if ((day.data[i + 3] ?? 0) !== (night.data[i + 3] ?? 0)) throw new Error('alfa farklı');
      if ((day.data[i + 3] ?? 0) === 0) continue;
      if (a !== b) {
        differing += 1;
        expect([a, b]).toEqual([outline.day, outline.night]);
      }
    }
    expect(differing).toBeGreaterThan(0);
  });

  it('mühür ortalanmıştır (sınır kutusu merkezi tuval merkezinden en çok 1 piksel)', () => {
    const png = decode(read('public/art/day/seal.png'));
    let [minX, minY, maxX, maxY] = [99, 99, -1, -1];
    for (let y = 0; y < png.height; y += 1)
      for (let x = 0; x < png.width; x += 1)
        if ((png.data[(png.width * y + x) * 4 + 3] ?? 0) > 0) {
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
    expect(Math.abs((minX + maxX) / 2 - 5.5)).toBeLessThanOrEqual(1);
    expect(Math.abs((minY + maxY) / 2 - 5.5)).toBeLessThanOrEqual(1);
  });
});

describe('Atölye simgesi (16x16 örs)', () => {
  it('her tema için ızgaradan üretilen PNG ile kopyalar birebir; 16x16 ve en çok 12 renk', () => {
    for (const theme of ['day', 'night'] as const) {
      const expected = iconBuild.renderIcon('workshop', theme);
      expect(read(`docs/design/identity/art-v2/${theme}/icon-workshop.png`)).toEqual(
        Buffer.from(expected),
      );
      const copy = read(`public/art/${theme}/icon-workshop.png`);
      expect(copy).toEqual(Buffer.from(expected));
      const png = decode(copy);
      expect([png.width, png.height]).toEqual([16, 16]);
      expect(colours(png).size).toBeLessThanOrEqual(12);
    }
  });
});

describe('Atölye eşya sprite listesi', () => {
  it('PROPS listesindeki her dosya hazır art-v2 sprite ve ürün kopyasıyla aynı', () => {
    expect(sprites.PROPS).toHaveLength(10);
    for (const name of sprites.PROPS) {
      const source = read(`docs/design/identity/art-v2/common/props/${name}.png`);
      expect(read(`public/art/common/props/${name}.png`)).toEqual(source);
    }
  });
});
