#!/usr/bin/env node
/**
 * welcome-frame.mjs — downscales the Codex welcome frame to a 408x280 art-pixel grid
 * and cuts it into 9-slice pieces (welcome-frame-{tl,t,tr,l,r,bl,b,br}.png).
 *
 * Usage:
 *   node docs/design/identity/art-v2/tools/welcome-frame.mjs --input <RAW.png> [--preview target/frame-preview]
 *
 * Input: a raw Codex PNG with 2 frames, NIGHT on top and DAY below (not committed to the repo).
 * Output: docs/design/identity/art-v2/{night,day}/welcome-frame-{tl,t,tr,l,r,bl,b,br}.png
 *   - Corners (tl,tr,bl,br): 28x28, inner 16x16 transparent (iron bracket + rivets + 12 px wooden arm).
 *   - Edges (t,b: 32x12; l,r: 12x32): cut from the middle wood, tileable without a seam.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ART_V2 = resolve(HERE, '..');
const SCENES = join(ART_V2, 'scenes');

const TARGET_W = 408;
const TARGET_H = 280;
const BORDER = 12;
const CORNER = 28;
const EDGE_TILE = 32;
const BG_LUM = 240;

function parseArgs(argv) {
  let input = null;
  let preview = null;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) input = argv[++i];
    else if (argv[i] === '--preview' && argv[i + 1]) preview = argv[++i];
  }
  if (!input) {
    console.error('Kullanım: node welcome-frame.mjs --input <HAM.png> [--preview <DIR>]');
    process.exit(1);
  }
  return { input, preview };
}

function isFg(png, x, y) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return false;
  const i = (y * png.width + x) * 4;
  const a = png.data[i + 3];
  if (a < 128) return false;
  const r = png.data[i];
  const g = png.data[i + 1];
  const b = png.data[i + 2];
  return r < BG_LUM || g < BG_LUM || b < BG_LUM;
}

function findBoxes(png, yStart, yEnd) {
  let x0 = png.width;
  let y0 = yEnd;
  let x1 = 0;
  let y1 = yStart;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < png.width; x++) {
      if (!isFg(png, x, y)) continue;
      if (x < x0) x0 = x;
      if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y + 1 > y1) y1 = y + 1;
    }
  }
  const cx = Math.floor((x0 + x1) / 2);
  const cy = Math.floor((y0 + y1) / 2);
  let ix0 = cx;
  while (ix0 > x0 && !isFg(png, ix0 - 1, cy)) ix0--;
  let ix1 = cx;
  while (ix1 < x1 && !isFg(png, ix1, cy)) ix1++;
  let iy0 = cy;
  while (iy0 > y0 && !isFg(png, cx, iy0 - 1)) iy0--;
  let iy1 = cy;
  while (iy1 < y1 && !isFg(png, cx, iy1)) iy1++;
  return { outer: { x0, y0, x1, y1 }, inner: { x0: ix0, y0: iy0, x1: ix1, y1: iy1 } };
}

function toLab(r, g, b) {
  const f = (c) => {
    const v = c / 255;
    return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92;
  };
  const R = f(r);
  const G = f(g);
  const B = f(b);
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const g3 = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = g3(X);
  const fy = g3(Y);
  const fz = g3(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function extractPalette(paths) {
  const seen = new Map();
  for (const p of paths) {
    const png = PNG.sync.read(readFileSync(p));
    for (let i = 0; i < png.data.length; i += 4) {
      if (png.data[i + 3] < 200) continue;
      const r = png.data[i];
      const g = png.data[i + 1];
      const b = png.data[i + 2];
      const key = (r << 16) | (g << 8) | b;
      if (!seen.has(key)) seen.set(key, { rgb: [r, g, b], lab: toLab(r, g, b) });
    }
  }
  return [...seen.values()];
}

function nearestPalette(rgb, palette) {
  const lab = toLab(rgb[0], rgb[1], rgb[2]);
  let best = palette[0].rgb;
  let bestD = Infinity;
  for (const entry of palette) {
    const dl = lab[0] - entry.lab[0];
    const da = lab[1] - entry.lab[1];
    const db = lab[2] - entry.lab[2];
    const d = dl * dl + da * da + db * db;
    if (d < bestD) {
      bestD = d;
      best = entry.rgb;
    }
  }
  return best;
}

function medianSample(png, sx, sy, radius = 1) {
  const rs = [];
  const gs = [];
  const bs = [];
  const xMin = Math.max(0, Math.floor(sx) - radius);
  const xMax = Math.min(png.width - 1, Math.floor(sx) + radius);
  const yMin = Math.max(0, Math.floor(sy) - radius);
  const yMax = Math.min(png.height - 1, Math.floor(sy) + radius);
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (!isFg(png, x, y)) continue;
      const i = (y * png.width + x) * 4;
      rs.push(png.data[i]);
      gs.push(png.data[i + 1]);
      bs.push(png.data[i + 2]);
    }
  }
  if (rs.length === 0) return null;
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const m = rs.length >> 1;
  return [rs[m], gs[m], bs[m]];
}

function reduceFrame(png, boxes, palette) {
  const out = new PNG({ width: TARGET_W, height: TARGET_H });
  const { outer, inner } = boxes;
  const thickT = inner.y0 - outer.y0;
  const thickB = outer.y1 - inner.y1;
  const thickL = inner.x0 - outer.x0;
  const thickR = outer.x1 - inner.x1;

  for (let y = 0; y < TARGET_H; y++) {
    for (let x = 0; x < TARGET_W; x++) {
      const inHole = x >= BORDER && x < TARGET_W - BORDER && y >= BORDER && y < TARGET_H - BORDER;
      if (inHole) continue;

      let sx;
      let sy;
      if (x < BORDER) {
        sx = outer.x0 + ((x + 0.5) / BORDER) * thickL;
      } else if (x >= TARGET_W - BORDER) {
        sx = inner.x1 + ((x - (TARGET_W - BORDER) + 0.5) / BORDER) * thickR;
      } else {
        sx = inner.x0 + ((x - BORDER + 0.5) / (TARGET_W - 2 * BORDER)) * (inner.x1 - inner.x0);
      }

      if (y < BORDER) {
        sy = outer.y0 + ((y + 0.5) / BORDER) * thickT;
      } else if (y >= TARGET_H - BORDER) {
        sy = inner.y1 + ((y - (TARGET_H - BORDER) + 0.5) / BORDER) * thickB;
      } else {
        sy = inner.y0 + ((y - BORDER + 0.5) / (TARGET_H - 2 * BORDER)) * (inner.y1 - inner.y0);
      }

      const rgb = medianSample(png, sx, sy, 1);
      if (!rgb) continue;
      const q = nearestPalette(rgb, palette);
      const idx = (y * TARGET_W + x) * 4;
      out.data[idx] = q[0];
      out.data[idx + 1] = q[1];
      out.data[idx + 2] = q[2];
      out.data[idx + 3] = 255;
    }
  }
  return out;
}

function cropPng(src, x0, y0, w, h) {
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y0 + y) * src.width + (x0 + x)) * 4;
      const di = (y * w + x) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

/** Takes a half-tile from the middle region and mirrors it for a seamless horizontal/vertical repeat (16+16 = 32 px). */
function mirrorTileH(src, xStart, yStart, w, h) {
  const half = w / 2;
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < half; x++) {
      const si = ((yStart + y) * src.width + (xStart + x)) * 4;
      for (const tx of [x, w - 1 - x]) {
        const di = (y * w + tx) * 4;
        out.data[di] = src.data[si];
        out.data[di + 1] = src.data[si + 1];
        out.data[di + 2] = src.data[si + 2];
        out.data[di + 3] = src.data[si + 3];
      }
    }
  }
  return out;
}

