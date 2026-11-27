/**
 * Region-note controller: on fixed-page formats (PDF, CBZ/CBR), mark a rectangular
 * region and attach a note to it.
 *
 * This hook holds ONLY reader behavior: whether the tool is on, the keyboard frame, the open note editor, save/delete.
 * Persistence and validation live in Rust (`annotation_create` + `validate_region_locator`); locators are built in
 * `readers/comic/region.ts` and `readers/pdf/region.ts`, geometry in `readers/region.ts`. Drawing is
 * `RegionLayer.tsx`; Reader only calls this hook and hands the result to that component.
 *
 * Keyboard (WCAG 2.1.1): `R` (tied to the single-key switch, Reader's `toggle-region` action) turns the tool on and puts
 * a 25% frame at the page center; arrows move it, `Shift`+arrows resize, `Enter` confirms, `Esc` cancels. While the
 * frame is open these keys are consumed in the capture phase: page turning and scrolling do not run.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { t } from '../../i18n';
import { isIpcError, type AnnotationSummary, type Ipc } from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import type { PageCrop, ReaderKind, ReaderPageView, Rect } from '../../readers/engine';
import { comicRegionLocatorJson } from '../../readers/comic/region';
import {
  pdfPageGeometry,
  pdfRegionLocatorJson,
  type PdfViewGeometrySource,
} from '../../readers/pdf/region';
import {
  keyFrameForCrop,
  nudgeRegion,
  regionNotesFromRows,
  regionPercents,
  type PageGeometry,
  type RegionNote,
} from '../../readers/region';
import type { ToastAction } from '../../shell/ui';
import {
  DEFAULT_HIGHLIGHT_COLOR,
  readLastHighlightColor,
  writeLastHighlightColor,
  type HighlightColor,
} from './highlightColors';

/**
 * Reads the `?region=<id>` parameter coming from the Notes screen once and removes it from the URL (so the
 * highlight does not repeat on return). Returns `null`/the read value if there is no parameter or the URL cannot be written.
 */
export function consumeRegionParam(): string | null {
  const params = new URLSearchParams(window.location.search);
  const value = params.get('region');
  if (value === null || value === '') return null;
  params.delete('region');
  try {
    window.history.replaceState(window.history.state, '', `?${params.toString()}`);
  } catch {
    // Restricted environment: the parameter stays in the address; the highlight is still shown once.
  }
  return value;
}

/** Diagnostic geometry (`page_size`, `rotation`) of the region locator from the rendered page. */
export function pageGeometryFor(kind: ReaderKind, view: ReaderPageView | null): PageGeometry {
  if (view === null || !(view.scale > 0)) return {};
  if (kind === 'pdf') return pdfPageGeometry(view as unknown as PdfViewGeometrySource);
  return { pageSize: { w: view.width / view.scale, h: view.height / view.scale } };
}

/** Region notes exist only for these engine families. */
export function regionSupportedFor(kind: ReaderKind): boolean {
  return kind === 'pdf' || kind === 'comic';
}

/** How long the highlight (region frame) stays emphasized when arriving from Notes. */
export const REGION_FLASH_MS = 2600;

/** State of the open note editor. `id === null`: a new region not yet written. */
export interface RegionEditorState {
  id: string | null;
  page: number;
  rect: Rect;
  text: string;
  color: HighlightColor;
  opener: HTMLElement | null;
}

export interface UseRegionNotesOptions {
  ipc: Pick<Ipc, 'call'>;
  bookId: string | null;
  /** `books.quick_hash`: the region note's `anchored_hash` and the "file changed" comparison. */
  bookHash: string;
  kind: ReaderKind;
  annotations: readonly AnnotationSummary[];
  /** Page where the keyboard frame goes (valid in single-page, visible in continuous mode, left page in spread mode). */
  currentPage: number;
  /** The page's `page_size` / `rotation` (locator diagnostic fields); empty if unknown. */
  geometryOf(page: number): PageGeometry;
  /** Refreshes the note list after a write (Reader `reloadAnnotationsRef`). */
  reload(): Promise<void>;
  toast(text: string, action?: ToastAction): void;
  /** Region id arriving from Notes (`?region=`): this region is briefly highlighted. */
  initialFlashId?: string | null;
  /** Active PDF margin crop: the `R` frame opens at the center of the visible window. */
  crop?: PageCrop | null;
}

