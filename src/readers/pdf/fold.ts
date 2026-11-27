/**
 * `fold()` and `fold_with_map()` — the TS twin.
 *
 * Rust `booksmith-core::fold` is the single source of truth; this file applies the same rule
 * exactly and `fold.test.ts` is verified against Rust with **the same table**:
 * NFC → `İ`, `I`, `ı` → `i` → Unicode lowercase → NFD + drop combining
 * marks → collapse whitespace.
 *
 * The rule is applied **per source character** as in Rust (`fold_char`).
 * So the `I` + U+0307 → `i` mapping works without converting to `İ` and the two twins
 * give the same result. `fold()` is for search; the sort `sort_key()` is separate
 * (a later slice).
 *
 * `fold()` and `foldWithMap()` share a single implementation: `fold(s)` is always
 * the value `foldWithMap(s).folded` (tested).
 */

/**
 * Whitespace set: the Unicode `White_Space` property = Rust `char::is_whitespace`.
 * It is NOT the same as JS `\s`: `\s` counts U+FEFF as whitespace (Rust does not) and
 * does not count U+0085 (Rust does).
 */
const WS_ONE = /^\p{White_Space}$/u;
/** Combining-mark class: Rust `is_combining_mark` = Unicode Mn/Mc/Me. */
const MARKS = /\p{M}/gu;

export interface FoldMap {
  /** Folded text. */
  folded: string;
  /**
   * For each UTF-16 unit of `folded`, the UTF-16 index in the original text that produced it.
   * `map.length === folded.length` (tested). A collapsed
   * space maps to the first character of the whitespace run.
   */
  map: number[];
}

/** Folds text to its search form (the fold table). */
export function fold(text: string): string {
  return foldWithMap(text).folded;
}

/**
 * The same output as `fold()`; also returns the original-text UTF-16 offset of each folded unit.
 * Mapping search hits back to the original text (highlighting)
 * is done with this map.
 */
export function foldWithMap(text: string): FoldMap {
  let folded = '';
  const map: number[] = [];
  let offset = 0;
  // Rust `pending_space`: placed only if the previous folded text is not empty.
  let pendingSpace: number | null = null;

  for (const ch of text) {
    const at = offset;
    offset += ch.length;
    if (WS_ONE.test(ch)) {
      if (folded.length > 0 && pendingSpace === null) pendingSpace = at;
      continue;
    }
    const piece = foldChar(ch);
    if (piece === '') {
      // A character consisting only of a combining mark does not appear in the folded text;
      // it also produces no space (same as Rust `fold_with_map`).
      continue;
    }
    if (pendingSpace !== null) {
      folded += ' ';
      map.push(pendingSpace);
      pendingSpace = null;
    }
    for (const c of piece) {
      folded += c;
      map.push(at);
      // A surrogate pair is two UTF-16 units; each unit is mapped.
      if (c.length > 1) map.push(at);
    }
  }
  return { folded, map };
}

/**
 * Folds a single source character; gives the same result as Rust `fold_char`.
 * NFC is applied to a single character (Rust `ch.to_string().nfc()`).
 */
function foldChar(ch: string): string {
  let out = '';
  for (const c of ch.normalize('NFC')) {
    const mapped = c === 'İ' || c === 'I' || c === 'ı' ? 'i' : c;
    out += mapped.toLowerCase().normalize('NFD').replace(MARKS, '');
  }
  return out;
}
