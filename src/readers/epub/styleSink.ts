/**
 * Where publisher style is written to the document.
 *
 * CSP `style-src 'self'` blocks an inline `<style>` element; a stylesheet created via CSSOM
 * (`new CSSStyleSheet()` + `adoptedStyleSheets`) is not blocked and its text is only the CSS `publisherCss.ts` produces,
 * scoped and passed through the allow list. `@font-face` sources are limited to `font-src http://bsasset.localhost`
 * (the book's own archive). If the browser does not support `adoptedStyleSheets` (e.g. jsdom) the sink
 * returns `null` and publisher style is not applied: the book is read with app typography (a silent fallback).
 */

export interface StyleSink {
  has(key: string): boolean;
  /** Writes the stylesheet for a key (replaces it if present). */
  set(key: string, css: string): void;
  delete(key: string): void;
}

interface AdoptingDocument {
  adoptedStyleSheets: CSSStyleSheet[];
}

/** The sink that writes to the document's `adoptedStyleSheets` list; `null` if unsupported. */
export function documentStyleSink(doc: Document = document): StyleSink | null {
  if (typeof CSSStyleSheet === 'undefined' || !('adoptedStyleSheets' in doc)) return null;
  const adopting = doc as unknown as AdoptingDocument;
  try {
    const probe = new CSSStyleSheet();
    if (typeof probe.replaceSync !== 'function') return null;
  } catch {
    return null;
  }
  const sheets = new Map<string, CSSStyleSheet>();
  return {
    has: (key) => sheets.has(key),
    set(key, css) {
      const existing = sheets.get(key);
      if (existing !== undefined) {
        existing.replaceSync(css);
        return;
      }
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      sheets.set(key, sheet);
      adopting.adoptedStyleSheets = [...adopting.adoptedStyleSheets, sheet];
    },
    delete(key) {
      const sheet = sheets.get(key);
      if (sheet === undefined) return;
      sheets.delete(key);
      adopting.adoptedStyleSheets = adopting.adoptedStyleSheets.filter((item) => item !== sheet);
    },
  };
}

/** An in-memory sink for tests and fallback: holds the CSS texts written. */
export function memoryStyleSink(): StyleSink & { readonly sheets: ReadonlyMap<string, string> } {
  const sheets = new Map<string, string>();
  return {
    sheets,
    has: (key) => sheets.has(key),
    set: (key, css) => void sheets.set(key, css),
    delete: (key) => void sheets.delete(key),
  };
}

/**
 * Waits until font files load (at most `timeoutMs`). If the font arrives late and reflows the text
 * highlight/search rectangles (page ratio) go stale; so measuring and highlight painting are done after
 * this. Returns immediately if `document.fonts` is absent (jsdom).
 */
export async function settleFonts(timeoutMs = 3000, doc: Document = document): Promise<void> {
  const fonts = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
  if (fonts?.ready === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([
      fonts.ready.then(
        () => undefined,
        () => undefined,
      ),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
