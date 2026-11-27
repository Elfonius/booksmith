// @vitest-environment jsdom
// Highlight look contract. The three engines (PDF, text, EPUB) share the same CSS; the five meaning colors
// carry five SEPARATE underline styles (color alone does not carry meaning), the patterns exist as art assets and
// the style file contains no value outside tokens.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const css = readFileSync(resolve(ROOT, 'src/readers/highlight.css'), 'utf8');
const readerArt = readFileSync(resolve(ROOT, 'src/styles/reader-art.css'), 'utf8');
const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
const PATTERNS = ['solid', 'dotted', 'dashed', 'wavy', 'double'] as const;

/** Body of `:is(.bs-highlight, .bs-text-highlight)[data-bs-highlight-color='<color>'] { … }`. */
function colourBody(color: string): string {
  const match = new RegExp(`\\[data-bs-highlight-color='${color}'\\]\\s*\\{([^}]*)\\}`).exec(
    stripped,
  );
  if (match === null) throw new Error(`no rule for ${color}`);
  return match[1] ?? '';
}

describe('highlight.css (W3.1)', () => {
  it('base rule paints the default meaning (yellow, solid underline) for any colour name', () => {
    const base =
      /:is\(\.bs-highlight, \.bs-text-highlight\)\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(base).toContain('--bs-hl-c: var(--bs-hl-yellow-solid)');
    expect(base).toContain('--bs-hl-fill: var(--bs-hl-yellow)');
    expect(base).toContain('--bs-hl-form: var(--bs-art-hl-ul-solid)');
    expect(base).toContain('pointer-events: none');
  });

  it.each(COLORS.slice(1))('%s sets its own solid colour, fill and underline pattern', (color) => {
    const body = colourBody(color);
    expect(body).toContain(`--bs-hl-c: var(--bs-hl-${color}-solid)`);
    expect(body).toContain(`--bs-hl-fill: var(--bs-hl-${color})`);
    expect(body).toMatch(/--bs-hl-form: var\(--bs-art-hl-ul-\w+\)/);
  });

  it('gives each of the five colours a different underline form', () => {
    const forms = [
      /--bs-hl-form: var\(--bs-art-hl-ul-(\w+)\)/.exec(
        /:is\(\.bs-highlight, \.bs-text-highlight\)\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '',
      )?.[1],
      ...COLORS.slice(1).map(
        (color) => /--bs-hl-form: var\(--bs-art-hl-ul-(\w+)\)/.exec(colourBody(color))?.[1],
      ),
    ];
    expect(forms).toEqual(['solid', 'dotted', 'dashed', 'wavy', 'double']);
    expect(new Set(forms).size).toBe(5);
  });

  it.each(PATTERNS)('pattern %s is a generated token and a shipped sprite', (name) => {
    expect(readerArt).toContain(`--bs-art-hl-ul-${name}:url(/art/common/hl/ul-${name}.png)`);
    expect(existsSync(resolve(ROOT, `public/art/common/hl/ul-${name}.png`))).toBe(true);
  });

  it('draws the underline from a mask on the pseudo element, snapped to art pixels', () => {
    const after = /\)::after\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(after).toContain('mask-image: var(--bs-hl-form)');
    expect(after).toContain('mask-repeat: repeat-x');
    expect(after).toContain('image-rendering: pixelated');
    expect(after).toContain('calc(var(--bs-px) * var(--bs-hl-fh))');
    expect(after).toContain('color-mix(in srgb, var(--bs-hl-c)');
  });

  it('keeps vertical (90/270) pages fill-only and flips the 180 degree underline', () => {
    const flat = stripped.replace(/\s+/g, ' ');
    expect(flat).toMatch(
      /\[data-bs-highlight-rot='90'\], \[data-bs-highlight-rot='270'\] \)::after \{ display: none/,
    );
    expect(stripped).toMatch(/\[data-bs-highlight-rot='180'\]::after\s*\{[^}]*scaleY\(-1\)/);
  });

  it('has no hard-coded colour or pixel value (project UI rules)', () => {
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\brgba?\(/);
    expect(stripped.replace(/calc\(var\(--bs-px\)[^)]*\)/g, '')).not.toMatch(/\b\d+px\b/);
  });
});
