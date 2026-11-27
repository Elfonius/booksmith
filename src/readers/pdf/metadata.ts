/**
 * PDF metadata: reads the title, author and page count from an opened document.
 *
 * Pure TS, independent of the UI, unit-tested (renderer boundary). This module
 * **only reads**: the raw values it gets are validated by the `book_update_metadata` command in Rust
 * (control-character cleanup, 300/200 character limit, empty title →
 * file name, page count 1..1,000,000) and persisted; here only a pre-filter is done to
 * drop obvious exporter leftovers (e.g. `Microsoft Word - report.docx`, `Untitled`)
 * as titles and to keep the IPC payload small.
 *
 * Metadata is best effort: if `getMetadata()` rejects or a field is missing, that
 * field becomes `null` and the reading flow is unaffected (it never throws).
 */

import type { ReaderMetadata } from '../engine';
import { fold } from './fold';

/**
 * The narrow face of `PDFDocumentProxy` this module uses. The `pdfjs-dist` type can be assigned
 * directly to this structure; so the test works with a fake object.
 */
export interface PdfMetadataSource {
  readonly numPages: number;
  getMetadata(): Promise<{
    info?: unknown;
    metadata?: { get(name: string): unknown } | null;
  }>;
}

/** Raw metadata the front end read; `null` = absent in the document or filtered out. */
export type PdfMetadata = ReaderMetadata;

// The format-independent shape conversion is in `../metadata`; the old name is also reachable from here.
export { metadataArgs, type BookMetadataArgs } from '../metadata';

/** Upper bound for text sent over IPC (Rust truncates to 300/200 characters; this only limits payload). */
const MAX_FIELD_CHARS = 1000;

/** Same as Rust `MAX_PAGE_COUNT`: above it counts as broken and is not sent. */
const MAX_PAGE_COUNT = 1_000_000;

/** Values that are not titles after `fold()` (exporter placeholders). */
const PLACEHOLDER_TITLE = /^(untitled|adsiz|basliksiz|titel ?los|sans titre)\b/;

/** The case where an exporter writes the file name as the title: `Microsoft Word - x.docx`, `x.indd`. */
const EXPORTER_FILE_TITLE = /\.(docx?|dotx?|odt|rtf|txt|pptx?|xlsx?|indd|tex|pages|qxd|pub|wps)$/;

function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  // XMP `dc:creator` sometimes comes as an array.
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === 'string');
    return parts.length > 0 ? parts.join(', ') : null;
  }
  return null;
}

function clean(value: unknown): string | null {
  const text = asText(value);
  if (text === null) return null;
  // Control characters and whitespace runs become a single space (Rust also cleans).
  const collapsed = text.replace(/[\p{Cc}\p{White_Space}]+/gu, ' ').trim();
  if (collapsed === '') return null;
  return Array.from(collapsed).slice(0, MAX_FIELD_CHARS).join('');
}

/** Is it usable as a title (not a placeholder or an exporter file name)? */
export function isUsableTitle(title: string | null): title is string {
  if (title === null) return false;
  const folded = fold(title);
  if (folded === '') return false;
  return !PLACEHOLDER_TITLE.test(folded) && !EXPORTER_FILE_TITLE.test(folded);
}

/** Is the page count in the valid range (1..1,000,000, integer)? */
function validPageCount(count: number): number | null {
  return Number.isInteger(count) && count >= 1 && count <= MAX_PAGE_COUNT ? count : null;
}

/**
 * Reads the document's title, author and page count. For title/author XMP
 * (`dc:title`, `dc:creator`) is tried first, then the Info dictionary (`Title`, `Author`).
 */
export async function readPdfMetadata(doc: PdfMetadataSource): Promise<PdfMetadata> {
  const pageCount = validPageCount(doc.numPages);
  let info: Record<string, unknown> = {};
  let xmp: { get(name: string): unknown } | null = null;
  try {
    const raw = await doc.getMetadata();
    if (typeof raw.info === 'object' && raw.info !== null) {
      info = raw.info as Record<string, unknown>;
    }
    xmp = raw.metadata ?? null;
  } catch {
    // Best effort: if metadata could not be read only the page count is returned.
    return { title: null, author: null, pageCount };
  }
  const xmpValue = (name: string): unknown => {
    try {
      return xmp?.get(name);
    } catch {
      return undefined;
    }
  };

  const titleCandidates = [clean(xmpValue('dc:title')), clean(info.Title)];
  const title = titleCandidates.find(isUsableTitle) ?? null;
  const author = clean(xmpValue('dc:creator')) ?? clean(info.Author);
  return { title, author, pageCount };
}
