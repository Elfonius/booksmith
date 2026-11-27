/**
 * In-book search: `pageText()` + `fold()` via `ReaderEngine.search`.
 * PDF.js's own finder and `Intl.Collator` are not used.
 *
 * Contract:
 * - The query goes through `fold()` and is split on whitespace; each term is searched as a
 *   **plain substring**. There is no syntax: inputs `c++`, `"`, `-`, `OR` do not
 *   error and match literally (the search-panel counterpart of the FTS5 quoting rule).
 * - Multiple terms combine with **AND**: a page produces a hit only if all
 *   terms occur. Each hit is a single term position (no combined range is
 *   made up): simple and honest.
 * - Case and Turkish characters are insensitive (`IŞIK` = `ışık` = `isik`).
 * - The folded position is mapped back to the original text with `foldWithMap`; `quote`
 *   is a slice of the original text (highlight rectangles are produced from this range).
 *
 * This module knows neither the DOM nor PDF.js: unit tests run with a fake `pageText`
 * provider (no PDF needed).
 */
import { fold, foldWithMap } from './fold';

/** The smallest document surface search needs (`OpenedPdf` satisfies this structurally). */
export interface SearchSource {
  /** 1-based page count. */
  readonly pageCount: number;
  /** Raw text of the 1-based page (`pageText()`). */
  pageText(pageNumber: number): Promise<string>;
}

export interface SearchHit {
  /** 1-based physical page. */
  page: number;
  /** UTF-16 start in the original page text (inclusive). */
  startChar: number;
  /** UTF-16 end in the original page text (exclusive). */
  endChar: number;
  /** Slice of the original text (the quote shown to the user). */
  quote: string;
  /** The matched folded term (the source of the hit with multiple terms). */
  term: string;
  /** Context sentence in the result list (the match is drawn with `<mark>`). */
  context: SearchContext;
}

export interface SearchResult {
  /** Hits in page order (in position order within the same page). */
  hits: SearchHit[];
  /** `maxHits` was reached: there are more hits in the document. */
  truncated: boolean;
  /** Folded, de-duplicated terms (empty array if the query is empty). */
  terms: string[];
}

export interface SearchContext {
  /** Context before the match; empty if at the start. */
  before: string;
  /** The match in the original text (goes inside `<mark>` in the list row). */
  match: string;
  /** Context after the match; empty if at the end. */
  after: string;
  /** Cut from the start of the text (the list shows `...`). */
  clippedStart: boolean;
  /** Cut from the end of the text (the list shows `...`). */
  clippedEnd: boolean;
}

export interface SearchContextOptions {
  /** Maximum characters to take before the match (default 26). */
  before?: number;
  /** Maximum characters to take after the match (default 40). */
  after?: number;
}

export interface SearchOptions {
  /** Maximum hits to keep; default 500. */
  maxHits?: number;
}

/** The search panel's hit ceiling (UI "N/M+"). */
export const DEFAULT_MAX_HITS = 500;

/**
 * Result row context: about 66 characters total.
 * Bounds snap to word boundaries; the match is never cut.
 */
export const SEARCH_CONTEXT_BEFORE = 26;
export const SEARCH_CONTEXT_AFTER = 40;

/**
 * Produces a short context around a hit. A pure function: no DOM, PDF.js or
 * page reading. `searchPage` attaches this to each hit; the UI makes no extra
 * text pass (search cost does not grow on a long PDF).
 */
export function searchContext(
  text: string,
  hit: Pick<SearchHit, 'startChar' | 'endChar' | 'quote'>,
  options: SearchContextOptions = {},
): SearchContext {
  const beforeChars = clampContextLength(options.before, SEARCH_CONTEXT_BEFORE);
  const afterChars = clampContextLength(options.after, SEARCH_CONTEXT_AFTER);
  const start = clampIndex(hit.startChar, text.length);
  const end = Math.max(start, clampIndex(hit.endChar, text.length));

  let from = Math.max(0, start - beforeChars);
  if (from > 0) {
    const boundary = text.slice(from, start).search(/\s/);
    if (boundary >= 0) from += boundary + 1;
  }
  let to = Math.min(text.length, end + afterChars);
  if (to < text.length) {
    const raw = text.slice(end, to);
    const boundary = raw.search(/\s\S*$/);
    if (boundary >= 0) to = end + boundary + 1;
  }

  const normalizedMatch = normalizeContext(text.slice(start, end));
  return {
    before: normalizeContext(text.slice(from, start)),
    match: normalizedMatch === '' ? normalizeContext(hit.quote) : normalizedMatch,
    after: normalizeContext(text.slice(end, to)),
    clippedStart: from > 0,
    clippedEnd: to < text.length,
  };
}

