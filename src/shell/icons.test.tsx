// @vitest-environment jsdom
// Icon set contract.
//
// Locked decisions:
//  - for each of the `THEMED_ICONS` names there is a `.bs-ic[data-ic='…']` rule in `shell.css`/`art.css`
//    (otherwise the button stays empty in Smithy: the root cause of that bug).
//  - reader icons are 16×16 multicolor sprites (the 12×12 mask family was dropped);
//    the PNG validator is in `readerIcons.test.ts`. Here: per name the theme token + file,
//    the Minimal line counterparts (UNCHANGED) and the glyph box.
//  - Minimal line glyphs are in the same glyph box; `fullscreen` is brought to a box equal to its
//    siblings from its old 8.4-unit small path (`icon-size.glyph-height`).
//  - Icons are decorative (`aria-hidden`); the accessible name is on the button.

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { IconSprite, THEMED_ICONS, ThemedIcon, isThemedIconName, type IconName } from './icons';

interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
  readFileSync(path: string): Uint8Array;
}
interface UrlLike {
  fileURLToPath(url: string): string;
}
interface PathLike {
  dirname(path: string): string;
  join(...parts: string[]): string;
}

const nodeProcess = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } })
  .process;
const fs = nodeProcess?.getBuiltinModule?.('node:fs') as FsLike | undefined;
const nodeUrl = nodeProcess?.getBuiltinModule?.('node:url') as UrlLike | undefined;
const nodePath = nodeProcess?.getBuiltinModule?.('node:path') as PathLike | undefined;
if (fs === undefined || nodeUrl === undefined || nodePath === undefined) {
  throw new Error('Node yerleşik modülleri okunamadı (Node >= 22.3 gerekir)');
}

const ROOT = nodePath.join(nodePath.dirname(nodeUrl.fileURLToPath(import.meta.url)), '..', '..');
const SHELL_CSS = fs.readFileSync(nodePath.join(ROOT, 'src', 'styles', 'shell.css'), 'utf8');
const ART_CSS = fs.readFileSync(nodePath.join(ROOT, 'src', 'styles', 'art.css'), 'utf8');
const READER_ART_CSS = fs.readFileSync(
  nodePath.join(ROOT, 'src', 'styles', 'reader-art.css'),
  'utf8',
);
const NS_READER = fs.readFileSync(
  nodePath.join(ROOT, 'docs', 'design', 'north-star', 'views', 'reader.js'),
  'utf8',
);
const PUBLIC_ART = nodePath.join(ROOT, 'public', 'art');

/** Old chrome names whose Minimal line counterpart is exactly the North Star `LINEX` (UNCHANGED). */
const SADE_PARITY = [
  'arrowl',
  'arrowr',
  'x',
  'zoomin',
  'zoomout',
  'sound',
  'timer',
  'more',
  'pagenote',
] as const;

/** Names without a sprite: `plus` uses its own 7×7 theme texture (`--bs-art-plus`). */
const NO_ICON_TOKEN: readonly string[] = ['plus'];

/** Collapses whitespace to a single space: the CSS body is compared independent of formatting. */
function squeeze(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** The body of the `selector { body }` block at the start of a line; `null` if there is no match. */
function ruleBody(css: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  return match === null ? null : squeeze(match[1] ?? '');
}

/** North Star `var LINEX = { … }` line paths: name → SVG `d`. */
function northStarLinex(): Record<string, string> {
  const block = NS_READER.split('var LINEX = {')[1]?.split('\n  var pixCache')[0];
  if (block === undefined) throw new Error('North Star LINEX bloğu bulunamadı');
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/(?:^|[\s{,])([a-z][a-z0-9]*): \['([^']*)'/g)) {
    out[match[1] as string] = match[2] as string;
  }
  return out;
}

/**
 * Approximate bounding box from an SVG path: endpoints and control points of all commands.
 * For arcs only the endpoint is counted (the measurement is for comparison between siblings, not absolute).
 */
