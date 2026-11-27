/**
 * Apprentice context-scope collector and local matcher (pure TS, no network).
 *
 * Rules:
 * - Spoiler limit: a page outside `ord <= furthestOrd` is NEVER included.
 * - Turkish search/matching goes only through `fold()` (`toLowerCase()` is forbidden).
 * - Long chapters (EPUB > 8,000 characters) are split at the `MAX_CHUNK_CHARS` limit;
 *   total characters do not exceed `MAX_CONTEXT_CHARS` (60,000) and the chunk count
 *   does not exceed `MAX_CONTEXT_CHUNKS` (24).
 */
import { fold } from '../../readers/pdf/fold';

/** Rust `MAX_CHUNK_CHARS` / `MAX_CONTEXT_CHARS` / `MAX_CONTEXT_CHUNKS` (crates/booksmith-core/src/ai.rs). */
export const MAX_CHUNK_CHARS = 8_000;
export const MAX_CONTEXT_CHARS = 60_000;
export const MAX_CONTEXT_CHUNKS = 24;
/** Upper limit on the most relevant chunks in the "up to where I've read" scope. */
export const MAX_READ_MATCH_CHUNKS = 6;

export type CirakScope = 'around' | 'read';

export interface PageTextEntry {
  readonly page: number;
  readonly ord: number;
  readonly locator: string;
  readonly text: string;
}

export interface ContextPiece {
  readonly id: string;
  readonly kind: 'selection' | 'page';
  readonly page: number;
  readonly ord: number;
  readonly locator: string;
  readonly partIndex?: number;
  readonly partCount?: number;
  readonly text: string;
}

/** The same Unicode code point count as Rust `.chars().count()`. */
export function charCount(text: string): number {
  return Array.from(text).length;
}

const STOPWORDS: ReadonlySet<string> = new Set([
  'the',
  'and',
  'for',
  'that',
  'with',
  'this',
  'from',
  'what',
  'who',
  'where',
  'when',
  'how',
  'why',
  'are',
  'was',
  'were',
  'have',
  'has',
  'had',
  'not',
  'but',
  'you',
  'your',
  'bir',
  've',
  'bu',
  'ile',
  'icin',
  'nedir',
  'kim',
  'nerede',
  'nasil',
  'neden',
  'mi',
  'mu',
  'da',
  'de',
  'ki',
  'ne',
  'olarak',
  'gibi',
  'daha',
  'cok',
  'ama',
]);

/** Search terms from folded text (uses `fold()`, no `toLowerCase()`). */
export function queryTerms(question: string): string[] {
  const all = fold(question)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2);
  const filtered = all.filter((token) => !STOPWORDS.has(token));
  const chosen = filtered.length > 0 ? filtered : all;
  return Array.from(new Set(chosen));
}

/**
 * Splits text into chunks not exceeding `maxChars` code points (for long EPUB chapters).
 * Prefers paragraph → line → sentence → space boundaries; hard-cuts if none is found.
 */
export function splitTextIntoChunks(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const trimmed = text.trim();
  if (trimmed === '' || maxChars <= 0) return [];
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) return [trimmed];

  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    while (start < chars.length && /\s/.test(chars[start] ?? '')) start += 1;
    if (start >= chars.length) break;
    const remaining = chars.length - start;
    if (remaining <= maxChars) {
      const tail = chars.slice(start).join('').trim();
      if (tail !== '') chunks.push(tail);
      break;
    }
    const end = start + maxChars;
    const windowText = chars.slice(start, end).join('');
    const minBreak = Math.floor(maxChars * 0.5);
    const cut = findNaturalBreak(windowText, minBreak);
    const cutChars = cut > 0 ? Array.from(windowText.slice(0, cut)).length : maxChars;
    const piece = chars
      .slice(start, start + cutChars)
      .join('')
      .trim();
    if (piece !== '') chunks.push(piece);
    start += Math.max(1, cutChars);
  }
  return chunks;
}

function findNaturalBreak(windowText: string, minBreakChars: number): number {
  const minUtf16 = Array.from(windowText).slice(0, minBreakChars).join('').length;
  const paragraph = windowText.lastIndexOf('\n\n');
  if (paragraph >= minUtf16) return paragraph + 2;
  const line = windowText.lastIndexOf('\n');
  if (line >= minUtf16) return line + 1;
  for (let i = windowText.length - 1; i >= minUtf16; i -= 1) {
    const ch = windowText[i];
    const prev = windowText[i - 1];
    if (ch === ' ' && (prev === '.' || prev === '!' || prev === '?' || prev === '…')) {
      return i + 1;
    }
  }
  const space = windowText.lastIndexOf(' ');
  if (space >= minUtf16) return space + 1;
  return 0;
}

