/**
 * Icon set (reader family).
 *
 * The prototype `index.html`'s single-color SVG sprite is carried over exactly
 * (24×24 viewBox; `currentColor`). In Smithy the shell and reader use the SAME 16×16 multicolor PNG
 * sprite family (`ThemedIcon`; source grids `art-v2/tools/reader-icons.mjs`),
 * in Minimal the line counterpart of the same names is shown (names are the same in both sets,
 * the theme picks the set). The 12×12 `currentColor` mask family was dropped.
 */

import type { CSSProperties, ReactNode } from 'react';

const SPELL = {
  library: (
    <>
      <rect x="3" y="4" width="4.5" height="16" rx="1" />
      <rect x="9.5" y="4" width="4.5" height="16" rx="1" />
      <path d="M16 6.3l3.9-1 3 13.4-3.9 1z" transform="translate(-1 0)" />
    </>
  ),
  // Workshop: anvil. The Smithy counterpart is `art-v2/{day,night}/icon-workshop.png`.
  workshop: (
    <path d="M3 8h18v3.2c0 1.2-1 2.1-2.2 2.1H15l-1 2.2V18h2.5v2.5h-9V18H10v-2.5l-1-2.2H6.5C4.6 13.3 3 11.5 3 8z" />
  ),
  reading: (
    <>
      <path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5c-3.5-.5-6.5 0-8.5 1.5z" />
      <path d="M12 6.5v13" />
    </>
  ),
  collections: (
    <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.2h8a1.5 1.5 0 0 1 1.5 1.5v8.3A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z" />
  ),
  notes: (
    <>
      <path d="M6 3.5h8.5L18.5 7.5v13H6z" />
      <path d="M14.5 3.5v4h4M9 12h6.5M9 15.5h4" />
    </>
  ),
  notebook: (
    <>
      <path d="M7 3.5h11.5A1.5 1.5 0 0 1 20 5v15H8.5A1.5 1.5 0 0 1 7 18.5z" />
      <path d="M7 3.5A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5M10 7h7M10 10.5h7M10 14h4.5" />
    </>
  ),
  bookmarks: <path d="M7 4h10v16.5l-5-3.8-5 3.8z" />,
  highlights: (
    <>
      <path d="M14.5 4.5l5 5-8.5 8.5H6.5v-4.5z" />
      <path d="M4 20.5h8" />
    </>
  ),
  stats: <path d="M5 20V10M12 20V4M19 20v-7" />,
  settings: (
    <>
      <path d="M4 7h9M19 7h1M4 17h1M11 17h9" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="8" cy="17" r="2.2" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  x: <path d="M4 4l16 16M20 4L4 20" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  arrowl: <path d="M20 12H4M11 6l-6 6 6 6" />,
  arrowr: <path d="M4 12h16M13 6l6 6-6 6" />,
  chevron: <path d="M6 9.5l6 6 6-6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  // Three dots: at 1.6 stroke width about 1 css px of dust remained (matrix: contrast 1.5-2.6:1); the dots are thick along the path.
  // Total width 18.3 units (previously 19.8): so it stays the same size as the arrow/cross icons next to it when the search bar is open (matrix `icon-size`, ±2 css px);
  // the lower bound is the sibling glyph-box contract (`icons.test`: <= 2.2 units from the sibling median).
  more: <path d="M5.05 12h.01M12 12h.01M18.95 12h.01" strokeWidth={4.4} />,
  zoomin: <path d="M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l4.5 4.5M7.5 10.5h6M10.5 7.5v6" />,
  zoomout: <path d="M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l4.5 4.5M7.5 10.5h6" />,
  sound: <path d="M4 9.5h3l4.5-4v13l-4.5-4H4zM15 8.5a5 5 0 0 1 0 7M17.5 6a8.5 8.5 0 0 1 0 12" />,
  timer: <path d="M7 4h10M7 20h10M8 4c0 4 4 5 4 8s-4 4-4 8M16 4c0 4-4 5-4 8s4 4 4 8" />,
  pagenote: (
    <>
      <path d="M6 4h8.5L18.5 8v12H6z" />
      <path d="M14.5 4v4h4M9 12.5h6M9 16h4" />
    </>
  ),
  warn: (
    <>
      <path d="M12 4.5l9 15.5H3z" />
      <path d="M12 10v4.5M12 17.2h.01" />
    </>
  ),
  spark: <path d="M12 2.5l2 6.5 6.5 2-6.5 2-2 6.5-2-6.5-6.5-2 6.5-2z" />,
  keys: <path d="M3 6.5h18v11H3zM6 10h2M10 10h2M14 10h2M18 10h.01M8 14h8" />,
  quote: <path d="M10 7.5H6.5v5h3c0 2-1 3.2-3 3.5M18 7.5h-3.5v5h3c0 2-1 3.2-3 3.5" />,
  // Settings tabs: in Smithy the 16×16 sprites `icon-language` (speech bubbles) and `icon-data`
  // (archive cabinet); in Minimal the previous lines (`quote`, `shelf`) stay as they are.
  language: <path d="M10 7.5H6.5v5h3c0 2-1 3.2-3 3.5M18 7.5h-3.5v5h3c0 2-1 3.2-3 3.5" />,
  data: <path d="M3 20h18M5 20V9M5 9h14v11M8 9V5h3v4M13 9V6h3v3" />,
  link: (
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  ),
  shelf: (
    <>
      <path d="M3 20h18M5 20V9M5 9h14v11M8 9V5h3v4M13 9V6h3v3" />
    </>
  ),
  fullscreen: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  moon: <path d="M20.5 14.3A8.5 8.5 0 1 1 9.7 3.5a7 7 0 0 0 10.8 10.8z" />,
  page: (
    <>
      <path d="M4 3.5h6l3 3v10H4z" />
      <path d="M10 3.5v3h3" />
    </>
  ),
  // North Star `LINEX` line counterparts (Minimal). The Smithy counterparts are the
  // `art-v2/{day,night}/icon-<name>.png` 16×16 sprites.
  panel: <path d="M4 5h16v14H4zM14 5v14M16.5 9h1.5M16.5 12.5h1.5M16.5 16h1.5" />,
  marker: <path d="M14 3.5l5.5 5.5-8 8H6v-5.5zM4 21h16" />,
  chevd: <path d="M6 9l6 6 6-6" />,
  thumbs: <path d="M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z" />,
  aa: <path d="M4 19l5-14 5 14M6 14h6M15 19l3-8 3 8M16 16.5h4" />,
  toc: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  markline: <path d="M7 4h10v16.5l-5-4-5 4z" />,
  // Notes tab (parchment + quill). The Minimal line set is UNCHANGED: the Notes tab used to
  // show the `notes` line, `quill` carries the same path; only Smithy draws the `icon-quill` sprite.
  quill: (
    <>
      <path d="M6 3.5h8.5L18.5 7.5v13H6z" />
      <path d="M14.5 3.5v4h4M9 12h6.5M9 15.5h4" />
    </>
  ),
} as const;

export type IconName = keyof typeof SPELL;

/**
 * Names used with `ThemedIcon`: each requires a `.bs-ic[data-ic='…']` rule in `shell.css`
 * and a per-theme `--bs-art-icon-<name>` token (`art.css` or `reader-art.css`).
 * In Smithy a 16×16 multicolor sprite, in Minimal a line SVG is shown; the name is the same in both sets.
 */
export const THEMED_ICONS = [
  'library',
  'workshop',
  'reading',
  'collections',
  'notes',
  'notebook',
  'bookmarks',
  'highlights',
  'stats',
  'settings',
  'search',
  'back',
  'fullscreen',
  'moon',
  'plus',
  'arrowl',
  'arrowr',
  'x',
  'zoomin',
  'zoomout',
  'sound',
  'timer',
  'more',
  'pagenote',
  'panel',
  'marker',
  'chevd',
  'thumbs',
  'aa',
  'toc',
  'markline',
  'spark',
  'keys',
  'quill',
  'language',
  'data',
] as const;

export type ThemedIconName = (typeof THEMED_ICONS)[number];

const THEMED_ICON_SET: ReadonlySet<string> = new Set(THEMED_ICONS);

/** Is the name in the `THEMED_ICONS` registry? An unregistered name leaves an empty button in Smithy. */
export function isThemedIconName(name: string): name is ThemedIconName {
  return THEMED_ICON_SET.has(name);
}

/** Sprite (drawn once at the root): `<use href="#bs-i-…">` refers to these definitions. */
export function IconSprite(): ReactNode {
  return (
    <svg className="bs-sprite" aria-hidden="true" focusable="false">
      {Object.entries(SPELL).map(([name, shape]) => (
        <symbol key={name} id={`bs-i-${name}`} viewBox="0 0 24 24">
          {shape}
        </symbol>
      ))}
    </svg>
  );
}

/** Line icon (Minimal theme and decorative use); `currentColor`. */
export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={`bs-svg${className === undefined ? '' : ` ${className}`}`}
      aria-hidden="true"
      focusable="false"
    >
      <use href={`#bs-i-${name}`} />
    </svg>
  );
}

/**
 * Theme icon: in Smithy a 16×16 PNG sprite (`--bs-art-icon-*`), in Minimal a line SVG.
 * The accessible name is on the button; this component is decorative.
 */
export function ThemedIcon({ name }: { name: IconName }) {
  // An unregistered name would silently draw an empty glyph (the root cause of that bug); stop at runtime.
  if (!isThemedIconName(name)) {
    throw new Error(`ThemedIcon('${name}'): .bs-ic[data-ic] kuralı yok; THEMED_ICONS'a ekleyin`);
  }
  return (
    <span className="bs-ic" data-ic={name} aria-hidden="true">
      <Icon name={name} />
    </span>
  );
}

/** Inline variables for the 9-slice layer (React `CSSProperties` narrowing). */
export function nineSlice(art: string, s: number, e: number, f: number): CSSProperties {
  return { '--bs-9': art, '--s': s, '--e': e, '--f': f } as unknown as CSSProperties;
}
