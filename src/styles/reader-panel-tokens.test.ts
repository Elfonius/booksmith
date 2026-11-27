/**
 * In the Personalize panel the average color of the selected and hovered radio
 * row must differ from an ordinary row by at least 12/255.
 *
 * The rule math is the same as `scripts/smoke/matrix-rules.mjs` `selectedDistinct`:
 * the mean of the per-channel absolute difference between the average color taken from the row's right edge and the
 * average color of ordinary rows. `tokens.css` values are used instead of a screenshot: row grounds are
 * flat colors, the sample strip has no text (right 85–97%), so the token color is
 * the measured average itself.
 *
 * The panel ground comes from product CSS: in Smithy `.bs-pop` =
 * `--bs-color-surface`, in Minimal `html[data-style='minimal'] .bs-pop` =
 * `--bs-color-surface-raised` (src/styles/shell.css).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const tokensCss = readFileSync(resolve(root, 'docs/design/identity/tokens.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);
const readerCss = readFileSync(resolve(root, 'src/styles/reader.css'), 'utf8');

type Decls = Record<string, string>;

interface Block {
  selector: string;
  decls: Decls;
}

const blocks: Block[] = [];
for (const match of tokensCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const decls: Decls = {};
  for (const declaration of (match[2] ?? '').split(';')) {
    const index = declaration.indexOf(':');
    if (index < 0) continue;
    const key = declaration.slice(0, index).trim();
    if (key.startsWith('--')) decls[key] = declaration.slice(index + 1).trim();
  }
  blocks.push({ selector: (match[1] ?? '').trim(), decls });
}

const BASE = blocks.find((block) => block.selector === ':root')?.decls ?? {};

function themeDecls(theme: string): Decls {
  // Since smithy-day is the default it is in the `:root, :root[data-theme="smithy-day"]` block.
  const block = blocks.find((candidate) => candidate.selector.includes(`data-theme="${theme}"]`));
  if (block === undefined) throw new Error(`tokens.css: tema bloğu yok: ${theme}`);
  return block.decls;
}

/** Resolves the `var(--x)` chain from the theme scope, then from `:root`. */
function resolveVar(value: string, scope: Decls, depth = 0): string {
  if (depth > 8) throw new Error(`var() döngüsü: ${value}`);
  const match = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
  if (match === null) return value;
  const name = match[1] ?? '';
  const next = scope[name] ?? BASE[name];
  if (next === undefined) throw new Error(`tokens.css: token yok: ${name}`);
  return resolveVar(next, scope, depth + 1);
}

type Rgb = readonly [number, number, number];

function parseHex(value: string): Rgb {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (match === null) throw new Error(`tokens.css: hex renk bekleniyordu: ${value}`);
  const numeric = Number.parseInt(match[1] ?? '', 16);
  return [(numeric >> 16) & 255, (numeric >> 8) & 255, numeric & 255];
}

function colour(scope: Decls, token: string): Rgb {
  const raw = scope[token] ?? BASE[token];
  if (raw === undefined) throw new Error(`tokens.css: token yok: ${token}`);
  return parseHex(resolveVar(raw, scope));
}

/** `meanChannelDistance` (matrix-rules.mjs): mean of per-channel |Δ|. */
function meanChannelDistance(a: Rgb, b: Rgb): number {
  return (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])) / 3;
}

/** WCAG 2.x relative luminance and contrast ratio (same as check-contrast.mjs). */
function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(colourValue: Rgb): number {
  return (
    0.2126 * channelLuminance(colourValue[0]) +
    0.7152 * channelLuminance(colourValue[1]) +
    0.0722 * channelLuminance(colourValue[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [high, low] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

/** Panel ground: raised surface in Minimal, surface in Smithy (shell.css). */
function panelToken(theme: string): string {
  return theme.startsWith('minimal') ? '--bs-color-surface-raised' : '--bs-color-surface';
}

/**
 * The token used by the scoped rule in `reader.css`; if the rule does not exist yet,
 * the token of the base rule in shell.css (the nearest form of the cascade).
 */
function ruleToken(selector: RegExp, fallback: string): string {
  const match = selector.exec(readerCss);
  return match?.[1] ?? fallback;
}

const HOVER = ruleToken(
  /\.bs-pers-panel \.bs-opt:hover\s*\{\s*background:\s*var\((--[\w-]+)\)/,
  '--bs-color-state-hover',
);
const SELECTED = ruleToken(
  /\.bs-pers-panel \.bs-opt\[aria-checked='true'\]\s*\{\s*background:\s*var\((--[\w-]+)\)/,
  '--bs-color-state-selected',
);

const THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'] as const;
const DISTINCT_MIN = 12;

describe('Kişiselleştir satır durumları (UR5, S7 selected-distinct)', () => {
  for (const theme of THEMES) {
    it(`${theme}: seçili ve hover satır düz satırdan >= ${DISTINCT_MIN}/255 ayrışır`, () => {
      const scope = themeDecls(theme);
      const panel = colour(scope, panelToken(theme));
      const hover = meanChannelDistance(colour(scope, HOVER), panel);
      const selected = meanChannelDistance(colour(scope, SELECTED), panel);
      // `soft`: both states are reported in the same run (so one is not hidden when the other is fixed).
      expect.soft(hover, `${HOVER} vs ${panelToken(theme)}`).toBeGreaterThanOrEqual(DISTINCT_MIN);
      expect
        .soft(selected, `${SELECTED} vs ${panelToken(theme)}`)
        .toBeGreaterThanOrEqual(DISTINCT_MIN);
    });

    it(`${theme}: satır metni WCAG AA (>= 4.5:1)`, () => {
      const scope = themeDecls(theme);
      // The hover row keeps the default text color; the selected row uses its own top text.
      expect(
        contrastRatio(colour(scope, '--bs-color-text'), colour(scope, HOVER)),
        `text on ${HOVER}`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(colour(scope, '--bs-color-on-row-selected'), colour(scope, SELECTED)),
        `on-row-selected on ${SELECTED}`,
      ).toBeGreaterThanOrEqual(4.5);
    });
  }
});
