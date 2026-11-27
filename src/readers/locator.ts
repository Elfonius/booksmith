/**
 * Format-independent location envelope helpers (for fixed-page
 * engines). Progress, bookmark and page note use this envelope:
 *
 *   `{ "v": 1, "type": "pdf" | "comic" | "text", "page": <1-based>, "ratio"?: 0..1 }`
 *
 * `ratio` is the in-page position in continuous scroll mode (resume); single-page mode
 * does not write it. Validation is in Rust (`validate_locator_json`); this module is pure TS
 * and knows nothing about the DOM/IPC. The PDF locator carrying a selection (segments, quote) is in `pdf/locator.ts`,
 * the text locator (start/end, quote) in `text/locator.ts`.
 */

import type { ReaderKind } from './engine';

/** Page and in-page ratio (0..1). */
export interface PageLocation {
  page: number;
  ratio: number;
}

const KINDS: readonly string[] = ['pdf', 'comic', 'text', 'epub'];

/**
 * Extracts the page and ratio from a progress/bookmark/page-note locator (resume).
 * The `pdf` and `comic` types are accepted; an invalid ratio falls to 0, old
 * records have no ratio (top of page). `null` if the format does not match.
 */
export function pageLocationFromLocatorJson(json: string): PageLocation | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || typeof raw.type !== 'string' || !KINDS.includes(raw.type)) return null;
  // In EPUB the chapter id is `spine` (1-based); old records carry no `page`.
  const page = raw.type === 'epub' ? raw.spine : raw.page;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return null;
  if (raw.type === 'epub') {
    if (
      typeof raw.start !== 'number' ||
      !Number.isInteger(raw.start) ||
      raw.start < 0 ||
      typeof raw.end !== 'number' ||
      !Number.isInteger(raw.end) ||
      raw.end < raw.start
    ) {
      return null;
    }
  }
  const ratio =
    typeof raw.ratio === 'number' && Number.isFinite(raw.ratio)
      ? Math.min(1, Math.max(0, raw.ratio))
      : 0;
  return { page, ratio };
}

/** Only the page number from a locator. */
export function pageFromLocatorJson(json: string): number | null {
  return pageLocationFromLocatorJson(json)?.page ?? null;
}

/** A locator carrying only a page/chapter (bookmark, page note, session end). */
export function pageLocatorJson(kind: ReaderKind, page: number): string {
  if (kind === 'epub') {
    return JSON.stringify({ v: 1, type: 'epub', spine: page, start: 0, end: 0 });
  }
  return JSON.stringify({ v: 1, type: kind, page });
}

/** Progress locator: page/chapter + (if any) in-page ratio. */
export function progressLocatorJson(kind: ReaderKind, page: number, ratio?: number): string {
  const clamped =
    ratio !== undefined && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : undefined;
  if (kind === 'epub') {
    const locator: {
      v: 1;
      type: 'epub';
      spine: number;
      start: number;
      end: number;
      ratio?: number;
    } = { v: 1, type: 'epub', spine: page, start: 0, end: 0 };
    if (clamped !== undefined) locator.ratio = clamped;
    return JSON.stringify(locator);
  }
  const locator: { v: 1; type: ReaderKind; page: number; ratio?: number } = {
    v: 1,
    type: kind,
    page,
  };
  if (clamped !== undefined) {
    locator.ratio = clamped;
  }
  return JSON.stringify(locator);
}
