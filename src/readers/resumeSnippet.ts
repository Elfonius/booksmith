/**
 * Return: "the sentence you stopped at". At save time the reader extracts a single sentence near the reading
 * position from the visible page's text and sends it to the local database with `resume_snippet_save`.
 * Pure TS, independent of the UI (renderer boundary); it does not touch `src/readers/pdf` and `comic`,
 * because the single function works with the `pageText(page)` output of every text engine
 * (PDF, TXT/MD/DOCX, EPUB). A page with no text layer (scanned PDF) and comics produce no sentence:
 * it returns `null` and the card gently shows only the page number.
 */

/** Same upper bound (characters) as Rust `RESUME_SNIPPET_MAX_CHARS`; Rust also truncates. */
export const SNIPPET_MAX_CHARS = 160;
/** A sentence shorter than this length counts as detached from context and merges with the next sentence. */
const MIN_SENTENCE_CHARS = 24;
/** If the text has fewer letters than this (page number, the OCR-less remnant of a scanned page) there is no sentence. */
const MIN_LETTERS = 20;
/** Sentence end: period, exclamation, question, ellipsis and a closing quote followed by whitespace. */
const SENTENCE_END = /[.!?…]["'”’»)\]]*\s/g;

/** Collapses whitespace runs to a single space and trims the ends. */
function collapse(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Truncates text exceeding `limit` characters at a word boundary with `…` (total ≤ limit). */
function clip(text: string, limit: number): string {
  const chars = [...text];
  if (chars.length <= limit) return text;
  const head = chars.slice(0, limit - 1).join('');
  const space = head.lastIndexOf(' ');
  const cut = space > limit * 0.5 ? head.slice(0, space) : head;
  return `${cut.trimEnd()}…`;
}

/**
 * From `pageText` returns the sentence at the `ratio` (0..1, in-page reading ratio; 0 if absent) position.
 * `null` if the page text is short/letterless. The result is ≤ {@link SNIPPET_MAX_CHARS} characters.
 */
export function resumeSnippet(pageText: string, ratio = 0): string | null {
  const text = collapse(pageText);
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (letters < MIN_LETTERS) return null;

  const safeRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const offset = Math.min(text.length - 1, Math.floor(text.length * safeRatio));

  // Sentence start: just after the last sentence end going backward from the position.
  let start = 0;
  SENTENCE_END.lastIndex = 0;
  for (let match = SENTENCE_END.exec(text); match !== null; match = SENTENCE_END.exec(text)) {
    const after = match.index + match[0].length;
    if (after > offset) break;
    start = after;
  }

  // Sentence end: the first terminator after the start; if short it merges with the next (at most 3).
  let end = text.length;
  let cursor = start;
  for (let joined = 0; joined < 3; joined += 1) {
    SENTENCE_END.lastIndex = cursor;
    const match = SENTENCE_END.exec(text);
    if (match === null) {
      end = text.length;
      break;
    }
    end = match.index + match[0].length - 1; // do not take the whitespace after the terminator
    cursor = match.index + match[0].length;
    if ([...text.slice(start, end)].length >= MIN_SENTENCE_CHARS) break;
  }

  const sentence = text.slice(start, end).trim();
  if (sentence === '' || (sentence.match(/\p{L}/gu)?.length ?? 0) < 8) return null;
  return clip(sentence, SNIPPET_MAX_CHARS);
}