function mirrorTileV(src, xStart, yStart, w, h) {
  const half = h / 2;
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < half; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((yStart + y) * src.width + (xStart + x)) * 4;
      for (const ty of [y, h - 1 - y]) {
        const di = (ty * w + x) * 4;
        out.data[di] = src.data[si];
        out.data[di + 1] = src.data[si + 1];
        out.data[di + 2] = src.data[si + 2];
        out.data[di + 3] = src.data[si + 3];
      }
    }
  }
  return out;
}

function writePng(path, png) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG.sync.write(png));
}

function compositePreview(frame, scenePath, scale) {
  const scene = PNG.sync.read(readFileSync(scenePath));
  const out = new PNG({ width: TARGET_W * scale, height: TARGET_H * scale });
  for (let y = 0; y < TARGET_H; y++) {
    for (let x = 0; x < TARGET_W; x++) {
      const fi = (y * TARGET_W + x) * 4;
      let r = frame.data[fi];
      let g = frame.data[fi + 1];
      let b = frame.data[fi + 2];
      let a = frame.data[fi + 3];
      if (a < 128 && x >= BORDER && x < TARGET_W - BORDER && y >= BORDER && y < TARGET_H - BORDER) {
        const sx = x - BORDER;
        const sy = y - BORDER;
        const si = (sy * scene.width + sx) * 4;
        r = scene.data[si];
        g = scene.data[si + 1];
        b = scene.data[si + 2];
        a = 255;
      }
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const oi = ((y * scale + dy) * out.width + (x * scale + dx)) * 4;
          out.data[oi] = r;
          out.data[oi + 1] = g;
          out.data[oi + 2] = b;
          out.data[oi + 3] = a;
        }
      }
    }
  }
  return out;
}

