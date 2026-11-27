/**
 * Command palette view: search + list in workshop language, opened with Ctrl+K.
 *
 * Surface: a native `<dialog>` (`showModal`: focus trap, background inert); in Smithy a leather frame + parchment
 * body (menu language, `menus.css`), in Minimal a flat surface. Rows are drawn in the plaque language
 * of the selector list (`bs-select-o`). ARIA: the search box is a `combobox` (`aria-activedescendant`), the list `listbox` > `group` > `option`;
 * focus always stays in the search box. Keyboard: ↑/↓ navigate (wraps), Enter runs, Esc closes. There are no extra dependencies.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { t, type MessageKey } from '../../i18n';
import { useLanguage, useStyleKind } from '../../screens/workshop/hooks';
import '../../styles/palette.css';
import { trapTab } from '../focusTrap';
import { ThemedIcon } from '../icons';
import { rankCommands } from './search';
import type { PaletteCommand, PaletteGroup, PaletteRow } from './types';

const GROUP_LABEL: Readonly<Record<PaletteGroup, MessageKey>> = {
  recent: 'pal.g.recent',
  reading: 'pal.g.reading',
  books: 'pal.g.books',
  go: 'pal.g.go',
  actions: 'pal.g.actions',
  appearance: 'pal.g.appearance',
};

export interface CommandPaletteProps {
  /** Permanent commands (navigation, actions, books, reader commands). */
  commands: readonly PaletteCommand[];
  /** Query-dependent commands ("Go to page N" in the reader). */
  dynamic: (query: string) => readonly PaletteCommand[];
  recentIds: readonly string[];
  /** The book list is still being read: with a no-result query "searching books" is shown. */
  booksLoading: boolean;
  onRun: (command: PaletteCommand) => void;
  onClose: () => void;
}

/** Splits the label into `<mark>` parts by the match ranges. */
function markedLabel(label: string, marks: PaletteRow['marks']): ReactNode {
  if (marks.length === 0) return label;
  const parts: ReactNode[] = [];
  let cursor = 0;
  marks.forEach(([start, end], index) => {
    if (start > cursor) parts.push(label.slice(cursor, start));
    parts.push(
      <mark className="bs-pal-mark" key={`${start}-${index}`}>
        {label.slice(start, end)}
      </mark>,
    );
    cursor = end;
  });
  if (cursor < label.length) parts.push(label.slice(cursor));
  return parts;
}

interface RowGroup {
  group: PaletteGroup;
  rows: { row: PaletteRow; index: number }[];
}

function groupRows(rows: readonly PaletteRow[]): RowGroup[] {
  const groups: RowGroup[] = [];
  rows.forEach((row, index) => {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.group === row.group) last.rows.push({ row, index });
    else groups.push({ group: row.group, rows: [{ row, index }] });
  });
  return groups;
}

