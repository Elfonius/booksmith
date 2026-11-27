/**
 * Reading surface text layout (TXT/MD/EPUB): line spacing, column width (measure),
 * font (the book's own / Source Serif 4 / Inter) and margin + three presets (Relaxed / Balanced / Tight) and "Custom".
 *
 * This file is PURE data (no React/IPC): names, presets, parsing and the attributes the engine writes
 * to the page element. Visual values (1.4/1.6/1.8, 55/66/80 characters, margins,
 * Source Serif 4 / Inter) come from `--bs-*` tokens in CSS (`text/text.css`); EPUB content
 * is untrusted HTML: these four attributes are written to it; the book's own CSS is only the
 * safe subset of `epub/publisherCss.ts` and carries the font family when `font` = `book`.
 * Persistence is in Rust: the `settings` table, key `reader.typography.layout`; value fields
 * are validated by `validate_typography` in `src-tauri/src/settings.rs` (the names are the same in both places).
 * Preserving the reading position is the caller's job (`readingAnchor`, `preserveScrollAnchor` in continuous mode).
 */

/** `settings` key: a single JSON object, five fields written together (no half settings). */
export const TYPOGRAPHY_SETTING_KEY = 'reader.typography.layout';

export const LINE_SPACINGS = ['tight', 'normal', 'relaxed'] as const;
export const MEASURES = ['narrow', 'medium', 'wide'] as const;
/**
 * `book` = the book's own font (EPUB `@font-face`/font family, DOCX document font); if the book has no
 * font (TXT/MD, EPUB without fonts) it falls back to the app reading font (Source Serif 4). `serif`/`sans` are the app's
 * bundled reading fonts and replace the publisher font family.
 */
export const FONTS = ['book', 'serif', 'sans'] as const;
export const MARGINS = ['narrow', 'medium', 'wide'] as const;
export const PRESET_NAMES = ['comfortable', 'balanced', 'compact'] as const;

export type LineSpacing = (typeof LINE_SPACINGS)[number];
export type Measure = (typeof MEASURES)[number];
export type TextFont = (typeof FONTS)[number];
export type Margin = (typeof MARGINS)[number];
export type PresetName = (typeof PRESET_NAMES)[number];

/** The four text layout fields the engine applies to the page. */
export interface TextLayout {
  readonly lineSpacing: LineSpacing;
  readonly measure: Measure;
  readonly font: TextFont;
  readonly margin: Margin;
}

/** Persisted setting: layout + which preset is selected (`custom` = none). */
export interface Typography extends TextLayout {
  readonly preset: PresetName | 'custom';
}

/**
 * Presets. Balanced is the product's previous look (1.6 / 66ch / medium); font is `book`:
 * the book's own font if it has one, otherwise Source Serif 4 (same as the previous look for TXT/MD).
 */
export const PRESETS: Readonly<Record<PresetName, TextLayout>> = {
  comfortable: { lineSpacing: 'relaxed', measure: 'narrow', font: 'book', margin: 'wide' },
  balanced: { lineSpacing: 'normal', measure: 'medium', font: 'book', margin: 'medium' },
  compact: { lineSpacing: 'tight', measure: 'wide', font: 'book', margin: 'narrow' },
};

export const DEFAULT_TYPOGRAPHY: Typography = { preset: 'balanced', ...PRESETS.balanced };

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/** If the layout is exactly the same as a preset, its name; otherwise `custom`. */
export function presetOf(layout: TextLayout): PresetName | 'custom' {
  for (const name of PRESET_NAMES) {
    const preset = PRESETS[name];
    if (
      preset.lineSpacing === layout.lineSpacing &&
      preset.measure === layout.measure &&
      preset.font === layout.font &&
      preset.margin === layout.margin
    ) {
      return name;
    }
  }
  return 'custom';
}

/**
 * Reads the saved JSON. If any field is missing, corrupt or unrecognized it falls back to the default (Balanced);
 * a partial value is NOT MADE UP (Rust accepts only all five fields).
 */
