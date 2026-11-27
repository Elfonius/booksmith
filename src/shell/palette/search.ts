/**
 * Command palette search and ranking. Pure functions.
 *
 * Search goes through the single `fold()` source (TS twin `readers/pdf/fold.ts`): "kişot" -> "Don Kişot".
 * There is no comparison with `toLowerCase()` (the `İ`/`I` trap). Every query word must appear in the command's label, secondary
 * text or keywords (AND); a match at the start of a word in the label ranks higher.
 */

import { fold, foldWithMap } from '../../readers/pdf/fold';
import { PALETTE_GROUPS, type PaletteCommand, type PaletteGroup, type PaletteRow } from './types';

/** Number of recents shown on top for an empty query. */
export const RECENT_MAX = 5;
/** Book results are limited to this number in a query (so the list does not push in front of books). */
export const BOOK_RESULT_MAX = 8;
/** At most this many rows are drawn in the palette. */
export const ROW_MAX = 40;

const groupIndex = (group: PaletteGroup): number => PALETTE_GROUPS.indexOf(group);

/** Splits the query into folded words. */
export function queryTokens(query: string): string[] {
  return fold(query)
    .split(' ')
    .filter((token) => token !== '');
}

/** Start of the first match in the folded label and whether it is at a word start. */
function locate(folded: string, token: string): { index: number; wordStart: boolean } | null {
  let from = 0;
  let first: number | null = null;
  for (;;) {
    const index = folded.indexOf(token, from);
    if (index < 0) break;
    if (first === null) first = index;
    if (index === 0 || folded[index - 1] === ' ') return { index, wordStart: true };
    from = index + 1;
  }
  return first === null ? null : { index: first, wordStart: false };
}

/** Maps matches in the label back to original-text ranges and merges them. */
function marksFor(label: string, tokens: readonly string[]): [number, number][] {
  const { folded, map } = foldWithMap(label);
  const spans: [number, number][] = [];
  for (const token of tokens) {
    const hit = locate(folded, token);
    if (hit === null) continue;
    const start = map[hit.index];
    const last = map[hit.index + token.length - 1];
    if (start === undefined || last === undefined) continue;
    // Up to the first character boundary after the last mapped unit: surrogate pairs and composed letters are safe.
    spans.push([start, last + 1]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && span[0] <= previous[1])
      previous[1] = Math.max(previous[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged;
}

function scoreOf(command: PaletteCommand, tokens: readonly string[]): number | null {
  const label = fold(command.label);
  const rest = fold(`${command.detail ?? ''} ${command.keywords ?? ''}`);
  let total = 0;
  for (const token of tokens) {
    const hit = locate(label, token);
    if (hit !== null) total += hit.wordStart ? 100 - Math.min(hit.index, 40) : 60;
    else if (rest.includes(token)) total += 25;
    else return null;
  }
  return total;
}

/**
 * Visible rows. Empty query: recents (if any) + non-book commands in group order.
 * Query: matches by score; books up to `BOOK_RESULT_MAX`.
 */
export function rankCommands(
  commands: readonly PaletteCommand[],
  query: string,
  recentIds: readonly string[] = [],
): PaletteRow[] {
  const tokens = queryTokens(query);
  if (tokens.length === 0) {
    const byId = new Map(commands.map((command) => [command.id, command] as const));
    const recent: PaletteRow[] = [];
    for (const id of recentIds) {
      const command = byId.get(id);
      if (command !== undefined && recent.length < RECENT_MAX) {
        recent.push({ command, group: 'recent', marks: [] });
      }
    }
    const taken = new Set(recent.map((row) => row.command.id));
    const rest = commands
      .filter((command) => command.onlyWithQuery !== true && !taken.has(command.id))
      .map((command, order) => ({ command, order }))
      .sort(
        (a, b) => groupIndex(a.command.group) - groupIndex(b.command.group) || a.order - b.order,
      )
      .map(({ command }): PaletteRow => ({ command, group: command.group, marks: [] }));
    return [...recent, ...rest].slice(0, ROW_MAX);
  }

  const scored: { command: PaletteCommand; score: number; order: number }[] = [];
  commands.forEach((command, order) => {
    const score = scoreOf(command, tokens);
    if (score !== null) scored.push({ command, score, order });
  });
  scored.sort(
    (a, b) =>
      groupIndex(a.command.group) - groupIndex(b.command.group) ||
      b.score - a.score ||
      a.order - b.order,
  );
  const rows: PaletteRow[] = [];
  let books = 0;
  for (const { command } of scored) {
    if (command.group === 'books') {
      if (books >= BOOK_RESULT_MAX) continue;
      books += 1;
    }
    rows.push({ command, group: command.group, marks: marksFor(command.label, tokens) });
    if (rows.length >= ROW_MAX) break;
  }
  return rows;
}

/** Updates the recents list: newest first, no duplicates, at most `RECENT_MAX`. */
export function pushRecent(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter((entry) => entry !== id)].slice(0, RECENT_MAX);
}

/** Reads recents from stored JSON; a broken value is an empty list. */
export function parseRecent(valueJson: string | null | undefined): string[] {
  if (valueJson === null || valueJson === undefined) return [];
  try {
    const value: unknown = JSON.parse(valueJson);
    if (!Array.isArray(value)) return [];
    return value
      .filter((entry): entry is string => typeof entry === 'string' && entry !== '')
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}