function pathPoints(d: string): Array<[number, number]> {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? [];
  const points: Array<[number, number]> = [];
  let i = 0;
  let cmd = '';
  let x = 0;
  let y = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i] as string)) {
      cmd = tokens[i++] as string;
      if (cmd === 'Z' || cmd === 'z') continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();
    if (upper === 'M' || upper === 'L') {
      const nx = num();
      const ny = num();
      x = rel ? x + nx : nx;
      y = rel ? y + ny : ny;
      points.push([x, y]);
      if (upper === 'M') cmd = rel ? 'l' : 'L';
    } else if (upper === 'H') {
      const nx = num();
      x = rel ? x + nx : nx;
      points.push([x, y]);
    } else if (upper === 'V') {
      const ny = num();
      y = rel ? y + ny : ny;
      points.push([x, y]);
    } else if (upper === 'C') {
      const ax = num();
      const ay = num();
      const bx = num();
      const by = num();
      const cx = num();
      const cy = num();
      points.push([rel ? x + ax : ax, rel ? y + ay : ay]);
      points.push([rel ? x + bx : bx, rel ? y + by : by]);
      x = rel ? x + cx : cx;
      y = rel ? y + cy : cy;
      points.push([x, y]);
    } else if (upper === 'S' || upper === 'Q') {
      const ax = num();
      const ay = num();
      const bx = num();
      const by = num();
      points.push([rel ? x + ax : ax, rel ? y + ay : ay]);
      x = rel ? x + bx : bx;
      y = rel ? y + by : by;
      points.push([x, y]);
    } else if (upper === 'T') {
      const ax = num();
      const ay = num();
      x = rel ? x + ax : ax;
      y = rel ? y + ay : ay;
      points.push([x, y]);
    } else if (upper === 'A') {
      const rx = num();
      const ry = num();
      const rotation = (num() * Math.PI) / 180;
      const largeArc = num() !== 0;
      const sweep = num() !== 0;
      const ex = num();
      const ey = num();
      const nx = rel ? x + ex : ex;
      const ny = rel ? y + ey : ey;
      for (const [px, py] of arcPoints(x, y, rx, ry, rotation, largeArc, sweep, nx, ny)) {
        points.push([px, py]);
      }
      x = nx;
      y = ny;
    } else {
      break;
    }
  }
  return points;
}

/**
 * Converts an SVG arc (`A/a`) from endpoint parameters to center parameters and samples it
 * (W3C SVG 1.1 §F.6.5). So the bounding box estimate does not miss arc bulge;
 * otherwise e.g. the speaker wave would be measured smaller than it is.
 */
function arcPoints(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phi: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): Array<[number, number]> {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [[x2, y2]];
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }
  const numerator = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const denominator = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, numerator / denominator));
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const out: Array<[number, number]> = [];
  const steps = 24;
  for (let i = 0; i <= steps; i += 1) {
    const theta = start + (delta * i) / steps;
    out.push([
      cx + rx * Math.cos(theta) * cosPhi - ry * Math.sin(theta) * sinPhi,
      cy + rx * Math.cos(theta) * sinPhi + ry * Math.sin(theta) * cosPhi,
    ]);
  }
  return out;
}

/** Long side of the icon glyph box (viewBox units). */
function glyphExtent(symbol: Element): number {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const add = (x: number, y: number) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  };
  for (const child of Array.from(symbol.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'path') {
      for (const [x, y] of pathPoints(child.getAttribute('d') ?? '')) add(x, y);
    } else if (tag === 'rect') {
      const x = Number(child.getAttribute('x'));
      const y = Number(child.getAttribute('y'));
      const w = Number(child.getAttribute('width'));
      const h = Number(child.getAttribute('height'));
      add(x, y);
      add(x + w, y + h);
    } else if (tag === 'circle') {
      const cx = Number(child.getAttribute('cx'));
      const cy = Number(child.getAttribute('cy'));
      const r = Number(child.getAttribute('r'));
      add(cx - r, cy - r);
      add(cx + r, cy + r);
    }
  }
  return Math.max(maxX - minX, maxY - minY);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] as number;
}

/**
 * The `icon-size` rule tolerance is 2 css px. In the Minimal reader bar the real `.bs-ic` box is
 * 9 `--bs-px` (`html[data-style='minimal'] .bs-ic`, product: 18 px @100%, 21.6 px @125%);
 * since the SVG viewBox is 24 the tightest bound at 125% is 2 / (21.6 / 24) = 2.22 viewBox units.
 * The test stays below this bound (2.2), so the unit test cannot be looser than the matrix gate.
 */
const GATE_TOLERANCE_VB = 2.2;

const LINEX = northStarLinex();

afterEach(() => {
  cleanup();
});

function renderSymbols(): Document {
  const { container } = render(<IconSprite />);
  return container.ownerDocument;
}

function symbolOf(doc: Document, name: string): Element {
  return doc.querySelector(`symbol#bs-i-${name}`) as Element;
}

/** The symbol's `d` paths; for multi-part glyphs (e.g. pagenote) they are joined into a single string. */
function symbolPath(name: string): string {
  const doc = renderSymbols();
  const symbol = symbolOf(doc, name);
  return Array.from(symbol.querySelectorAll('path'))
    .map((p) => p.getAttribute('d') ?? '')
    .join('');
}

