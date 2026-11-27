/**
 * Note editor: the reader's single writing surface.
 *
 * Two uses, one component: a selection note (quote line + color picker, at the cursor position) and a page note
 * (page heading, top right, editing/deleting an existing note). The component is ONLY view and keyboard:
 * text state, saving, deleting and closing decisions stay with the caller (Reader); it does not touch IPC or the anchor.
 *
 * Keyboard: on open focus is in the text field (the caller uses `autoFocus` or its own focus effect),
 * Ctrl/Cmd+Enter saves, Esc closes; if `enterSaves` is on a plain Enter also saves (the selection note's old
 * behavior; Shift+Enter is a new line). While the text is empty Save is disabled and the reason is a calm hint rather than an error
 * (`aria-describedby`).
 */
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';

import { t } from '../../i18n';
import type { Ipc } from '../../ipc';
import { ThemedIcon } from '../../shell/icons';
import { EchoStrip } from '../notebook-hub/EchoStrip';
import { formatShortcutLabel } from '../shortcutLabel';
import { HIGHLIGHT_COLORS, HIGHLIGHT_LABEL_KEY, type HighlightColor } from './highlightColors';

/** Id of the empty-note hint: Save and the text field read the reason from here. */
export const NOTE_EMPTY_HINT_ID = 'bs-rd-note-empty-hint';

/** Position of the selection note box: the selection's screen rectangle (viewport coordinates). */
export interface NotePlacement {
  x: number;
  y: number;
  h: number;
}

export interface NoteEditorProps {
  /** Positioning class of the outer shell: `bs-rd-note` (selection, fixed) or `bs-rd-pagenote` (page). */
  className: string;
  role: 'group' | 'dialog';
  label: string;
  /** Heading line: in a page note "Page note · p. N". If a quote is given the quote is shown. */
  title?: string;
  /** The selected text (at most two lines, then "…"). */
  quote?: string;
  icon: 'quill' | 'pagenote';
  text: string;
  onText: (value: string) => void;
  textRef?: Ref<HTMLTextAreaElement>;
  autoFocus?: boolean;
  /** A plain Enter also saves (selection note); Shift+Enter is always a new line. */
  enterSaves?: boolean;
  /** Empty text is also saved (region note: a mark without a note is valid); the empty-text hint is not drawn. */
  allowBlank?: boolean;
  onSave: () => void;
  onCancel: () => void;
  /** If given (an existing page note) the Delete button is shown. */
  onDelete?: () => void;
  /** Selection note: ember-paint picker. If not given (page note) there is no color row. */
  color?: HighlightColor;
  onColor?: (color: HighlightColor) => void;
  /** In a selection note, placement near the cursor/selection; if not given the CSS position is used. */
  placement?: NotePlacement;
  /** Extra attributes (smoke selectors: `data-bs-page-note-box`). */
  attrs?: Record<string, string>;
  /** Page note selection list: if given a list is drawn instead of the text field. */
  list?: ReactNode;
  onContainerKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  /**
   * "Similar marks" footer: by the note being written (and the quote), up to 3 similar
   * marks in other books. Rows are informational (no click-through: the note being written must not be lost); if there is no result
   * nothing is drawn. If not given there is no footer.
   */
  echo?: { ipc: Ipc; bookId: string };
}

const MARGIN_CSS_PX = 8;
const GAP_CSS_PX = 6;

