/**
 * Region-note layer: region frames over the page, the drawing surface, the keyboard
 * frame and the note editor.
 *
 * Structure:
 * - `RegionPageOverlay` is the layer of a SINGLE page: that page's region notes, when on the drawing surface and keyboard
 *   frame. Positions are bound to the page box as a PERCENT (`regionPercentStyle`): there is no separate computation for zoom, spread,
 *   right-to-left and continuous mode.
 * - `RegionLayer` is the shell wired to Reader: in single/spread mode it portals the layer into the page containers (`host`) the engine
 *   drew, in continuous mode `ContinuousView` draws the layer in its own page box
 *   (`renderPageOverlay`); it draws the note editor and the screen-reader announcement.
 *
 * Interaction contract: while the tool is OFF the layer does not capture mouse events (text selection and page turning work
 * as usual; only the region buttons are clickable). While the tool is ON the drawing surface covers the page and takes the drag.
 * A region is clamped to a single page: a drag does not spill outside the page it started on.
 *
 * No embedded text; colors and sizes are in the `--bs-*` tokens in `reader.css`.
 */

import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { t } from '../../i18n';
import {
  isUsableRegion,
  pointInBox,
  rectFromPoints,
  regionPercentStyle,
  regionsOnPage,
  type RegionNote,
} from '../../readers/region';
import type { ReaderPageView, Rect } from '../../readers/engine';
import { DEFAULT_HIGHLIGHT_COLOR, HIGHLIGHT_LABEL_KEY, isHighlightColor } from './highlightColors';
import { NoteEditor } from './NoteEditor';
import type { RegionNotesApi } from './useRegionNotes';

/** Page container the engine drew in single/spread mode (`ReaderPageView.container`). */
export interface RegionHost {
  page: number;
  container: HTMLElement;
  /** Page view: the locator's `page_size`/`rotation` diagnostic fields are read from here. */
  view: ReaderPageView;
}

function colorLabel(color: string | null): string {
  return t(HIGHLIGHT_LABEL_KEY[isHighlightColor(color) ? color : DEFAULT_HIGHLIGHT_COLOR]);
}

function noteSnippet(note: string | null): string {
  const line = (note ?? '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== '');
  return line === undefined ? '' : line.slice(0, 80);
}

/** Accessible name of a region frame: the color meaning, the page and (if any) the start of the note. */
function regionLabel(entry: RegionNote, stale: boolean): string {
  const snippet = noteSnippet(entry.note);
  const base =
    snippet === ''
      ? t('region.label', { color: colorLabel(entry.color), page: entry.page })
      : t('region.label.noted', {
          color: colorLabel(entry.color),
          page: entry.page,
          note: snippet,
        });
  return stale ? `${base}. ${t('region.stale')}` : base;
}

export interface RegionPageOverlayProps {
  api: RegionNotesApi;
  page: number;
}

/** The region layer of a single page. Placed inside or over the page container (positioned); `inset: 0`. */
export function RegionPageOverlay({ api, page }: RegionPageOverlayProps): ReactNode {
  const onPage = regionsOnPage(api.notes, page);
  const frame = api.frame !== null && api.frame.page === page ? api.frame.rect : null;
  const [draft, setDraft] = useState<Rect | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const { active } = api;

  // When the tool closes (Esc, confirm) an unfinished drawing is discarded.
  useEffect(() => {
    if (active) return;
    startRef.current = null;
    setDraft(null);
  }, [active]);

  if (onPage.length === 0 && frame === null && !active) return null;

  const boxOf = (event: ReactPointerEvent<HTMLElement>): DOMRect =>
    event.currentTarget.getBoundingClientRect();

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const point = pointInBox(event.clientX, event.clientY, boxOf(event));
    if (point === null) return;
    // Do not start text selection and page-click behavior.
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    startRef.current = point;
    api.dropFrame();
    setDraft(rectFromPoints(point, point));
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const start = startRef.current;
    if (start === null) return;
    const point = pointInBox(event.clientX, event.clientY, boxOf(event));
    if (point !== null) setDraft(rectFromPoints(start, point));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const start = startRef.current;
    startRef.current = null;
    if (start === null) return;
    const point = pointInBox(event.clientX, event.clientY, boxOf(event));
    setDraft(null);
    if (point === null) return;
    const rect = rectFromPoints(start, point);
    if (isUsableRegion(rect)) api.completeDrag(page, rect);
  };

  const onPointerCancel = (): void => {
    startRef.current = null;
    setDraft(null);
  };

  return (
    <div className="bs-rd-region-layer" data-bs-region-layer={page}>
      {onPage.map((entry) => {
        const stale = api.bookHash !== '' && entry.anchored_hash !== api.bookHash;
        return (
          <button
            key={entry.id}
            type="button"
            className="bs-rd-region"
            data-bs-region-id={entry.id}
            data-c={entry.color ?? 'yellow'}
            data-note={noteSnippet(entry.note) === '' ? undefined : '1'}
            data-stale={stale ? '1' : undefined}
            data-flash={api.flashId === entry.id ? '1' : undefined}
            style={regionPercentStyle(entry.rect)}
            aria-label={regionLabel(entry, stale)}
            aria-haspopup="dialog"
            onClick={(event) => api.openNote(entry.id, event.currentTarget)}
          />
        );
      })}
      {frame === null ? null : (
        <div
          className="bs-rd-region bs-rd-region-draft bs-rd-region-frame"
          data-bs-region-frame={page}
          role="group"
          aria-label={t('region.frame.label', { page })}
          style={regionPercentStyle(frame)}
        />
      )}
      {draft === null ? null : (
        <div
          className="bs-rd-region bs-rd-region-draft"
          data-bs-region-draft=""
          aria-hidden="true"
          style={regionPercentStyle(draft)}
        />
      )}
      {active ? (
        <div
          className="bs-rd-region-capture"
          data-bs-region-capture={page}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        />
      ) : null}
    </div>
  );
}

export interface RegionLayerProps {
  api: RegionNotesApi;
  /** Page containers drawn in single/spread mode; skipped in continuous mode. */
  hosts: readonly RegionHost[];
  /** Continuous mode: `ContinuousView` draws the layer, there is no portal here. */
  continuous: boolean;
}

export function RegionLayer({ api, hosts, continuous }: RegionLayerProps): ReactNode {
  const editor = api.editor;
  return (
    <>
      {continuous
        ? null
        : hosts.map((host) =>
            createPortal(
              <RegionPageOverlay api={api} page={host.page} />,
              host.container,
              `region-${host.page}`,
            ),
          )}
      <div
        className="bs-rd-visually-hidden"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-bs-region-live=""
      >
        {api.liveText}
      </div>
      {editor === null ? null : (
        <NoteEditor
          className="bs-rd-pagenote"
          role="dialog"
          label={t('region.editor.label')}
          title={t('region.editor.title', { page: editor.page })}
          icon="pagenote"
          attrs={{ 'data-bs-region-box': '' }}
          text={editor.text}
          onText={api.setEditorText}
          autoFocus
          allowBlank
          color={editor.id === null ? editor.color : undefined}
          onColor={editor.id === null ? api.setEditorColor : undefined}
          onSave={api.saveEditor}
          onCancel={api.cancelEditor}
          onDelete={editor.id === null ? undefined : api.removeEditor}
          onContainerKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              api.cancelEditor();
            }
          }}
        />
      )}
    </>
  );
}