function main() {
  const { input, preview } = parseArgs(process.argv);
  const raw = PNG.sync.read(readFileSync(input));
  const midY = Math.floor(raw.height / 2);

  const themes = [
    {
      name: 'night',
      y0: 0,
      y1: midY,
      scene: join(SCENES, 'winter-smithy-night-1x.png'),
      paletteFiles: [
        join(SCENES, 'winter-smithy-night-1x.png'),
        join(ART_V2, 'night', 'frame-tl.png'),
      ],
    },
    {
      name: 'day',
      y0: midY,
      y1: raw.height,
      scene: join(SCENES, 'winter-smithy-day-1x.png'),
      paletteFiles: [
        join(SCENES, 'winter-smithy-day-1x.png'),
        join(ART_V2, 'day', 'frame-tl.png'),
      ],
    },
  ];

  for (const theme of themes) {
    const boxes = findBoxes(raw, theme.y0, theme.y1);
    const palette = extractPalette(theme.paletteFiles);
    const full = reduceFrame(raw, boxes, palette);
    const dir = join(ART_V2, theme.name);

    const midX = Math.floor(TARGET_W / 2) - EDGE_TILE / 4;
    const midV = Math.floor(TARGET_H / 2) - EDGE_TILE / 4;

    writePng(join(dir, 'welcome-frame-tl.png'), cropPng(full, 0, 0, CORNER, CORNER));
    writePng(join(dir, 'welcome-frame-tr.png'), cropPng(full, TARGET_W - CORNER, 0, CORNER, CORNER));
    writePng(join(dir, 'welcome-frame-bl.png'), cropPng(full, 0, TARGET_H - CORNER, CORNER, CORNER));
    writePng(join(dir, 'welcome-frame-br.png'), cropPng(full, TARGET_W - CORNER, TARGET_H - CORNER, CORNER, CORNER));
    writePng(join(dir, 'welcome-frame-t.png'), mirrorTileH(full, midX, 0, EDGE_TILE, BORDER));
    writePng(join(dir, 'welcome-frame-b.png'), mirrorTileH(full, midX, TARGET_H - BORDER, EDGE_TILE, BORDER));
    writePng(join(dir, 'welcome-frame-l.png'), mirrorTileV(full, 0, midV, BORDER, EDGE_TILE));
    writePng(join(dir, 'welcome-frame-r.png'), mirrorTileV(full, TARGET_W - BORDER, midV, BORDER, EDGE_TILE));

    if (preview) {
      writePng(join(preview, `welcome-frame-${theme.name}-3x.png`), compositePreview(full, theme.scene, 3));
    }
    console.log(`${theme.name}: 9-slice 8 parca yazildi (${dir})`);
  }
}

main();
