/** Shared types for the command palette. Pure data: knows nothing about React or IPC. */

/** The group order is the visible order in the palette; `recent` is on top only for an empty query. */
export type PaletteGroup = 'recent' | 'reading' | 'books' | 'go' | 'actions' | 'appearance';

export const PALETTE_GROUPS: readonly PaletteGroup[] = [
  'recent',
  'reading',
  'books',
  'go',
  'actions',
  'appearance',
];

export interface PaletteCommand {
  /** Stable id (recents are stored by it): `go.library`, `book:<id>`. */
  readonly id: string;
  readonly group: Exclude<PaletteGroup, 'recent'>;
  /** Display name (translated). */
  readonly label: string;
  /** Secondary text of the row (the author for a book). */
  readonly detail?: string;
  /** Small hint at the right end (current theme, shortcut). */
  readonly hint?: string;
  /** Extra searchable words (can be written in both languages). */
  readonly keywords?: string;
  /** Listed only while there is a query (books). */
  readonly onlyWithQuery?: boolean;
  readonly run: () => void;
}

/** A row shown in the palette: command + matched ranges (highlight over the label). */
export interface PaletteRow {
  readonly command: PaletteCommand;
  readonly group: PaletteGroup;
  /** [start, end) ranges to highlight in the label (original text index). */
  readonly marks: readonly (readonly [number, number])[];
}
