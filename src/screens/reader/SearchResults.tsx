/**
 * In-book search results list.
 *
 * Draws a scrollable dropdown list right-aligned under the search bar;
 * it is not a panel and covers only a small part of the reading surface. Each row
 * carries a location label (PDF page or chapter name) + short context
 * from around the match; the matching part is painted with `<mark>`.
 *
 * ARIA: the caller's input field is a `combobox`; this component produces `listbox` and `option`
 * rows. The selection focus stays in the input (`aria-activedescendant`);
 * so to keep typing there is no need to Tab into the list. Keyboard and
 * click logic belong to the caller (`Reader.tsx`): the component only draws.
 */
import { memo, useEffect, useRef, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { OutlineItem, ReaderKind } from '../../readers/engine';
import type { SearchHit } from '../../readers/pdf/search';

/** `aria-controls` target; the id is fixed since only one reader is open. */
export const SEARCH_RESULTS_ID = 'bs-rd-search-results';
/** Maximum hits drawn in the list; the engine already holds no more than 500. */
export const SEARCH_RESULTS_MAX = 500;

/** Row id (the `aria-activedescendant` target). */
export function searchResultId(index: number): string {
  return `${SEARCH_RESULTS_ID}-${index}`;
}

/** Flattens the table-of-contents tree in document order. */
function flattenOutline(items: readonly OutlineItem[]): OutlineItem[] {
  const out: OutlineItem[] = [];
  const visit = (nodes: readonly OutlineItem[]): void => {
    for (const node of nodes) {
      out.push(node);
      visit(node.children);
    }
  };
  visit(items);
  return out;
}

/**
 * The row's location label. Page in PDF/comics. In EPUB the last table-of-contents heading
 * that contains the match, otherwise "Chapter N" (spine order). In TXT/MD/DOCX
 * the heading if there is one, otherwise the page ("p. N"): plain text is not split into chapters.
 */
export function searchResultLocation(
  kind: ReaderKind,
  page: number,
  outline: readonly OutlineItem[],
): string {
  if (kind === 'pdf' || kind === 'comic') {
    return t('rd.search.loc.page', { page });
  }
  let chapter: string | null = null;
  for (const item of flattenOutline(outline)) {
    if (item.page > page) break;
    if (item.title.trim() !== '') chapter = item.title.trim();
  }
  if (chapter !== null) return chapter;
  return kind === 'epub'
    ? t('rd.search.loc.chapter', { n: page })
    : t('rd.search.loc.page', { page });
}

interface RowProps {
  index: number;
  hit: SearchHit;
  selected: boolean;
  location: string;
  onSelect: (index: number) => void;
}

/** When the selection changes with an arrow key only two rows are redrawn (smooth at 500 rows). */
const SearchResultRow = memo(function SearchResultRow({
  index,
  hit,
  selected,
  location,
  onSelect,
}: RowProps): ReactNode {
  const context = hit.context;
  return (
    <li
      id={searchResultId(index)}
      className="bs-rd-result"
      role="option"
      aria-selected={selected ? 'true' : 'false'}
      data-bs-search-result={index}
      data-bs-search-page={hit.page}
      onClick={() => onSelect(index)}
    >
      <span className="bs-rd-result-loc">{location}</span>
      <span className="bs-rd-result-snip">
        {context.clippedStart ? <span className="bs-rd-result-clip" aria-hidden="true" /> : null}
        {context.before}
        <mark>{context.match}</mark>
        {context.after}
        {context.clippedEnd ? <span className="bs-rd-result-clip" aria-hidden="true" /> : null}
      </span>
    </li>
  );
});

export interface SearchResultsProps {
  /** Is the list visible? No DOM is drawn while closed. */
  open: boolean;
  hits: readonly SearchHit[];
  /** Highlighted row index (`-1`: none). */
  activeIndex: number;
  /** The engine hit the `maxHits` cap: a "narrow your search" note is drawn. */
  truncated: boolean;
  /** For the guiding text of the no-result state. */
  query: string;
  engineKind: ReaderKind;
  outline: readonly OutlineItem[];
  /** Click on a row; jumping to the page and closing the list is the caller's job. */
  onSelect: (index: number) => void;
}

export function SearchResults({
  open,
  hits,
  activeIndex,
  truncated,
  query,
  engineKind,
  outline,
  onSelect,
}: SearchResultsProps): ReactNode {
  const listRef = useRef<HTMLUListElement | null>(null);
  const shownHits = hits.length > SEARCH_RESULTS_MAX ? hits.slice(0, SEARCH_RESULTS_MAX) : hits;

  // If the keyboard selection leaves the list scroll it is kept visible.
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-bs-search-result="${activeIndex}"]`,
    );
    if (node !== null && node !== undefined && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  if (!open) return null;

  const tooMany = truncated || hits.length > SEARCH_RESULTS_MAX;

  return (
    // So the mouse button does not take focus from the input: including click and the scrollbar.
    <div
      className="bs-rd-results bs-panel"
      data-bs-search-results=""
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="bs-rd-results-head">
        <span
          className="bs-rd-results-count"
          data-bs-search-results-count=""
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {t('rd.search.count', { count: shownHits.length })}
        </span>
      </div>

      {shownHits.length === 0 ? (
        <p className="bs-rd-results-empty" data-bs-search-empty="">
          {t('rd.search.none', { q: query })}
        </p>
      ) : (
        <ul
          ref={listRef}
          id={SEARCH_RESULTS_ID}
          className="bs-rd-results-list"
          role="listbox"
          aria-label={t('rd.search.listlabel')}
        >
          {shownHits.map((hit, index) => (
            <SearchResultRow
              key={`${hit.page}-${hit.startChar}-${index}`}
              index={index}
              hit={hit}
              selected={index === activeIndex}
              location={searchResultLocation(engineKind, hit.page, outline)}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}

      {tooMany ? (
        <p className="bs-rd-results-more" data-bs-search-more="">
          {t('rd.search.more')}
        </p>
      ) : null}
    </div>
  );
}