export function NoteEditor({
  className,
  role,
  label,
  title,
  quote,
  icon,
  text,
  onText,
  textRef,
  autoFocus = false,
  enterSaves = false,
  allowBlank = false,
  onSave,
  onCancel,
  onDelete,
  color,
  onColor,
  placement,
  attrs,
  list,
  onContainerKeyDown,
  echo,
}: NoteEditorProps): ReactNode {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const blank = text.trim() === '' && !allowBlank;

  // Position: the box is measured and fit into the visible area (if it overflows the right/bottom edge it shifts left, if there is no room below it goes above
  // the selection). Runs before paint; on the first frame the box is briefly at its raw position.
  const px = placement?.x;
  const py = placement?.y;
  const ph = placement?.h;
  useLayoutEffect(() => {
    if (px === undefined || py === undefined || ph === undefined) return;
    const box = boxRef.current;
    if (box === null) return;
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    const left = Math.max(MARGIN_CSS_PX, Math.min(px, window.innerWidth - width - MARGIN_CSS_PX));
    let top = py + ph + GAP_CSS_PX;
    if (top + height + MARGIN_CSS_PX > window.innerHeight) {
      const above = py - height - GAP_CSS_PX;
      top =
        above >= MARGIN_CSS_PX
          ? above
          : Math.max(MARGIN_CSS_PX, window.innerHeight - height - MARGIN_CSS_PX);
    }
    setPos({ left, top });
  }, [px, py, ph]);

  const style: CSSProperties | undefined =
    placement === undefined
      ? undefined
      : pos !== null
        ? { left: pos.left, top: pos.top }
        : { left: placement.x, top: placement.y + placement.h };

  const onFieldKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!blank) onSave();
    } else if (event.key === 'Enter' && enterSaves && !event.shiftKey) {
      event.preventDefault();
      if (!blank) onSave();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };

  const headText = quote !== undefined && quote.trim() !== '' ? quote.trim() : (title ?? '');
  const hasQuote = quote !== undefined && quote.trim() !== '';

  return (
    <div
      ref={boxRef}
      className={`${className} bs-rd-nedit bs-panel`}
      data-note-color={color}
      role={role}
      aria-label={label}
      style={style}
      onKeyDown={onContainerKeyDown}
      {...attrs}
    >
      <div className="bs-rd-nedit-paper">
        <div className="bs-rd-nedit-head">
          <ThemedIcon name={icon} />
          {hasQuote ? (
            <p className="bs-rd-nedit-quote" data-bs-note-quote="" title={headText}>
              {headText}
            </p>
          ) : (
            <span className="bs-rd-nedit-title">{headText}</span>
          )}
        </div>

        {list !== undefined ? (
          list
        ) : (
          <>
            <textarea
              ref={textRef}
              className="bs-rd-note-input bs-rd-nedit-text"
              data-bs-note-text=""
              rows={4}
              value={text}
              autoFocus={autoFocus}
              aria-label={t('reader.noteField')}
              aria-describedby={blank ? NOTE_EMPTY_HINT_ID : undefined}
              placeholder={t('reader.notePlaceholder')}
              onChange={(event) => onText(event.target.value)}
              onKeyDown={onFieldKey}
            />
            {blank ? (
              <p
                className="bs-rd-nedit-hint"
                id={NOTE_EMPTY_HINT_ID}
                data-bs-hint=""
                role="status"
                aria-live="polite"
              >
                {t('reader.note.emptyHint')}
              </p>
            ) : (
              <p className="bs-rd-nedit-hint" data-bs-keys-hint="">
                {formatShortcutLabel(
                  t(enterSaves ? 'reader.note.keysEnter' : 'reader.note.keysCtrl'),
                )}
              </p>
            )}

            {echo === undefined ? null : (
              <EchoStrip
                ipc={echo.ipc}
                source={{
                  kind: 'draft',
                  bookId: echo.bookId,
                  text: `${quote ?? ''} ${text}`.trim(),
                }}
              />
            )}

            {color !== undefined && onColor !== undefined ? (
              <div className="bs-rd-nedit-colors">
                <div className="bs-rd-hlpick" role="group" aria-label={t('reader.hlColor')}>
                  {HIGHLIGHT_COLORS.map((value) => {
                    const colorLabel = t(HIGHLIGHT_LABEL_KEY[value]);
                    return (
                      <button
                        key={value}
                        type="button"
                        className="bs-rd-hl"
                        data-c={value}
                        data-bs-note-color={value}
                        title={colorLabel}
                        aria-label={colorLabel}
                        aria-pressed={value === color ? 'true' : 'false'}
                        aria-current={value === color ? 'true' : undefined}
                        onClick={() => onColor(value)}
                      >
                        <span className="bs-rd-hl-drop" data-c={value} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
                <span className="bs-rd-hl-cap">{t(HIGHLIGHT_LABEL_KEY[color])}</span>
              </div>
            ) : null}

            <div className="bs-rd-nedit-actions">
              {onDelete === undefined ? null : (
                <button
                  type="button"
                  className="bs-rd-cbtn bs-rd-cbtn-danger bs-rd-nbtn"
                  data-bs-note-delete=""
                  onClick={onDelete}
                >
                  {t('reader.note.delete')}
                </button>
              )}
              <span className="bs-rd-fsp" />
              <button
                type="button"
                className="bs-rd-cbtn bs-rd-nbtn"
                data-bs-note-cancel=""
                onClick={onCancel}
              >
                {t('reader.note.cancel')}
              </button>
              <button
                type="button"
                className="bs-rd-cbtn bs-rd-nbtn bs-rd-nbtn-save"
                data-bs-note-save=""
                disabled={blank}
                aria-describedby={blank ? NOTE_EMPTY_HINT_ID : undefined}
                onClick={onSave}
              >
                {t('reader.note.save')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
