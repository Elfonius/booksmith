// Typeface contract.
//
// So that no different family remains in the same role, product CSS is fed only from `--bs-font-*` tokens:
// - `font-family` values are `var(--bs-font-...)` (family names only inside `@font-face`, `fonts.css`).
// - the `font:` shorthand gives the family with `var(--bs-font-...)` (or `inherit`).
// - no `text-transform`: because of the Turkish İ/I trap uppercasing is done in the app with `toLocaleUpperCase(lang)`.
// - `--bs-font-mono` only in code blocks in reading content (system stack).
//
// The known-violation list is FROZEN: a new violation cannot be added, when an old violation is fixed its row is removed from the list.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(process.cwd(), 'src');

function cssFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...cssFilesUnder(full));
    else if (name.endsWith('.css')) out.push(full);
  }
  return out.sort();
}

interface Declaration {
  file: string;
  property: string;
  value: string;
  inFontFace: boolean;
}

/** Comments are dropped; `@font-face` blocks are marked; every declaration becomes `file: property: value`. */
function declarations(file: string): Declaration[] {
  const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rel = relative(SRC, file).replace(/\\/g, '/');
  const out: Declaration[] = [];
  for (const block of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const inFontFace = (block[1] ?? '').trim().startsWith('@font-face');
    for (const decl of (block[2] ?? '').split(';')) {
      const colon = decl.indexOf(':');
      if (colon < 0) continue;
      const property = decl.slice(0, colon).trim().toLowerCase();
      const value = decl
        .slice(colon + 1)
        .replace(/\s+/g, ' ')
        .trim();
      out.push({ file: rel, property, value, inFontFace });
    }
  }
  return out;
}

const ALL = cssFilesUnder(SRC).flatMap(declarations);

/** Frozen known violations (`file | property | value`). Today: none. */
const KNOWN_FAMILY_VIOLATIONS: readonly string[] = [];
const KNOWN_TRANSFORM_VIOLATIONS: readonly string[] = [];

/** Files that may use `--bs-font-mono`: only code-block content (decision: "stays, system stack"). */
const MONO_ALLOWED = new Set(['readers/text/text.css', 'styles/reader.css']);

function key(d: Declaration): string {
  return `${d.file} | ${d.property} | ${d.value}`;
}

describe('typography contract', () => {
  it('finds the product stylesheets', () => {
    expect(ALL.length).toBeGreaterThan(500);
    expect(ALL.some((d) => d.file === 'styles/settings.css')).toBe(true);
    expect(ALL.some((d) => d.file === 'styles/notebook.css')).toBe(true);
  });

  it('font-family is always a --bs-font-* token outside @font-face', () => {
    const violations = ALL.filter(
      (d) =>
        !d.inFontFace &&
        d.property === 'font-family' &&
        !/^var\(--bs-font-(ui|reading|display|mono)\)$/.test(d.value),
    ).map(key);
    expect(violations.sort()).toEqual([...KNOWN_FAMILY_VIOLATIONS].sort());
  });

  it('the font shorthand names its family through a --bs-font-* token', () => {
    const violations = ALL.filter(
      (d) =>
        !d.inFontFace &&
        d.property === 'font' &&
        !/^(inherit|unset|initial)$/.test(d.value) &&
        !/var\(--bs-font-(ui|reading|display|mono)\)\s*$/.test(d.value),
    ).map(key);
    expect(violations.sort()).toEqual([...KNOWN_FAMILY_VIOLATIONS].sort());
  });

  it('text-transform is never used (Turkish I/i: uppercase is done in code with the active language)', () => {
    const violations = ALL.filter((d) => d.property === 'text-transform').map(key);
    expect(violations.sort()).toEqual([...KNOWN_TRANSFORM_VIOLATIONS].sort());
  });

  it('the system mono stack stays inside reading content (code blocks)', () => {
    const users = ALL.filter(
      (d) => d.value.includes('--bs-font-mono') && d.property !== '--bs-font-mono',
    );
    const outside = users.filter((d) => !MONO_ALLOWED.has(d.file)).map(key);
    expect(outside).toEqual([]);
  });

  it('Settings and Notebook use no family other than ui, reading and display', () => {
    const own = ALL.filter(
      (d) => d.file === 'styles/settings.css' || d.file === 'styles/notebook.css',
    );
    const families = own
      .filter((d) => d.property === 'font-family' || d.property === 'font')
      .flatMap((d) => [...d.value.matchAll(/var\(--bs-font-(ui|reading|display|mono)\)/g)])
      .map((m) => m[1]);
    expect(families.length).toBeGreaterThan(20);
    expect(families).not.toContain('mono');
  });
});