export function CommandPalette({
  commands,
  dynamic,
  recentIds,
  booksLoading,
  onRun,
  onClose,
}: CommandPaletteProps): ReactNode {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const smithy = useStyleKind() === 'smithy';
  const language = useLanguage();
  const heading = (text: string): string => (smithy ? text.toLocaleUpperCase(language) : text);

  const rows = useMemo(
    () => rankCommands([...commands, ...dynamic(query)], query, recentIds),
    [commands, dynamic, query, recentIds],
  );
  const groups = useMemo(() => groupRows(rows), [rows]);
  const activeIndex = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);
  const hasQuery = query.trim() !== '';

  // Open: open the modal, give focus to the search box; on close give focus back to the previous element.
  useLayoutEffect(() => {
    const previous = document.activeElement;
    returnFocusRef.current =
      previous instanceof HTMLElement && previous !== document.body ? previous : null;
    const node = dialogRef.current;
    if (node !== null && !node.open) {
      if (typeof node.showModal === 'function') node.showModal();
      else node.setAttribute('open', '');
    }
    inputRef.current?.focus();
    return () => {
      const target = returnFocusRef.current;
      // If the command has already moved focus elsewhere (e.g. a book opened) it is not touched.
      const current = document.activeElement;
      if (
        target !== null &&
        target.isConnected &&
        (current === null || current === document.body || current.closest('dialog') !== null)
      ) {
        target.focus();
      }
    };
  }, []);

  useEffect(() => {
    setActive(0);
  }, [query]);

  // The active row stays visible (jsdom has no `scrollIntoView`).
  useEffect(() => {
    if (activeIndex < 0) return;
    const option = listRef.current?.querySelector<HTMLElement>(`#bs-pal-opt-${activeIndex}`);
    option?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  const requestClose = (): void => {
    const node = dialogRef.current;
    if (node !== null && typeof node.close === 'function') node.close();
    else onCloseRef.current();
  };

  const run = (index: number): void => {
    const row = rows[index];
    if (row !== undefined) onRun(row.command);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === 'Tab') {
      trapTab(event, event.currentTarget);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      requestClose();
      return;
    }
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (rows.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + rows.length) % rows.length);
      return;
    }
    if (event.key === 'Enter' && event.target === inputRef.current) {
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex >= 0) run(activeIndex);
    }
  };

  const status = !hasQuery
    ? ''
    : rows.length === 0
      ? booksLoading
        ? t('pal.status.loading')
        : t('pal.status.none')
      : t('pal.status.count', { count: rows.length });

  return createPortal(
    <dialog
      ref={dialogRef}
      className="bs-dialog bs-panel bs-pal"
      role="dialog"
      aria-modal="true"
      aria-label={t('pal.title')}
      onClose={() => onCloseRef.current()}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      data-bs-palette=""
    >
      <div className="bs-dlg-in bs-stitcher bs-pal-in">
        <label className="bs-search bs-pal-search">
          <ThemedIcon name="search" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={rows.length > 0 ? 'true' : 'false'}
            aria-controls="bs-pal-list"
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? `bs-pal-opt-${activeIndex}` : undefined}
            aria-label={t('pal.label')}
            placeholder={t('pal.placeholder')}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p className="bs-live" role="status" aria-live="polite" aria-atomic="true">
          {status}
        </p>

        {rows.length === 0 ? (
          <div className="bs-pal-empty">
            <p className="bs-pal-eh">{booksLoading ? t('pal.status.loading') : t('pal.none.h')}</p>
            <p className="bs-pal-ep">{t('pal.none.p')}</p>
            <button
              type="button"
              className={`bs-btn ${smithy ? 'bs-btn-plate' : 'bs-btn-quiet'}`}
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            >
              {t('pal.none.clear')}
            </button>
          </div>
        ) : (
          <div
            id="bs-pal-list"
            className="bs-pal-list"
            role="listbox"
            aria-label={t('pal.title')}
            ref={listRef}
          >
            {groups.map((group) => (
              <div
                key={group.group}
                className="bs-pal-group"
                role="group"
                aria-labelledby={`bs-pal-g-${group.group}`}
              >
                <h3 className="bs-pal-gh" id={`bs-pal-g-${group.group}`}>
                  {heading(t(GROUP_LABEL[group.group]))}
                </h3>
                {group.rows.map(({ row, index }) => (
                  <div
                    key={`${row.group}:${row.command.id}`}
                    id={`bs-pal-opt-${index}`}
                    role="option"
                    aria-selected={index === activeIndex ? 'true' : 'false'}
                    className="bs-select-o bs-pal-o"
                    data-command={row.command.id}
                    onMouseMove={() => {
                      if (index !== activeIndex) setActive(index);
                    }}
                    onClick={() => run(index)}
                  >
                    <span className="bs-pal-l">{markedLabel(row.command.label, row.marks)}</span>
                    {row.command.detail === undefined ? null : (
                      <span className="bs-pal-d">{row.command.detail}</span>
                    )}
                    {row.command.hint === undefined ? null : (
                      <span className="bs-pal-h">{row.command.hint}</span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <p className="bs-pal-foot" aria-hidden="true">
          <span>
            <kbd className="bs-pal-kbd">{t('pal.key.up')}</kbd>
            <kbd className="bs-pal-kbd">{t('pal.key.down')}</kbd> {t('pal.foot.move')}
          </span>
          <span>
            <kbd className="bs-pal-kbd">{t('pal.key.enter')}</kbd> {t('pal.foot.run')}
          </span>
          <span>
            <kbd className="bs-pal-kbd">{t('pal.key.esc')}</kbd> {t('pal.foot.close')}
          </span>
        </p>
      </div>
    </dialog>,
    document.getElementById('bs-layer') ?? document.body,
  );
}