/**
 * Allowed 1-based page numbers for the "this page" scope (`page ± radius`, only `ord <= furthestOrd`).
 * Returns an empty array if `furthestOrd < 0` (closed by default).
 */
export function aroundPages(currentPage: number, furthestOrd: number, radius = 1): number[] {
  if (furthestOrd < 0 || currentPage < 1) return [];
  const maxPage = furthestOrd + 1;
  const from = Math.max(1, currentPage - radius);
  const to = Math.min(currentPage + radius, maxPage);
  const pages: number[] = [];
  for (let p = from; p <= to; p += 1) {
    if (p - 1 <= furthestOrd) pages.push(p);
  }
  return pages;
}

/**
 * Allowed 1-based page numbers for the "up to where I've read" scope (`1..=furthestOrd+1`).
 */
export function readPages(furthestOrd: number): number[] {
  if (furthestOrd < 0) return [];
  const pages: number[] = [];
  for (let ord = 0; ord <= furthestOrd; ord += 1) {
    pages.push(ord + 1);
  }
  return pages;
}

function expandPageEntry(entry: PageTextEntry, maxChunkChars = MAX_CHUNK_CHARS): ContextPiece[] {
  const parts = splitTextIntoChunks(entry.text, maxChunkChars);
  return parts.map((part, index) => ({
    id: parts.length > 1 ? `page-${entry.page}-${index + 1}` : `page-${entry.page}`,
    kind: 'page',
    page: entry.page,
    ord: entry.ord,
    locator: entry.locator,
    partIndex: parts.length > 1 ? index + 1 : undefined,
    partCount: parts.length > 1 ? parts.length : undefined,
    text: part,
  }));
}

function expandSelection(
  selectionText: string,
  page: number,
  ord: number,
  locator: string,
  maxChunkChars = MAX_CHUNK_CHARS,
): ContextPiece[] {
  const parts = splitTextIntoChunks(selectionText, maxChunkChars);
  return parts.map((part, index) => ({
    id: parts.length > 1 ? `selection-${index + 1}` : 'selection',
    kind: 'selection',
    page,
    ord,
    locator,
    partIndex: parts.length > 1 ? index + 1 : undefined,
    partCount: parts.length > 1 ? parts.length : undefined,
    text: part,
  }));
}

/**
 * Builds the "this page" scope chunks: selected text + current page ± neighbor pages.
 * The spoiler limit (`ord <= furthestOrd`), chunk size (`MAX_CHUNK_CHARS`) and total budget
 * (`MAX_CONTEXT_CHARS`, `MAX_CONTEXT_CHUNKS`) are strictly enforced.
 */
export function buildAroundChunks({
  pages,
  selectionText,
  currentPage,
  currentLocator,
  furthestOrd,
  maxChunkChars = MAX_CHUNK_CHARS,
  maxTotalChars = MAX_CONTEXT_CHARS,
  maxChunks = MAX_CONTEXT_CHUNKS,
}: {
  pages: readonly PageTextEntry[];
  selectionText: string | null;
  currentPage: number;
  currentLocator: string;
  furthestOrd: number;
  maxChunkChars?: number;
  maxTotalChars?: number;
  maxChunks?: number;
}): ContextPiece[] {
  if (furthestOrd < 0) return [];
  const currentOrd = Math.max(0, currentPage - 1);
  const selected: ContextPiece[] = [];
  let usedChars = 0;

  const tryPush = (piece: ContextPiece): boolean => {
    const len = charCount(piece.text);
    if (selected.length >= maxChunks || usedChars + len > maxTotalChars) return false;
    selected.push(piece);
    usedChars += len;
    return true;
  };

  if (selectionText !== null && selectionText.trim() !== '' && currentOrd <= furthestOrd) {
    for (const piece of expandSelection(
      selectionText,
      currentPage,
      currentOrd,
      currentLocator,
      maxChunkChars,
    )) {
      tryPush(piece);
    }
  }

  // Current page first, then neighbors (the current page has priority when the budget narrows).
  const allowedPages = pages
    .filter((entry) => entry.ord >= 0 && entry.ord <= furthestOrd && entry.text.trim() !== '')
    .sort((a, b) => {
      const da = Math.abs(a.page - currentPage);
      const db = Math.abs(b.page - currentPage);
      return da - db || a.ord - b.ord;
    });

  const pagePieces: ContextPiece[] = [];
  for (const entry of allowedPages) {
    for (const piece of expandPageEntry(entry, maxChunkChars)) {
      const len = charCount(piece.text);
      if (selected.length + pagePieces.length >= maxChunks || usedChars + len > maxTotalChars) {
        break;
      }
      pagePieces.push(piece);
      usedChars += len;
    }
  }

  pagePieces.sort((a, b) => a.ord - b.ord || (a.partIndex ?? 0) - (b.partIndex ?? 0));
  return [...selected, ...pagePieces];
}

