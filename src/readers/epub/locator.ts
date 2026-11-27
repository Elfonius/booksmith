/**
 * EPUB locator schema: `{ v:1, type:'epub', spine, start, end, quote?, ratio? }`.
 *
 * `spine` is the 1-based chapter order; `start`/`end` are the UTF-16 character range in the clean
 * chapter text the sanitizer produced. The UI's shared `ReaderSelectionLocator`
 * face reads `page`; in EPUB this value is `spine` and is added as a **non-enumerable**
 * field: `JSON.stringify` writes only the keys in the schema.
 */
import { offsetAtBoundary } from '../text/locator';
import type { TextSpan } from '../text/markdown';

export interface EpubLocator {
  v: 1;
  type: 'epub';
  spine: number;
  start: number;
  end: number;
  quote: string;
  ratio?: number;
  /** The non-enumerable twin of `spine` for UI compatibility. */
  readonly page: number;
  /** Parsed stored locator; UI can narrow without an index signature. */
  readonly [key: string]: unknown;
}

/** Builds an EPUB locator object; `page` is not written to JSON. */
export function epubLocatorValue(
  spine: number,
  start: number,
  end: number,
  quote: string,
  ratio?: number,
): EpubLocator {
  const value = { v: 1 as const, type: 'epub' as const, spine, start, end, quote } as EpubLocator;
  if (ratio !== undefined && Number.isFinite(ratio)) {
    value.ratio = Math.min(1, Math.max(0, ratio));
  }
  Object.defineProperty(value, 'page', { value: spine, enumerable: false });
  return value;
}

/** Converts a DOM range to chapter-text offsets; out-of-page/empty is `null`. */
export function epubLocatorFromRange(
  range: Range | null,
  spine: number,
  spans: readonly TextSpan[],
  quote: string,
): EpubLocator | null {
  if (range === null || quote.length === 0) return null;
  const start = offsetAtBoundary(spans, range.startContainer, range.startOffset, 'start');
  const end = offsetAtBoundary(spans, range.endContainer, range.endOffset, 'end');
  if (start === null || end === null || end <= start) return null;
  return epubLocatorValue(spine, start, end, quote);
}

/** Narrows an unknown value to an EPUB locator. */
export function epubLocatorFromValue(value: unknown): EpubLocator | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || raw.type !== 'epub') return null;
  const spine = raw.spine;
  const start = raw.start;
  const end = raw.end;
  if (typeof spine !== 'number' || !Number.isInteger(spine) || spine < 1) return null;
  if (typeof start !== 'number' || !Number.isInteger(start) || start < 0) return null;
  if (typeof end !== 'number' || !Number.isInteger(end) || end < start) return null;
  return epubLocatorValue(
    spine,
    start,
    end,
    typeof raw.quote === 'string' ? raw.quote : '',
    typeof raw.ratio === 'number' ? raw.ratio : undefined,
  );
}

/** Validates JSON from the store; `null` if it is not an EPUB locator. */
export function parseEpubLocatorJson(json: string): EpubLocator | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  return epubLocatorFromValue(value);
}