describe('US0 ikon kaydı', () => {
  it('themed_icon_names_all_have_a_shell_rule', () => {
    const css = `${SHELL_CSS}\n${ART_CSS}`;
    const missing = THEMED_ICONS.filter(
      (name) => !new RegExp(`\\.bs-ic\\[data-ic='${name}'\\]`).test(css),
    );
    expect(missing).toEqual([]);
  });

  it('sprite_exposes_every_themed_icon', () => {
    const doc = renderSymbols();
    for (const name of THEMED_ICONS) {
      const symbol = symbolOf(doc, name);
      expect(symbol, name).not.toBeNull();
      expect(symbol.getAttribute('viewBox'), name).toBe('0 0 24 24');
      expect(symbol.children.length, name).toBeGreaterThan(0);
    }
  });

  it('every_themed_icon_has_a_theme_token_and_both_sprite_files', () => {
    // In Smithy name -> `--bs-art-icon-<name>` (art.css or reader-art.css) -> day/night PNG.
    const css = `${ART_CSS}
${READER_ART_CSS}`;
    for (const name of THEMED_ICONS) {
      if (NO_ICON_TOKEN.includes(name)) continue;
      for (const theme of ['day', 'night']) {
        expect(css, `${name} ${theme} token`).toContain(
          `--bs-art-icon-${name}:url(/art/${theme}/icon-${name}.png)`,
        );
        expect(
          fs.readFileSync(nodePath.join(PUBLIC_ART, theme, `icon-${name}.png`)).length,
          `${name} ${theme} dosya`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('demirhane_icon_rules_use_the_sprite_token_with_no_mask_or_pixel_glyph_left', () => {
    // The mask rule was dropped: neither a `currentColor` mask nor a 12×12 `.bs-pix` glyph remains.
    expect(SHELL_CSS).not.toContain('mask-image');
    expect(SHELL_CSS).not.toContain('.bs-pix');
    for (const name of THEMED_ICONS) {
      if (NO_ICON_TOKEN.includes(name)) continue;
      const body = ruleBody(SHELL_CSS, `.bs-ic[data-ic='${name}']`);
      expect(body, name).toContain(`background-image: var(--bs-art-icon-${name})`);
    }
  });

  it('themed_icon_is_decorative_and_uses_currentcolor', () => {
    expect(ruleBody(SHELL_CSS, '.bs-svg')).toContain('stroke: currentColor');
    for (const name of THEMED_ICONS) {
      const { container, unmount } = render(<ThemedIcon name={name} />);
      const span = container.querySelector(`span.bs-ic[data-ic='${name}']`);
      expect(span, name).not.toBeNull();
      expect(span?.getAttribute('aria-hidden'), name).toBe('true');
      const svg = span?.querySelector('svg.bs-svg');
      expect(svg?.getAttribute('aria-hidden'), name).toBe('true');
      expect(svg?.getAttribute('focusable'), name).toBe('false');
      expect(svg?.querySelector('use')?.getAttribute('href'), name).toBe(`#bs-i-${name}`);
      unmount();
    }
  });

  it('sade_line_variants_match_the_north_star_prototype', () => {
    // Single source of truth is NS `LINEX`: the product's Minimal path is exactly the prototype's line path.
    for (const name of SADE_PARITY) {
      expect(LINEX[name], `${name}: NS LINEX yok`).toBeDefined();
      expect(symbolPath(name), name).toBe(LINEX[name]);
    }
  });

  it('fullscreen_glyph_box_matches_siblings', () => {
    const doc = renderSymbols();
    const siblings = ['search', 'highlights', 'notes', 'settings'].map((name) =>
      glyphExtent(symbolOf(doc, name)),
    );
    const target = glyphExtent(symbolOf(doc, 'fullscreen'));
    // The old path was 8.4 units (siblings ~16); this equalization closes the gap.
    expect(target).toBeGreaterThanOrEqual(14);
    expect(Math.abs(target - median(siblings))).toBeLessThanOrEqual(GATE_TOLERANCE_VB);
  });

  it('new_line_glyphs_sit_in_the_sibling_glyph_box', () => {
    // icon-size rule: the drawn glyph height of siblings in the same bar is within ±2 css px.
    // The real Minimal box is 18 px (21.6 px at 125%); the bound is derived in `GATE_TOLERANCE_VB`.
    const doc = renderSymbols();
    const siblingMedian = median(
      ['search', 'highlights', 'notes', 'settings'].map((name) => glyphExtent(symbolOf(doc, name))),
    );
    for (const name of SADE_PARITY) {
      expect(
        Math.abs(glyphExtent(symbolOf(doc, name)) - siblingMedian),
        `${name} glif kutusu kardeşlerden ayrık`,
      ).toBeLessThanOrEqual(GATE_TOLERANCE_VB);
    }
  });

  it('themed_icon_rejects_unregistered_names', () => {
    // An unregistered name would leave an empty glyph in Smithy (the root cause of that bug); ThemedIcon stops
    // at runtime.
    expect(isThemedIconName('chevron')).toBe(false);
    expect(() => render(<ThemedIcon name={'chevron' as IconName} />)).toThrow(/THEMED_ICONS/);
  });
});