export function parseTypography(valueJson: string | null | undefined): Typography {
  if (valueJson === null || valueJson === undefined || valueJson === '') return DEFAULT_TYPOGRAPHY;
  let raw: unknown;
  try {
    raw = JSON.parse(valueJson);
  } catch {
    return DEFAULT_TYPOGRAPHY;
  }
  if (typeof raw !== 'object' || raw === null) return DEFAULT_TYPOGRAPHY;
  const record = raw as Record<string, unknown>;
  const lineSpacing = oneOf(LINE_SPACINGS, record.lineSpacing);
  const measure = oneOf(MEASURES, record.measure);
  const font = oneOf(FONTS, record.font);
  const margin = oneOf(MARGINS, record.margin);
  if (lineSpacing === null || measure === null || font === null || margin === null) {
    return DEFAULT_TYPOGRAPHY;
  }
  let layout: TextLayout = { lineSpacing, measure, font, margin };
  // Pre-preset-migration record: a `serif` written with a preset name was that era's preset font (not a chosen
  // preference). If the name + `serif` layout equals the preset's `book` counterpart it is upgraded to `book`;
  // a `custom` record (the user picked the font by hand) and everything else stay as they are.
  if (
    font === 'serif' &&
    typeof record.preset === 'string' &&
    (PRESET_NAMES as readonly string[]).includes(record.preset)
  ) {
    const upgraded: TextLayout = { ...layout, font: 'book' };
    if (presetOf(upgraded) === record.preset) layout = upgraded;
  }
  // The preset name derives from the layout: if the saved name does not match the layout the layout wins.
  return { preset: presetOf(layout), ...layout };
}

/** The full five-field JSON Rust expects. */
export function serializeTypography(typography: Typography): string {
  return JSON.stringify({
    preset: typography.preset,
    lineSpacing: typography.lineSpacing,
    measure: typography.measure,
    font: typography.font,
    margin: typography.margin,
  });
}

/** Selects a preset: the four fields come from the preset. */
export function withPreset(name: PresetName): Typography {
  return { preset: name, ...PRESETS[name] };
}

/** Changes a single field; if the result equals a preset it takes its name, otherwise `custom`. */
export function withField<K extends keyof TextLayout>(
  current: Typography,
  field: K,
  value: TextLayout[K],
): Typography {
  const layout: TextLayout = {
    lineSpacing: current.lineSpacing,
    measure: current.measure,
    font: current.font,
    margin: current.margin,
    [field]: value,
  };
  return { preset: presetOf(layout), ...layout };
}

/** Re-render key: when the layout changes page measurements go stale. */
export function layoutSignature(layout: TextLayout | undefined): string {
  const l = layout ?? DEFAULT_TYPOGRAPHY;
  return `${l.lineSpacing}.${l.measure}.${l.font}.${l.margin}`;
}

/** Document font name (DOCX): letters/digits/space/`.`/`_`/`-`, at most 64 characters; the same rule as Rust. */
const BOOK_FONT_NAME = /^[\p{L}\p{N} ._-]{1,64}$/u;

/** Safe CSS font-family string (`"Calibri"`); `null` if the name is unsafe or absent. */
export function bookFontFamily(name: string | null | undefined): string | null {
  if (name === null || name === undefined) return null;
  const trimmed = name.trim();
  return BOOK_FONT_NAME.test(trimmed) ? `"${trimmed}"` : null;
}

/**
 * Writes the book's own font name (DOCX) to the page element: `--bs-text-book-font` + a marker
 * attribute. Active only when `font` = `book` (the CSS rule requires `data-bs-font='book'`); if the name is unsafe
 * nothing is written and the book falls back to the app reading font. The reading font is the fallback at the end of the stack.
 */
export function applyBookFont(element: HTMLElement, name: string | null | undefined): void {
  const family = bookFontFamily(name);
  if (family === null) return;
  element.dataset.bsBookFont = '';
  element.style.setProperty('--bs-text-book-font', family);
}

/**
 * Writes the layout to the page element (engines call it). Only these four attributes; since the values come from the
 * closed set above, no value fails to match the CSS selectors.
 */
export function applyTextLayout(element: HTMLElement, layout: TextLayout | undefined): void {
  const l = layout ?? DEFAULT_TYPOGRAPHY;
  element.dataset.bsLines = l.lineSpacing;
  element.dataset.bsMeasure = l.measure;
  element.dataset.bsFont = l.font;
  element.dataset.bsMargin = l.margin;
}