function normalizeContext(value: string): string {
  return value.replace(/\s+/g, ' ');
}

function clampContextLength(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.trunc(value));
}

function clampIndex(value: number, length: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(length, Math.trunc(value)));
}

/**
 * Searches the whole document page by page. Pages are read in order (no
 * parallel `pageText()` for memory); the scan does not end early, because `truncated`
 * is only final once all pages have been seen.
 */
export async function searchDocument(
  source: SearchSource,
  query: string,
  options: SearchOptions = {},
): Promise<SearchResult> {
  const terms = searchTerms(query);
  const maxHits = clampMaxHits(options.maxHits);
  const hits: SearchHit[] = [];
  if (terms.length === 0) return { hits, truncated: false, terms };

  let found = 0;
  for (let page = 1; page <= source.pageCount; page += 1) {
    const text = await source.pageText(page);
    for (const hit of searchPage(text, page, terms)) {
      found += 1;
      if (hits.length < maxHits) hits.push(hit);
    }
  }
  return { hits, truncated: found > maxHits, terms };
}

/**
 * Folds the query and splits it into terms. A query that is empty/only whitespace/only combining
 * marks gives an empty array (no page is read).
 */
export function searchTerms(query: string): string[] {
  const folded = fold(query);
  if (folded === '') return [];
  // Writing the same term twice must not count the same hit twice.
  return [...new Set(folded.split(' '))];
}

/**
 * Searches all terms on a single page. The page produces a hit **only if every term
 * occurs at least once** (AND); hits are in position order. Matches do not
 * overlap (standard finder behavior: `aaa` in `aa` -> 1 hit).
 */
export function searchPage(text: string, page: number, terms: readonly string[]): SearchHit[] {
  // An empty/whitespace-only term is a search that does not advance like `indexOf('', from)`;
  // even if the caller filters with `searchTerms`, a direct call must not loop forever.
  const usable = terms.filter((term) => term.trim().length > 0);
  if (usable.length === 0 || text.length === 0) return [];
  const { folded, map } = foldWithMap(text);
  if (folded.length === 0) return [];

  const perTerm: SearchHit[][] = [];
  for (const term of usable) {
    const found: SearchHit[] = [];
    let from = 0;
    while (from <= folded.length - term.length) {
      const at = folded.indexOf(term, from);
      if (at < 0) break;
      const startChar = map[at];
      const lastChar = map[at + term.length - 1];
      if (startChar !== undefined && lastChar !== undefined) {
        // The end extends to the end of the last matched source character (combining
        // marks and surrogate pairs are not cut in half).
        const endChar = lastChar + codePointLengthAt(text, lastChar);
        const quote = text.slice(startChar, endChar);
        found.push({
          page,
          startChar,
          endChar,
          quote,
          term,
          context: searchContext(text, { startChar, endChar, quote }),
        });
      }
      // Zero-length term filtered out; progress is still guaranteed.
      from = at + Math.max(1, term.length);
    }
    if (found.length === 0) return []; // AND: if a term is missing the page produces no hit
    perTerm.push(found);
  }

  const merged = perTerm.flat();
  merged.sort((a, b) => a.startChar - b.startChar || a.endChar - b.endChar);
  return merged;
}

/** UTF-16 length of the character in the original text (a surrogate pair is 2). */
function codePointLengthAt(text: string, index: number): number {
  const code = text.codePointAt(index);
  return code !== undefined && code > 0xffff ? 2 : 1;
}

function clampMaxHits(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_HITS;
  return Math.max(0, Math.trunc(value));
}
