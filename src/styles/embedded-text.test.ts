import { describe, expect, it } from 'vitest';

import appSource from '../App.tsx?raw';
import mainSource from '../main.tsx?raw';

/**
 * Embedded-text scan (criterion: "embedded text 0").
 *
 * Scope: the **visible** texts in App and reader sources —
 * (a) JSX text nodes (`>Text<`), (b) `title`/`aria-label`/`placeholder`/
 * `alt` constants. Dictionary files (`src/i18n/{en,tr}.ts`) are out of scope;
 * the values there are already the dictionary. Comments are not scanned.
 *
 * Rule: every visible text comes via `t('key')`;
 * key validity is guaranteed in TypeScript by `MessageKey`.
 */

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

/**
 * JSX text nodes: between `>` ... `</`, a single line containing no
 * expression/tag/semicolon. The closing-tag condition prevents TypeScript comparisons
 * (`a > b`, `x<y`) from being mistaken for text.
 */
function findJsxText(source: string): string[] {
  const found: string[] = [];
  for (const match of stripComments(source).matchAll(/>([^<>{};\n]+)<\//g)) {
    const text = (match[1] ?? '').replace(/\s+/g, ' ').trim();
    if (/[A-Za-z]{2,}/.test(text)) found.push(text);
  }
  return found;
}

/** Fixed visible attributes: `title="…"`, `aria-label='…'`, `placeholder`, `alt`. */
function findLiteralAttributes(source: string): string[] {
  const found: string[] = [];
  const pattern =
    /\b(?:title|aria-label|placeholder|alt)\s*=\s*(["'])([^"']*[A-Za-z]{2,}[^"']*)\1/g;
  for (const match of stripComments(source).matchAll(pattern)) {
    found.push(match[2] ?? '');
  }
  return found;
}

const readerSources = import.meta.glob('../readers/**/*.{ts,css}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/**
 * Shell and screens; the IPC adapter (`src/ipc`) also carries no visible text.
 * Picker labels come as parameters (`PickBookOptions`).
 */
const screenSources = import.meta.glob(
  ['../shell/**/*.{ts,tsx}', '../screens/**/*.{ts,tsx}', '../ipc/**/*.ts'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

describe('gömülü metin yok', () => {
  it('App.tsx içinde JSX metin düğümü yok', () => {
    expect(findJsxText(appSource)).toEqual([]);
  });

  it('App.tsx ve main.tsx içinde sabit title/aria-label/placeholder/alt yok', () => {
    expect(findLiteralAttributes(appSource)).toEqual([]);
    expect(findLiteralAttributes(mainSource)).toEqual([]);
  });

  it('okuyucu kaynaklarında sabit görünür öznitelik yok', () => {
    const offenders = Object.entries(readerSources).flatMap(([file, source]) =>
      findLiteralAttributes(source).map((text) => `${file}: ${text}`),
    );
    expect(offenders).toEqual([]);
  });

  it('kabuk, ekran ve IPC kaynaklarında sabit görünür öznitelik ve JSX metni yok', () => {
    const offenders = Object.entries(screenSources).flatMap(([file, source]) => [
      ...findLiteralAttributes(source).map((text) => `${file}: ${text}`),
      ...findJsxText(source).map((text) => `${file}: >${text}<`),
    ]);
    expect(offenders).toEqual([]);
  });
});