function scorePiece(terms: readonly string[], piece: ContextPiece, currentPage: number): number {
  if (terms.length === 0) return 0;
  const tokens = fold(piece.text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== '');
  if (tokens.length === 0) return 0;

  let score = 0;
  for (const term of terms) {
    let exactHits = 0;
    let prefixHits = 0;
    for (const token of tokens) {
      if (token === term) exactHits += 1;
      else if (token.startsWith(term)) prefixHits += 1;
    }
    if (exactHits > 0) {
      score += 3 + Math.min(3, exactHits - 1) * 0.5;
    } else if (prefixHits > 0) {
      score += 2 + Math.min(3, prefixHits - 1) * 0.35;
    }
  }
  if (score > 0 && piece.page === currentPage) {
    score += 0.2;
  }
  return score;
}

/**
 * "Up to where I've read" scope: from pages with `ord <= furthestOrd`, picks the `maxChunks` (default 6)
 * chunks most relevant to the question by local keyword matching (`fold()`).
 * If there is no match, falls back to the current page ± neighbors.
 */
export function selectReadChunks({
  question,
  pages,
  selectionText,
  currentPage,
  currentLocator,
  furthestOrd,
  maxMatchChunks = MAX_READ_MATCH_CHUNKS,
  maxChunkChars = MAX_CHUNK_CHARS,
  maxTotalChars = MAX_CONTEXT_CHARS,
}: {
  question: string;
  pages: readonly PageTextEntry[];
  selectionText: string | null;
  currentPage: number;
  currentLocator: string;
  furthestOrd: number;
  maxMatchChunks?: number;
  maxChunkChars?: number;
  maxTotalChars?: number;
}): ContextPiece[] {
  if (furthestOrd < 0) return [];
  const allowedPages = pages.filter(
    (entry) => entry.ord >= 0 && entry.ord <= furthestOrd && entry.text.trim() !== '',
  );
  const candidates = allowedPages.flatMap((entry) => expandPageEntry(entry, maxChunkChars));
  const terms = queryTerms(question);

  const scored = candidates
    .map((piece) => ({ piece, score: scorePiece(terms, piece, currentPage) }))
    .filter((item) => item.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Math.abs(a.piece.page - currentPage) - Math.abs(b.piece.page - currentPage) ||
        a.piece.ord - b.piece.ord,
    );

  const chosen: ContextPiece[] = [];
  let usedChars = 0;
  const currentOrd = Math.max(0, currentPage - 1);

  if (selectionText !== null && selectionText.trim() !== '' && currentOrd <= furthestOrd) {
    for (const piece of expandSelection(
      selectionText,
      currentPage,
      currentOrd,
      currentLocator,
      maxChunkChars,
    )) {
      const len = charCount(piece.text);
      if (chosen.length >= maxMatchChunks || usedChars + len > maxTotalChars) break;
      chosen.push(piece);
      usedChars += len;
    }
  }

  const pool =
    scored.length > 0
      ? scored.map((item) => item.piece)
      : buildAroundChunks({
          pages: allowedPages.filter((entry) => Math.abs(entry.page - currentPage) <= 1),
          selectionText: null,
          currentPage,
          currentLocator,
          furthestOrd,
          maxChunkChars,
          maxTotalChars: Math.max(0, maxTotalChars - usedChars),
          maxChunks: Math.max(0, maxMatchChunks - chosen.length),
        });

  const matched: ContextPiece[] = [];
  for (const piece of pool) {
    if (chosen.length + matched.length >= maxMatchChunks) break;
    const len = charCount(piece.text);
    if (usedChars + len > maxTotalChars) continue;
    matched.push(piece);
    usedChars += len;
  }

  matched.sort((a, b) => a.ord - b.ord || (a.partIndex ?? 0) - (b.partIndex ?? 0));
  return [...chosen, ...matched];
}