export interface RegionNotesApi {
  supported: boolean;
  /** Tool on: dragging on the page draws a region; when off, text selection works as usual. */
  active: boolean;
  notes: readonly RegionNote[];
  bookHash: string;
  /** Keyboard frame (when open). */
  frame: { page: number; rect: Rect } | null;
  editor: RegionEditorState | null;
  /** Id of the briefly highlighted region. */
  flashId: string | null;
  /** `aria-live` announcement text. */
  liveText: string;
  /** `R` and "More > Region note": if the tool is off, turns it on and places a frame; if on, turns it off. */
  toggle(): void;
  /** Turns the tool off and discards the frame and draft. */
  deactivate(): void;
  /** When mouse drawing starts the keyboard frame is discarded (the tool stays on). */
  dropFrame(): void;
  /** Drag finished: if large enough the editor opens and the tool turns off. */
  completeDrag(page: number, rect: Rect): void;
  /** Open an existing region (view/edit). */
  openNote(id: string, opener: HTMLElement | null): void;
  setEditorText(text: string): void;
  setEditorColor(color: HighlightColor): void;
  saveEditor(): void;
  cancelEditor(): void;
  removeEditor(): void;
  announce(text: string): void;
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function errorCodeOf(error: unknown): string {
  return isIpcError(error) ? error.code : 'unknown';
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

export function useRegionNotes(options: UseRegionNotesOptions): RegionNotesApi {
  const { ipc, bookId, bookHash, kind, annotations, reload, toast } = options;
  const supported = regionSupportedFor(kind) && bookId !== null;

  const [active, setActive] = useState(false);
  const [frame, setFrame] = useState<{ page: number; rect: Rect } | null>(null);
  const [editor, setEditor] = useState<RegionEditorState | null>(null);
  const [flashId, setFlashId] = useState<string | null>(options.initialFlashId ?? null);
  const [liveText, setLiveText] = useState('');
  const [focusAfter, setFocusAfter] = useState<string | null>(null);

  const notes = useMemo(() => regionNotesFromRows(annotations), [annotations]);

  // Current values: so the capture listener and async save do not see a stale closure.
  const latest = useRef({ options, frame, editor, active, notes });
  latest.current = { options, frame, editor, active, notes };

  const announce = useCallback((text: string): void => {
    // Cleared first so a screen reader re-reads identical consecutive text.
    setLiveText('');
    window.setTimeout(() => setLiveText(text), 30);
  }, []);

  const deactivate = useCallback((): void => {
    setActive(false);
    setFrame(null);
  }, []);

  const toggle = useCallback((): void => {
    if (!supported) return;
    if (latest.current.active) {
      setActive(false);
      setFrame(null);
      announce(t('region.off'));
      return;
    }
    const page = latest.current.options.currentPage;
    setEditor(null);
    setActive(true);
    setFrame({ page, rect: keyFrameForCrop(latest.current.options.crop) });
    announce(t('region.kbd.on', { page }));
  }, [announce, supported]);

  const dropFrame = useCallback((): void => setFrame(null), []);

  const completeDrag = useCallback((page: number, rect: Rect): void => {
    setActive(false);
    setFrame(null);
    setEditor({
      id: null,
      page,
      rect,
      text: '',
      color: readLastHighlightColor(),
      opener: null,
    });
  }, []);

  const openNote = useCallback((id: string, opener: HTMLElement | null): void => {
    const entry = latest.current.notes.find((candidate) => candidate.id === id);
    if (entry === undefined) return;
    setActive(false);
    setFrame(null);
    setEditor({
      id: entry.id,
      page: entry.page,
      rect: entry.rect,
      text: entry.note ?? '',
      color: (entry.color as HighlightColor | null) ?? DEFAULT_HIGHLIGHT_COLOR,
      opener,
    });
  }, []);

  const setEditorText = useCallback((text: string): void => {
    setEditor((current) => (current === null ? null : { ...current, text }));
  }, []);
  const setEditorColor = useCallback((color: HighlightColor): void => {
    setEditor((current) => (current === null ? null : { ...current, color }));
  }, []);

  const failed = useCallback(
    (error: unknown): void => {
      const code = errorCodeOf(error);
      document.documentElement.dataset.bsError = code;
      toast(t(errorKeyOf(code)));
    },
    [toast],
  );

  const cancelEditor = useCallback((): void => {
    const current = latest.current.editor;
    setEditor(null);
    // Focus returns to the control that opened it; a new region has no opener, so focus stays on the page.
    if (current?.opener?.isConnected === true) current.opener.focus();
  }, []);

  const saveEditor = useCallback((): void => {
    const current = latest.current.editor;
    if (current === null) return;
    const note = current.text.trim() === '' ? null : current.text.trim();
    void (async () => {
      try {
        if (current.id === null) {
          const geometry = latest.current.options.geometryOf(current.page);
          const locator_json =
            kind === 'comic'
              ? comicRegionLocatorJson(current.page, current.rect, geometry)
              : pdfRegionLocatorJson(current.page, current.rect, geometry);
          const created = await ipc.call('annotation_create', {
            input: {
              book_id: bookId ?? '',
              kind: 'region',
              color: current.color,
              quote: null,
              note,
              locator_json,
              anchored_hash: bookHash,
            },
          });
          writeLastHighlightColor(current.color);
          setFocusAfter(created.id);
        } else {
          await ipc.call('annotation_update', { id: current.id, note });
          setFocusAfter(current.id);
        }
      } catch (error: unknown) {
        failed(error);
        return;
      }
      setEditor(null);
      try {
        await reload();
      } catch (error: unknown) {
        failed(error);
        return;
      }
      toast(t('region.saved'));
    })();
  }, [bookHash, bookId, failed, ipc, kind, reload, toast]);

  const removeEditor = useCallback((): void => {
    const current = latest.current.editor;
    if (current === null || current.id === null) return;
    const id = current.id;
    void (async () => {
      try {
        await ipc.call('annotation_delete', { id });
      } catch (error: unknown) {
        failed(error);
        return;
      }
      setEditor(null);
      try {
        await reload();
      } catch (error: unknown) {
        failed(error);
        return;
      }
      toast(t('region.deleted'), {
        label: t('toast.undo'),
        onAction: () => {
          void (async () => {
            try {
              await ipc.call('annotation_restore', { id });
              await reload();
            } catch (error: unknown) {
              failed(error);
            }
          })();
        },
      });
    })();
  }, [failed, ipc, reload, toast]);

  // Keyboard path: while the frame is open, arrows/Enter/Esc are consumed in the capture phase (shadowing page turning).
  useEffect(() => {
    if (!supported) return;
    const onKey = (event: KeyboardEvent): void => {
      const state = latest.current;
      if (state.editor !== null || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTextEntry(event.target)) return;
      if (document.querySelector('dialog[open]') !== null) return;
      const current = state.frame;
      if (current !== null) {
        if (ARROWS.has(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          const rect = nudgeRegion(
            current.rect,
            event.key as 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
            event.shiftKey,
          );
          setFrame({ page: current.page, rect });
          const p = regionPercents(rect);
          announce(t('region.kbd.pos', { x: p.x, y: p.y, w: p.w, h: p.h }));
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          completeDrag(current.page, current.rect);
          return;
        }
      }
      if (event.key === 'Escape' && state.active) {
        // An open menu/dialog handles its own Esc.
        if (document.querySelector('[role="menu"]') !== null) return;
        event.preventDefault();
        event.stopPropagation();
        deactivate();
        announce(t('region.off'));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [announce, completeDrag, deactivate, supported]);

  // Open state is dropped when the book/format changes.
  useEffect(() => {
    if (supported) return;
    setActive(false);
    setFrame(null);
    setEditor(null);
  }, [supported]);

  // The highlight fades after a short time; `?region=` from Notes is consumed once.
  useEffect(() => {
    if (flashId === null) return;
    const timer = window.setTimeout(() => setFlashId(null), REGION_FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flashId]);

  // After a write, focus the button of the new/edited region (it appears in the DOM when the list refreshes).
  useEffect(() => {
    if (focusAfter === null) return;
    if (!notes.some((entry) => entry.id === focusAfter)) return;
    const node = Array.from(document.querySelectorAll<HTMLElement>('[data-bs-region-id]')).find(
      (candidate) => candidate.dataset.bsRegionId === focusAfter,
    );
    node?.focus();
    setFocusAfter(null);
  }, [focusAfter, notes]);

  return {
    supported,
    active: supported && active,
    notes,
    bookHash,
    frame: supported ? frame : null,
    editor: supported ? editor : null,
    flashId,
    liveText,
    toggle,
    deactivate,
    dropFrame,
    completeDrag,
    openNote,
    setEditorText,
    setEditorColor,
    saveEditor,
    cancelEditor,
    removeEditor,
    announce,
  };
}
