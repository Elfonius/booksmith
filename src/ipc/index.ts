import { invoke, type InvokeArgs } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { tr } from '../i18n/tr';
import { fold } from '../readers/pdf/fold';
import { parseRegionRect } from '../readers/region';
import type { CallMap, EventName } from './contract';
import type { AnnotationHit } from './generated/AnnotationHit';
import type { AnnotationSummary } from './generated/AnnotationSummary';
import type { AppInfo } from './generated/AppInfo';
import type { BackupSummary } from './generated/BackupSummary';
import type { BookDetail } from './generated/BookDetail';
import type { BookEditDetails } from './generated/BookEditDetails';
import type { BookPreferencesSummary } from './generated/BookPreferencesSummary';
import type { BookSummary } from './generated/BookSummary';
import type { ConnectionTestResult } from './generated/ConnectionTestResult';
import type { MemoryChunk } from './generated/MemoryChunk';
import type { MemoryContext } from './generated/MemoryContext';
import type { ExportAnnotation } from './generated/ExportAnnotation';
import type { ExportBook } from './generated/ExportBook';
import type { ExportDoc } from './generated/ExportDoc';
import type { ExportProgress } from './generated/ExportProgress';
import type { ImportReport } from './generated/ImportReport';
import type { IpcError } from './generated/IpcError';
import type { KeyStatus } from './generated/KeyStatus';
import type { NetworkClass } from './generated/NetworkClass';
import type { MemBackupTrace } from './generated/MemBackupTrace';
import type { MemLineInput } from './generated/MemLineInput';
import type { MemLineSummary } from './generated/MemLineSummary';
import type { MemLinkSummary } from './generated/MemLinkSummary';
import type { MemPageDetail } from './generated/MemPageDetail';
import type { MemPageInput } from './generated/MemPageInput';
import type { MemPageSummary } from './generated/MemPageSummary';
import type { MemSearchHit } from './generated/MemSearchHit';
import type { MemSuggestionInput } from './generated/MemSuggestionInput';
import type { MemSuggestionSummary } from './generated/MemSuggestionSummary';
import type { OpenFileEvent } from './generated/OpenFileEvent';
import type { ProgressSummary } from './generated/ProgressSummary';
import type { ProviderEntry } from './generated/ProviderEntry';
import type { ProviderModelList } from './generated/ProviderModelList';
import type { ProviderProfile } from './generated/ProviderProfile';
import type { ReadingSessionSummary } from './generated/ReadingSessionSummary';
import type { ResumeContext } from './generated/ResumeContext';
import type { SeriesGroup } from './generated/SeriesGroup';
import type { SettingSummary } from './generated/SettingSummary';
import type { ShelfSummary } from './generated/ShelfSummary';
import { createPortableMock, type PortableMockProbe, type PortableMockSeed } from './portableMock';
import { mockWorkshopState, workshopInvalid } from './workshopMock';
import {
  mockBookPage,
  mockBookPages,
  mockEchoes,
  mockJournal,
  type NotebookMockInput,
} from './notebookMock';
import type { NotebookMirrorStatus } from './generated/NotebookMirrorStatus';

export { EVENTS } from './contract';
export type { CallMap, EventName } from './contract';
export type { AnnotationHit } from './generated/AnnotationHit';
export type { AnnotationInput } from './generated/AnnotationInput';
export type { AnnotationSummary } from './generated/AnnotationSummary';
export type { AppInfo } from './generated/AppInfo';
export type { BackupSummary } from './generated/BackupSummary';
export type { BookDetail } from './generated/BookDetail';
export type { BookEditDetails } from './generated/BookEditDetails';
export type { BookPreferencesInput } from './generated/BookPreferencesInput';
export type { BookPreferencesSummary } from './generated/BookPreferencesSummary';
export type { BookRemoveResult } from './generated/BookRemoveResult';
export type { BookSummary } from './generated/BookSummary';
export type { BookTotalSummary } from './generated/BookTotalSummary';
export type { DailyReadingSummary } from './generated/DailyReadingSummary';
export type { ChatMessage } from './generated/ChatMessage';
export type { ChatRole } from './generated/ChatRole';
export type { Citation } from './generated/Citation';
export type { CompletionRequest } from './generated/CompletionRequest';
export type { CompletionResult } from './generated/CompletionResult';
export type { NotFoundReason } from './generated/NotFoundReason';
export type { ConnectionTestResult } from './generated/ConnectionTestResult';
export type { ContextChunk } from './generated/ContextChunk';
export type { AnswerKind } from './generated/AnswerKind';
export type { AnswerSegment } from './generated/AnswerSegment';
export type { MemoryChunk } from './generated/MemoryChunk';
export type { MemoryContext } from './generated/MemoryContext';
export type { SourceKind } from './generated/SourceKind';
export type { KeyStatus } from './generated/KeyStatus';
export type { NetworkClass } from './generated/NetworkClass';
export type { ProviderEntry } from './generated/ProviderEntry';
export type { ProviderFamily } from './generated/ProviderFamily';
export type { ProviderModelList } from './generated/ProviderModelList';
export type { ProviderProfile } from './generated/ProviderProfile';
export type { TokenUsage } from './generated/TokenUsage';
export type { ExportAnnotation } from './generated/ExportAnnotation';
export type { ExportBook } from './generated/ExportBook';
export type { ExportDoc } from './generated/ExportDoc';
export type { ExportProgress } from './generated/ExportProgress';
export type { ImportReport } from './generated/ImportReport';
export type { IpcError } from './generated/IpcError';
export type { LibraryPage } from './generated/LibraryPage';
export type { LibraryRootInfo } from './generated/LibraryRootInfo';
export type { RelinkSuggestion } from './generated/RelinkSuggestion';
export type { RestorePreview } from './generated/RestorePreview';
export type { RestoreResult } from './generated/RestoreResult';
export type { RootNewFound } from './generated/RootNewFound';
export type { RootsJobStatus } from './generated/RootsJobStatus';
export type { ScanSample } from './generated/ScanSample';
export type { ScanSummary } from './generated/ScanSummary';
export type { MemBackupPurgeResult } from './generated/MemBackupPurgeResult';
export type { MemBackupTrace } from './generated/MemBackupTrace';
export type { MemCitationInput } from './generated/MemCitationInput';
export type { MemCitationSummary } from './generated/MemCitationSummary';
export type { MemForgetReceipt } from './generated/MemForgetReceipt';
export type { MemLineEditInput } from './generated/MemLineEditInput';
export type { MemLineInput } from './generated/MemLineInput';
export type { MemLineSummary } from './generated/MemLineSummary';
export type { MemLinkSummary } from './generated/MemLinkSummary';
export type { MemPageDetail } from './generated/MemPageDetail';
export type { MemPageInput } from './generated/MemPageInput';
export type { MemPageSummary } from './generated/MemPageSummary';
export type { MemReconcileEntry } from './generated/MemReconcileEntry';
export type { MemReconcileReport } from './generated/MemReconcileReport';
export type { MemSearchHit } from './generated/MemSearchHit';
export type { MemSuggestionInput } from './generated/MemSuggestionInput';
export type { MemSuggestionSummary } from './generated/MemSuggestionSummary';
export type { OpenFileEvent } from './generated/OpenFileEvent';
export type { ProgressSummary } from './generated/ProgressSummary';
export type { ReadingSessionSummary } from './generated/ReadingSessionSummary';
export type { NotebookBookPage } from './generated/NotebookBookPage';
export type { NotebookBookRow } from './generated/NotebookBookRow';
export type { NotebookEcho } from './generated/NotebookEcho';
export type { NotebookGroup } from './generated/NotebookGroup';
export type { NotebookJournalDay } from './generated/NotebookJournalDay';
export type { NotebookJournalEntry } from './generated/NotebookJournalEntry';
export type { NotebookMark } from './generated/NotebookMark';
export type { NotebookMirrorStatus } from './generated/NotebookMirrorStatus';
export type { ResumeContext } from './generated/ResumeContext';
export type { ResumeNote } from './generated/ResumeNote';
export type { SeriesGroup } from './generated/SeriesGroup';
export type { SeriesMember } from './generated/SeriesMember';
export type { SettingSummary } from './generated/SettingSummary';
export type { ShelfSummary } from './generated/ShelfSummary';
export type { ForgedBook } from './generated/ForgedBook';
export type { WorkshopQuote } from './generated/WorkshopQuote';
export type { WorkshopRequest } from './generated/WorkshopRequest';
export type { WorkshopState } from './generated/WorkshopState';

/**
 * The only surface through which React talks to Tauri. It has two implementations:
 * `tauri` (real) and `mock` (in memory). Types are generated from Rust under
 * `src/ipc/generated/`; no types are hand-written here.
 *
 * `args` is a conditional rest tuple: commands whose argument is `void` (today
 * `app_info`, `recent_books`) are called as `call('app_info')`; for commands
 * with an argument the second parameter stays required.
 */
export type CallArgs<K extends keyof CallMap> = CallMap[K]['args'] extends void
  ? []
  : [args: CallMap[K]['args']];

/**
 * File picker options. Labels come from the UI language (no embedded text);
 * the extension list is the books the protocol supports.
 */
export interface PickBookOptions {
  /** Title of the native window. */
  title: string;
  /** Label of the filter group ("Books"/"Kitaplar"). */
  filterName: string;
}

/**
 * Extensions shown in the file picker: the **single source of formats that can actually be opened**
 * (same as Rust's `SUPPORTED_EXT`, `src-tauri/src/paths.rs`). Only formats with a working
 * reader are listed; a new format is enabled here and in Rust together (`docs/architecture.md`
 * "adding a format"). The library filter, empty-state text and statistics derive from this list.
 */
export const BOOK_PICKER_EXTENSIONS = ['pdf', 'epub', 'cbz', 'cbr', 'txt', 'md', 'docx'] as const;

/** Folder picker options (window title only; no filter). */
export interface PickFolderOptions {
  title: string;
}

/** Shared options of the open-file dialog (the extension list comes from the caller). */
export interface PickOpenOptions extends PickBookOptions {
  extensions: readonly string[];
}

/** Save dialog options; `defaultPath` only carries the suggested name. */
export interface PickSaveOptions extends PickBookOptions {
  extensions: readonly string[];
  defaultPath?: string;
}

export interface Ipc {
  call<K extends keyof CallMap>(name: K, ...args: CallArgs<K>): Promise<CallMap[K]['result']>;
  on(event: EventName, cb: (payload: unknown) => void): Promise<() => void>;
  /**
   * Native file picker. Returns the selected **full path**, or `null` on cancel.
   * The path is untrusted input: it enters the library only through `open_picked_path`
   * (UNC/device rejection, extension check, I/O last).
   */
  pickBookFile(options: PickBookOptions): Promise<string | null>;
  /**
   * Generic open dialog: for non-book files such as an import source.
   * Returns the selected full path or `null` on cancel. Path validation is in the Rust command.
   */
  pickOpenFile(options: PickOpenOptions): Promise<string | null>;
  /**
   * Save dialog: export target. Returns the selected full path or
   * `null` on cancel; overwrite confirmation is in the operating system's dialog.
   */
  pickSaveFile(options: PickSaveOptions): Promise<string | null>;
  /**
   * Folder picker: "Add folder". Returns the selected full path or `null` on cancel. The path is untrusted input:
   * `roots_scan_start` validates before I/O (UNC/device/stream rejection).
   */
  pickFolder(options: PickFolderOptions): Promise<string | null>;
}

/** Narrows the error body from Tauri to `IpcError` (no `any`). */
export function isIpcError(value: unknown): value is IpcError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate: Record<string, unknown> = value as Record<string, unknown>;
  return typeof candidate.code === 'string' && typeof candidate.message === 'string';
}

function toIpcError(thrown: unknown): IpcError {
  if (isIpcError(thrown)) return thrown;
  return { code: 'unknown', message: String(thrown) };
}

/** Locator types accepted by Rust `validate_locator_json` (fixed-page engines + text engine). */
const READER_LOCATOR_TYPES: readonly string[] = ['pdf', 'comic', 'text', 'epub'];

/**
 * **Minimal** shape check of the locator envelope: `v: 1`,
 * `type: 'pdf' | 'comic'`, integer `page >= 1`; `ratio` 0..1 if present; a comic
 * has no text selection (`segments`, `quote`).
 *
 * The real validation is in Rust (`src-tauri/src/reader.rs`,
 * `validate_locator_json`); this twin exists only so the mock adapter
 * behaves like the real command. The full rule set (rect 0..1, page_size) is not
 * repeated here — there must not be a second source of truth.
 */
export function isReaderLocatorJson(json: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return false;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const locator = value as Record<string, unknown>;
  if (
    locator.v !== 1 ||
    typeof locator.type !== 'string' ||
    !READER_LOCATOR_TYPES.includes(locator.type)
  ) {
    return false;
  }
  if (
    locator.ratio !== undefined &&
    (typeof locator.ratio !== 'number' || !(locator.ratio >= 0 && locator.ratio <= 1))
  ) {
    return false;
  }
  if (locator.type === 'epub') {
    const spine = locator.spine;
    const start = locator.start;
    const end = locator.end;
    if (
      typeof spine !== 'number' ||
      !Number.isInteger(spine) ||
      spine < 1 ||
      typeof start !== 'number' ||
      !Number.isInteger(start) ||
      start < 0 ||
      typeof end !== 'number' ||
      !Number.isInteger(end) ||
      end < start ||
      'page' in locator ||
      'segments' in locator
    ) {
      return false;
    }
    return true;
  }
  if (typeof locator.page !== 'number' || !Number.isInteger(locator.page) || locator.page < 1) {
    return false;
  }
  if (locator.type === 'comic' && ('segments' in locator || 'quote' in locator)) return false;
  if (locator.type === 'text' && ('start' in locator || 'end' in locator)) {
    const start = locator.start;
    const end = locator.end;
    if (
      typeof start !== 'number' ||
      !Number.isInteger(start) ||
      start < 0 ||
      typeof end !== 'number' ||
      !Number.isInteger(end) ||
      end < start
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Upper limit of note text, in bytes (Rust `booksmith_core::export::MAX_TEXT_BYTES`; same as export
 * validation). The real check is in Rust; this is only the mock twin.
 */
const NOTE_MAX_BYTES = 100 * 1024;

/**
 * Keys allowed in a page note locator (Rust `PAGE_NOTE_LOCATOR_KEYS`,
 * `src-tauri/src/reader.rs`): only page identity and size; selection fields
 * (`segments`, `quote`, `prefix`, `suffix`, `rects`...) do not enter a page note.
 */
const PAGE_NOTE_LOCATOR_KEYS: readonly string[] = [
  'v',
  'type',
  'page',
  'page_label',
  'page_size',
  'rotation',
];
const EPUB_PAGE_NOTE_LOCATOR_KEYS: readonly string[] = ['v', 'type', 'spine', 'start', 'end'];

/** Is the locator JSON page/section only? Twin of Rust `validate_page_only_locator`. */
function isPageOnlyLocator(json: string): boolean {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const type = (value as { type?: unknown }).type;
    const allowed = type === 'epub' ? EPUB_PAGE_NOTE_LOCATOR_KEYS : PAGE_NOTE_LOCATOR_KEYS;
    return Object.keys(value).every((key) => allowed.includes(key));
  } catch {
    return false;
  }
}

/**
 * Region note rule, twin of Rust `validate_region_locator`: `kind='region'` is written only with a `pdf`/`comic`
 * locator and a valid `region` rectangle and carries no text selection; other kinds cannot carry `region`.
 */
function isRegionKindConsistent(kind: string, json: string): boolean {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const locator = value as Record<string, unknown>;
    if (kind !== 'region') return !('region' in locator);
    return (
      (locator.type === 'pdf' || locator.type === 'comic') &&
      parseRegionRect(locator.region) !== null &&
      !('segments' in locator) &&
      (locator.quote === undefined || locator.quote === null)
    );
  } catch {
    return false;
  }
}

/** Page number in the locator JSON (`null` if absent). */
function locatorPage(json: string): number | null {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== 'object' || value === null) return null;
    const parsed = value as { page?: unknown; spine?: unknown };
    const page = parsed.page ?? parsed.spine;
    return typeof page === 'number' ? page : null;
  } catch {
    return null;
  }
}

/**
 * Note text rule (twin of Rust `normalize_note`; a single definition for create and update):
 * text consisting only of whitespace is "no note" (`null`); the whitespace definition is the same Unicode `White_Space`
 * as Rust `str::trim` (not JS `trim()`, which also strips U+FEFF).
 * The whitespace check comes before the length check; length is counted in bytes (UTF-8).
 */
function normalizeNote(note: string | null | undefined): string | null {
  if (note === null || note === undefined) return null;
  if (/^\p{White_Space}*$/u.test(note)) return null;
  if (new TextEncoder().encode(note).length > NOTE_MAX_BYTES) {
    throw mockInvalidArgument('The note is too long.');
  }
  return note;
}

/**
 * Pickers are **on the Rust side**: the renderer never sees a raw path, only gets a single-use
 * token. The `dialog:allow-open/save` permission is no longer needed.
 */
export function pickedPathFrom(result: unknown): string | null {
  if (typeof result === 'string' && result.length > 0) return result;
  if (Array.isArray(result)) {
    const first: unknown = result[0];
    if (typeof first === 'string' && first.length > 0) return first;
  }
  return null;
}

/** Book picker: Rust `pick_book`; the returned value is an opaque token. */
async function invokeBookPicker(options: PickBookOptions): Promise<string | null> {
  const result: unknown = await invoke('pick_book', {
    title: options.title,
    filterName: options.filterName,
  });
  return pickedPathFrom(result);
}

/** JSON import source picker: Rust `pick_import_file`. */
async function invokeImportPicker(options: PickOpenOptions): Promise<string | null> {
  const result: unknown = await invoke('pick_import_file', {
    title: options.title,
    filterName: options.filterName,
  });
  return pickedPathFrom(result);
}

/** Folder picker: Rust `pick_folder`; the returned value is an opaque token. */
async function invokeFolderPicker(options: PickFolderOptions): Promise<string | null> {
  const result: unknown = await invoke('pick_folder', { title: options.title });
  return pickedPathFrom(result);
}

/** Save dialog: Rust `pick_export_file`; the format is derived from the extension. */
async function invokeSavePicker(options: PickSaveOptions): Promise<string | null> {
  const extension = options.extensions[0] === 'md' ? 'markdown' : 'json';
  const result: unknown = await invoke('pick_export_file', {
    format: extension,
    title: options.title,
    filterName: options.filterName,
    defaultName: options.defaultPath ?? null,
  });
  return pickedPathFrom(result);
}

/** Real adapter: commands and events through `@tauri-apps/api`. */
export function createTauriIpc(): Ipc {
  return {
    async call<K extends keyof CallMap>(
      name: K,
      ...args: CallArgs<K>
    ): Promise<CallMap[K]['result']> {
      try {
        // The rest type is conditional; the value is taken as `unknown` here (no `any`).
        const payload: unknown = (args as unknown[])[0];
        const result: unknown = await invoke(String(name), payload as InvokeArgs | undefined);
        return result as CallMap[K]['result'];
      } catch (thrown: unknown) {
        throw toIpcError(thrown);
      }
    },
    async on(event, cb) {
      return listen(event, (tauriEvent) => {
        cb(tauriEvent.payload);
      });
    },
    async pickBookFile(options) {
      try {
        return await invokeBookPicker(options);
      } catch (thrown: unknown) {
        throw toIpcError(thrown);
      }
    },
    async pickOpenFile(options) {
      try {
        return await invokeImportPicker(options);
      } catch (thrown: unknown) {
        throw toIpcError(thrown);
      }
    },
    async pickSaveFile(options) {
      try {
        return await invokeSavePicker(options);
      } catch (thrown: unknown) {
        throw toIpcError(thrown);
      }
    },
    async pickFolder(options) {
      try {
        return await invokeFolderPicker(options);
      } catch (thrown: unknown) {
        throw toIpcError(thrown);
      }
    },
  };
}

export interface MockIpcSeed extends PortableMockSeed {
  appInfo?: AppInfo;
  /**
   * The list returned by the `recent_books` mock. The same books count as `origin='library'` in the `library_books`
   * mock and are paged in the same order as Rust
   * (`last_opened_at DESC NULLS LAST, added_at DESC, id`).
   */
  books?: BookSummary[];
  /**
   * Only books that arrived via "Open with" (`origin='opened'`): `book_get`
   * knows them, `library_books` does not list them (same contract as Rust).
   */
  openedBooks?: BookSummary[];
  /**
   * Path -> book summary mapping for the `open_path` mock. `BookSummary` deliberately
   * carries no file path; so the matching key is kept separate.
   */
  booksByPath?: Record<string, BookSummary>;
  /** Initial notes of the `annotation_list` mock. */
  annotations?: AnnotationSummary[];
  /** Initial progress of the `progress_get` mock, keyed by `book_id`. */
  progress?: Record<string, ProgressSummary>;
  /** Path returned by the `pickBookFile`/`pickOpenFile` mock; default `null` (cancel). */
  pickedPath?: string | null;
  /** Target path returned by the `pickSaveFile` mock; default `null` (cancel). */
  pickedSavePath?: string | null;
  /** Folder path returned by the `pickFolder` mock; default `null` (cancel). */
  pickedFolder?: string | null;
  /** List of the `backups_list` mock; empty by default. */
  backups?: BackupSummary[];
  /** `take_pending_events` mock queue. */
  pendingEvents?: OpenFileEvent[];
  /**
   * Book id -> page texts for the `text_info`/`text_page` mock. If empty,
   * the text command returns `mock/no-book` (no made-up content).
   */
  textPages?: Record<string, string[]>;
  /** Book id -> chapters for the `epub_info`/`epub_chapter` mock. */
  epubChapters?: Record<string, { href: string; html: string }[]>;
  /** Apprentice notebook mock pages; empty notebook if absent. */
  memoryPages?: MemPageDetail[];
  /** Initial pending suggestion queue. */
  memorySuggestions?: MemSuggestionSummary[];
  /** Backup traces returned by the `mem_forget_backup_scan` mock. */
  memoryBackupTraces?: MemBackupTrace[];
  /**
   * `furthest_read` limit of the `ai_complete` mock: book id -> furthest `ord`. The text of a book
   * with no record is not sent (same closed default as Rust).
   */
  furthestRead?: Record<string, number>;
  /**
   * Memory snippets returned by the `ai_memory_context` mock (selection is local in Rust; the mock only gives a
   * fixed list). Each snippet obeys its own book's `furthestRead` limit.
   */
  aiMemory?: MemoryChunk[];
  /**
   * Model list returned by the `ai_models_list` mock (provider id -> names).
   * If not provided a fixed synthetic list is returned; the mock never touches the network.
   */
  aiModels?: Record<string, string[]>;
}

/** Typed error the mock throws for an unknown path. */
function mockNoBookError(): IpcError {
  return {
    code: 'mock/no-book',
    message: 'No mock book is registered for this path.',
  };
}

/** Typed error the mock throws for an unknown book id (twin of Rust `not-found`). */
function mockNotFoundError(message: string): IpcError {
  return { code: 'not-found', message };
}

function mockInvalidLocator(): IpcError {
  return { code: 'invalid-locator', message: 'The locator is not a valid reader locator.' };
}

/** Return limits (same as Rust `booksmith_store::progress`). */
const RESUME_SNIPPET_MAX_CHARS = 160;
const NEXT_NOTE_MAX_CHARS = 200;
const LAST_NOTE_MAX_CHARS = 140;

/**
 * Mock twin of Rust `clean_line`: invisible format characters are dropped, whitespace collapses to a single
 * space, and if `max` is exceeded it is cut at a character boundary with `…`; empty input gives `null`.
 */
function cleanResumeLine(raw: string | null | undefined, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const stripped = raw.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, '');
  const collapsed = stripped
    // eslint-disable-next-line no-control-regex -- control characters are deliberately turned into spaces
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
  if (collapsed === '') return null;
  const chars = [...collapsed];
  if (chars.length <= max) return collapsed;
  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
}

/** `locator_json.page` (`null` if absent): twin of Rust `json_extract(locator_json, '$.page')`. */
function resumePageOf(locatorJson: string): number | null {
  try {
    const page = (JSON.parse(locatorJson) as { page?: unknown }).page;
    return typeof page === 'number' && Number.isInteger(page) && page >= 0 ? page : null;
  } catch {
    return null;
  }
}

/** Twin of Rust `furthest_ord_from_locator`: 0-based ord; `null` if there is no axis. */
function furthestOrdOfLocator(locatorJson: string): number | null {
  try {
    const locator = JSON.parse(locatorJson) as {
      v?: unknown;
      type?: unknown;
      page?: unknown;
      spine?: unknown;
    };
    if (locator.v !== 1) return null;
    const field =
      locator.type === 'pdf' || locator.type === 'comic' || locator.type === 'text'
        ? locator.page
        : locator.type === 'epub'
          ? locator.spine
          : undefined;
    return typeof field === 'number' && Number.isInteger(field) && field >= 1 ? field - 1 : null;
  } catch {
    return null;
  }
}

function mockInvalidArgument(message: string): IpcError {
  return { code: 'invalid-argument', message };
}

/** Deep-copies the mock memory page (arrays are not shared). */
function cloneMemoryPage(page: MemPageDetail): MemPageDetail {
  return {
    ...page,
    aliases: [...page.aliases],
    book_ids: [...page.book_ids],
    lines: page.lines.map((line) => ({
      ...line,
      citations: line.citations.map((citation) => ({ ...citation })),
    })),
    backlinks: page.backlinks.map((link) => ({ ...link })),
    outgoing: page.outgoing.map((link) => ({ ...link })),
  };
}

function memoryPageSummary(page: MemPageDetail): MemPageSummary {
  return {
    id: page.id,
    kind: page.kind,
    title: page.title,
    slug: page.slug,
    rev: page.rev,
    updated_at: page.updated_at,
    book_id: page.book_ids[0] ?? null,
    sync_state: page.sync_state,
  };
}

function memorySlug(title: string): string {
  const folded = fold(title);
  let out = '';
  let dash = false;
  for (const ch of folded) {
    if (/[a-z0-9]/.test(ch)) {
      if (dash && out.length > 0) out += '-';
      out += ch;
      dash = false;
    } else {
      dash = true;
    }
  }
  return out.replace(/-+$/, '') || 'sayfa';
}

function memoryRelPath(kind: string, slugText: string): string {
  if (kind === 'profile') return 'profil.md';
  const directory =
    kind === 'book'
      ? 'kitaplar'
      : kind === 'thread'
        ? 'konular'
        : kind === 'journal'
          ? 'gunluk'
          : 'kavramlar';
  return `${directory}/${slugText}.md`;
}

/**
 * Converts the mock's locator text into the **object** in the export schema.
 * A corrupt text falls to an empty object in the mock; real validation is in Rust.
 */
function parseLocatorObject(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // Broken locator; the empty object below is the mock's behavior.
  }
  return {};
}

/**
 * Mock `import_annotations` validation: schema name, version and arrays.
 * The real validation is in `booksmith_core::export::from_json`; this twin exists only so the
 * mock adapter behaves like the real command.
 */
function readMockExportDoc(json: string): ExportDoc {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw mockInvalidArgument('The import is not valid JSON.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw mockInvalidArgument('The export document must be a JSON object.');
  }
  const doc = value as Record<string, unknown>;
  // v1 files are read; v2 carries `progress[].next_note` (Rust `MIN_EXPORT_VERSION..=EXPORT_VERSION`).
  if (doc.schema !== 'booksmith.export' || (doc.version !== 1 && doc.version !== 2)) {
    throw mockInvalidArgument('The export document is not supported.');
  }
  if (
    !Array.isArray(doc.books) ||
    !Array.isArray(doc.progress) ||
    !Array.isArray(doc.annotations)
  ) {
    throw mockInvalidArgument('The export document is incomplete.');
  }
  return value as ExportDoc;
}

/**
 * `library_books` returns at most this many items in one call. It is the same value as Rust
 * `LIBRARY_PAGE_MAX` (`src-tauri/src/library.rs`); if they diverge,
 * `contract.test.ts` goes red. The library screen uses this as its chunk size,
 * and the mock applies the same clamp.
 */
export const LIBRARY_PAGE_MAX = 500;

/**
 * Twin of the Rust `library_page` ordering: `last_opened_at DESC NULLS LAST,
 * added_at DESC, id`. Timestamps are RFC 3339 UTC (same length): lexical order
 * is chronological; `localeCompare` is not used.
 */
function compareLibraryOrder(a: BookSummary, b: BookSummary): number {
  const byLast = (x: string | null, y: string | null): number => {
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? 1 : -1;
  };
  if (a.added_at === b.added_at && a.last_opened_at === b.last_opened_at) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  return (
    byLast(a.last_opened_at, b.last_opened_at) ||
    (a.added_at === b.added_at ? 0 : a.added_at < b.added_at ? 1 : -1)
  );
}

/**
 * Metadata/name cleanup (twin of Rust `booksmith_store::books::clean_metadata_text`):
 * every control character and Unicode whitespace run becomes a single space, ends are trimmed,
 * and at most `maxChars` characters (code points) remain.
 */
function cleanMetadataText(raw: string, maxChars: number): string {
  const collapsed = raw.replace(/[\p{Cc}\p{White_Space}]+/gu, ' ').trim();
  return Array.from(collapsed).slice(0, maxChars).join('').trimEnd();
}

const METADATA_TITLE_MAX = 300;
const METADATA_AUTHOR_MAX = 200;
const METADATA_RAW_MAX_BYTES = 64 * 1024;
const PAGE_COUNT_MAX = 1_000_000;
const SHELF_NAME_MAX = 80;
const SESSION_SECONDS_MAX = 7 * 24 * 3600;
const SESSION_PAGES_MAX = 1_000_000;
const SETTING_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SETTING_VALUE_MAX_BYTES = 64 * 1024;
const MARGINS_MAX_BYTES = 4 * 1024;
const TOKEN_RE = /^[a-z0-9_-]{1,32}$/;
const ZOOM_MAX = 64;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SEARCH_QUERY_MAX_BYTES = 512;
const SEARCH_HITS_MAX = 200;
/** Windows absolute path: drive letter or UNC. */
const ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const PREF_FIELDS = [
  'reading_theme_id',
  'font_scale',
  'line_height',
  'margins_json',
  'reading_mode',
  'view_mode',
  'zoom',
  'fit',
] as const;

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Mock adapter: Playwright/E2E and component tests run against this without Tauri. */
export interface MockIpc extends Ipc {
  emitForTest(event: EventName, payload: unknown): void;
  /**
   * Test counter: how many times the command name was called on this mock instance. Mock-only
   * (it is not on the production `Ipc` surface); measurements such as "zero `ai_*`
   * calls while disabled" are read from here.
   */
  callCount(name: keyof CallMap): number;
  /** Test visibility: restored backups, linked books, removed folders. */
  portableProbe: PortableMockProbe;
}

type Handlers = { [K in keyof CallMap]: (args: CallMap[K]['args']) => CallMap[K]['result'] };

/** Apprentice error thrown by the mock (twin of Rust `AiErrorCode`: only the code + a fixed message). */
function mockAiError(code: string, message: string): IpcError {
  return { code, message };
}

/** Twin of Rust `policy::Endpoint` (simplified): HTTPS or HTTP on loopback/private network; returns the class. */
function mockNetworkClass(baseUrl: string): NetworkClass | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return null;
  }
  const host = url.hostname;
  const local = host === 'localhost' || host === '[::1]' || /^127\./.test(host);
  const lan = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  const cls: NetworkClass = local ? 'local' : lan ? 'lan' : 'cloud';
  if (url.protocol === 'http:' && cls === 'cloud') return null;
  return cls;
}

/** `••••` + last four characters (for 12+ characters); twin of Rust `mask_key`. */
function mockMaskKey(key: string): string {
  return key.length >= 12 ? `••••${key.slice(-4)}` : '••••';
}

/** Twin of Rust `Endpoint::parse`: an empty base is the family default only for Anthropic/Gemini. */
function mockProfileNetworkClass(profile: ProviderProfile): NetworkClass | null {
  const base = profile.base_url.trim();
  if (base === '') return profile.family === 'openai_compatible' ? null : 'cloud';
  return mockNetworkClass(base);
}

export function createMockIpc(seed: MockIpcSeed = {}): MockIpc {
  const appInfo: AppInfo = seed.appInfo ?? {
    name: 'BookSmith',
    version: '0.0.0-mock',
    platform: 'unknown',
  };
  const knownBooks = new Map<string, BookSummary>();
  for (const book of [
    ...(seed.books ?? []),
    ...(seed.openedBooks ?? []),
    ...Object.values(seed.booksByPath ?? {}),
  ]) {
    knownBooks.set(book.id, book);
  }
  let annotations: AnnotationSummary[] = (seed.annotations ?? []).map((row) => ({ ...row }));
  /** Soft-deleted notes (`annotation_restore` restores from here; twin of the Rust tombstone). */
  const deletedAnnotations = new Map<string, AnnotationSummary>();
  const progress = new Map<string, ProgressSummary>(
    Object.entries(seed.progress ?? {}).map(([bookId, row]) => [bookId, { ...row }]),
  );
  let annotationCounter = annotations.length;
  /** Return: the sentence you stopped at and the "note for later"; twin of the Rust `reading_progress` columns. */
  const resumeSnippets = new Map<string, string>();
  const nextNotes = new Map<string, { text: string; at: string }>();
  /** Original on-file values of manually edited books, and series (Rust `metadata_json.original`). */
  const mockOriginals = new Map<
    string,
    { title: string; author: string | null; series: string | null }
  >();
  const mockSeries = new Map<string, string | null>();
  /**
   * Series: the "leave series" flag and the manual volume number. The mock groups only by a MANUALLY entered name;
   * inference from the file name is in Rust (`booksmith_core::series`) and is not repeated here.
   */
  const mockSeriesOff = new Set<string>();
  const mockSeriesVolume = new Map<string, number>();
  const mockSeriesGroups = (): SeriesGroup[] => {
    const buckets = new Map<string, { name: string; ids: string[] }>();
    for (const [bookId, name] of mockSeries) {
      if (name === null || mockSeriesOff.has(bookId)) continue;
      if (!knownBooks.has(bookId) || removedBooks.has(bookId)) continue;
      const key = fold(name)
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
      if (key === '') continue;
      const bucket = buckets.get(key) ?? { name, ids: [] };
      bucket.ids.push(bookId);
      buckets.set(key, bucket);
    }
    const groups: SeriesGroup[] = [];
    for (const [key, bucket] of buckets) {
      if (bucket.ids.length < 2) continue;
      const members = bucket.ids
        .map((bookId) => ({ book_id: bookId, volume: mockSeriesVolume.get(bookId) ?? null }))
        .sort(
          (a, b) =>
            (a.volume ?? Number.POSITIVE_INFINITY) - (b.volume ?? Number.POSITIVE_INFINITY) ||
            (a.book_id < b.book_id ? -1 : 1),
        );
      groups.push({
        key,
        name: bucket.name,
        manual: true,
        members,
        finished: members.filter((member) => (progress.get(member.book_id)?.percent ?? 0) >= 1)
          .length,
        next_book_id: null,
        last_read_at: null,
        last_read_book_id: null,
      });
    }
    return groups.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  };
  const mockResumeContext = (bookId: string): ResumeContext => {
    const notes = annotations
      .filter(
        (row) =>
          row.book_id === bookId &&
          row.kind !== 'bookmark' &&
          cleanResumeLine(row.note, LAST_NOTE_MAX_CHARS) !== null,
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    const newest = notes[0];
    const text = newest === undefined ? null : cleanResumeLine(newest.note, LAST_NOTE_MAX_CHARS);
    const next = nextNotes.get(bookId);
    return {
      book_id: bookId,
      snippet: resumeSnippets.get(bookId) ?? null,
      last_note:
        newest === undefined || text === null
          ? null
          : { text, page: resumePageOf(newest.locator_json) },
      next_note: next?.text ?? null,
      next_note_at: next?.at ?? null,
      last_read_at: progress.get(bookId)?.updated_at ?? null,
    };
  };
  const detailsOf = (book: BookSummary): BookEditDetails => {
    const original = mockOriginals.get(book.id);
    const series = mockSeries.get(book.id) ?? null;
    return {
      id: book.id,
      title: book.title,
      author: book.author,
      series,
      file_name: `${book.id}.${book.format}`,
      edited: original !== undefined,
      original_title: original?.title ?? book.title,
      original_author: original === undefined ? book.author : original.author,
      original_series: original === undefined ? series : original.series,
    };
  };
  /** Softly removed books: id -> previous status (Rust `removed_from_status`). */
  const removedBooks = new Map<string, string>();
  /**
   * Card payload (Rust `BookRow::to_summary`): if saved progress exists, the ratio and page
   * come from the progress row; otherwise the seed value stays as is.
   */
  const cardOf = (book: BookSummary): BookSummary => {
    const row = progress.get(book.id);
    if (row === undefined) return { ...book };
    return {
      ...book,
      progress: row.percent,
      current_page: locatorPage(row.locator_json) ?? book.current_page,
    };
  };
  /** Library (`origin='library'`) books: `seed.books`, not removed, with current metadata. */
  const visibleBooks = (): BookSummary[] =>
    (seed.books ?? [])
      .filter((book) => !removedBooks.has(book.id))
      .map((book) => knownBooks.get(book.id) ?? book);
  const isCountedBook = (id: string): boolean =>
    (seed.books ?? []).some((book) => book.id === id) && !removedBooks.has(id);

  interface MockShelf {
    id: string;
    name: string;
    kind: 'manual' | 'system';
    sort_order: number;
    created_at: string;
  }
  const SYSTEM_SHELF_CREATED_AT = '1970-01-01T00:00:00Z';
  const mockShelves: MockShelf[] = [
    {
      id: 'sys-books',
      name: 'Books',
      kind: 'system',
      sort_order: -30,
      created_at: SYSTEM_SHELF_CREATED_AT,
    },
    {
      id: 'sys-comics',
      name: 'Comics',
      kind: 'system',
      sort_order: -20,
      created_at: SYSTEM_SHELF_CREATED_AT,
    },
    {
      id: 'sys-articles',
      name: 'Articles',
      kind: 'system',
      sort_order: -10,
      created_at: SYSTEM_SHELF_CREATED_AT,
    },
  ];
  const systemShelfMatchesFormat = (shelfId: string, format: string): boolean => {
    if (shelfId === 'sys-books') return format === 'pdf' || format === 'epub';
    if (shelfId === 'sys-comics') return format === 'cbz' || format === 'cbr';
    if (shelfId === 'sys-articles') return format === 'text';
    return false;
  };
  const shelfHasBook = (shelf: MockShelf, book: BookSummary): boolean =>
    (shelfMembers.get(shelf.id)?.has(book.id) ?? false) ||
    (shelf.kind === 'system' &&
      isCountedBook(book.id) &&
      systemShelfMatchesFormat(shelf.id, book.format));
  /** Shelf id -> (book id -> time added). */
  const shelfMembers = new Map<string, Map<string, string>>();
  let shelfCounter = 0;
  const mockSessions: ReadingSessionSummary[] = [];
  let sessionCounter = 0;
  const mockSettings = new Map<string, SettingSummary>();
  /** Notebook: "unrelated" pairs and the Markdown mirror state (Rust twin, in memory). */
  const echoDismissed = new Set<string>();
  const mirror: { enabled: boolean; files: number; lastOkAt: string | null } = {
    enabled: false,
    files: 0,
    lastOkAt: null,
  };
  const notebookInput = (): NotebookMockInput => ({
    books: visibleBooks(),
    annotations,
    nextNotes,
    sessions: mockSessions,
  });
  const mirrorStatus = (): NotebookMirrorStatus => ({
    enabled: mirror.enabled,
    state: mirror.enabled ? 'idle' : 'off',
    folder: 'BookSmith/Defter',
    files: mirror.files,
    last_ok_at: mirror.lastOkAt,
    last_error: null,
  });
  const mockPrefs = new Map<string, BookPreferencesSummary>();
  /** Apprentice: keyless profiles and (in memory, mock only) keys. */
  const aiProfiles = new Map<string, ProviderProfile>();
  const aiKeys = new Map<string, string>();
  /** Origin the key is bound to (scheme+host+port). */
  const aiKeyOrigins = new Map<string, string>();
  const aiModelCache = new Map<string, ProviderModelList>();
  const mockOriginOf = (profile: ProviderProfile): string | null => {
    try {
      const url = new URL(profile.base_url);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return `${url.protocol}//${url.host}`;
    } catch {
      return null;
    }
  };
  const aiKeyStatus = (id: string): KeyStatus => {
    const key = aiKeys.get(id);
    return key === undefined
      ? { present: false, masked: null }
      : { present: true, masked: mockMaskKey(key) };
  };
  const aiEntry = (profile: ProviderProfile, keyReset = false): ProviderEntry => ({
    profile: { ...profile },
    key: aiKeyStatus(profile.id),
    network_class: mockProfileNetworkClass(profile),
    key_reset: keyReset,
  });
  /** Picker tokens: the raw path is not given to the renderer (mock twin). */
  const mockGrants = new Map<string, string>();
  let mockGrantSeq = 0;
  const issueMockGrant = (path: string | null): string | null => {
    if (path === null) return null;
    const token = `mock-grant-${(mockGrantSeq += 1)}`;
    mockGrants.set(token, path);
    return token;
  };
  const resolveMockGrant = (grant: string | null | undefined): string => {
    if (grant === null || grant === undefined) return '';
    const mapped = mockGrants.get(grant);
    if (mapped !== undefined) {
      mockGrants.delete(grant);
      return mapped;
    }
    // Tests may historically pass the path directly; the mock is not a security boundary.
    return grant;
  };
  const aiRequireProfile = (id: string | undefined): ProviderProfile => {
    const profile = aiProfiles.get(id ?? '');
    if (profile === undefined) throw mockAiError('ai-no-provider', 'The provider is not set up.');
    return profile;
  };
  /** `apprentice.enabled`: only JSON `true` is on (Rust twin; off by default). */
  const aiEnabled = (): boolean =>
    mockSettings.get('apprentice.enabled')?.value_json.trim() === 'true';
  const aiRequireEnabled = (): void => {
    if (!aiEnabled()) throw mockAiError('ai-disabled', 'The Apprentice is turned off.');
  };
  const memoryPages = new Map<string, MemPageDetail>();
  for (const page of seed.memoryPages ?? []) {
    memoryPages.set(page.id, cloneMemoryPage(page));
  }
  const memorySuggestions = new Map<string, MemSuggestionSummary>();
  for (const suggestion of seed.memorySuggestions ?? []) {
    memorySuggestions.set(suggestion.id, { ...suggestion });
  }
  let memoryBackupTraces: MemBackupTrace[] = (seed.memoryBackupTraces ?? []).map((trace) => ({
    ...trace,
  }));
  let memoryCounter = memoryPages.size + 1;

  const memoryNow = (): string => new Date().toISOString();

  const memoryById = (id: string): MemPageDetail => {
    const page = memoryPages.get(id);
    if (!page) throw mockNotFoundError('The memory page is not available.');
    return page;
  };

  const uniqueMemorySlug = (title: string): string => {
    const base = memorySlug(title);
    let candidate = base;
    let suffix = 2;
    while ([...memoryPages.values()].some((page) => page.slug === candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  };

  /**
   * Frontmatter key order; matches the real body format
   * (`crates/booksmith-core/src/memory/mod.rs`, `PageDocument::to_markdown`).
   * Keys stay in a fixed list; the body is joined with the code as pure data.
   */
  const MEMORY_FRONTMATTER_KEYS = ['bs_id', 'kind', 'title'] as const;
  type MemoryFrontmatterKey = (typeof MEMORY_FRONTMATTER_KEYS)[number];

  const memoryBody = (
    frontmatter: Record<MemoryFrontmatterKey, string>,
    lines: readonly string[] = [],
  ): string => {
    const header = MEMORY_FRONTMATTER_KEYS.map((key) => `${key}: ${frontmatter[key]}`);
    return ['---', ...header, '---', ...lines].join('\n') + '\n';
  };

  /**
   * Markdown export heading: the real Rust output (`booksmith-core/src/export.rs`)
   * fixes the page heading as "Sayfa {page}"; the text comes from the TR catalog and is not embedded in the mock.
   */
  const memoryExportPageHeading = (page: number): string =>
    tr['rd.page.n'].replace('{page}', String(page));

  const newMemoryPage = (input: MemPageInput, now: string): MemPageDetail => {
    if (!input.title.trim()) throw mockInvalidArgument('The memory page title is not valid.');
    if (!['book', 'concept', 'thread', 'journal', 'profile'].includes(input.kind)) {
      throw mockInvalidArgument('The memory page kind is not supported.');
    }
    const slugText = uniqueMemorySlug(input.title);
    const id = `mp_mock${memoryCounter}`;
    memoryCounter += 1;
    const page: MemPageDetail = {
      id,
      kind: input.kind,
      title: input.title.trim(),
      slug: slugText,
      subkind: input.subkind,
      aliases: [...input.aliases],
      book_ids: input.book_id ? [input.book_id] : [],
      body_md: memoryBody({ bs_id: id, kind: input.kind, title: input.title.trim() }),
      rev: 1,
      created_at: now,
      updated_at: now,
      rel_path: memoryRelPath(input.kind, slugText),
      sync_state: 'in_sync',
      lines: [],
      backlinks: [],
      outgoing: [],
    };
    memoryPages.set(id, page);
    return page;
  };

  const mockCitation = (citation: MemLineInput['citations'][number], key: string) => ({
    key,
    source_kind: citation.source_kind,
    source_id:
      citation.source_kind === 'book'
        ? citation.book_id
        : citation.source_kind === 'annotation'
          ? citation.annotation_id
          : citation.source_kind === 'stat'
            ? citation.locator_json
            : null,
    locator_json: citation.locator_json,
    quote: citation.quote,
    quote_hash: citation.quote_hash,
    reveals_ord: citation.reveals_ord,
    verified: true,
  });

  const appendMockLine = (
    page: MemPageDetail,
    text: string,
    citations: MemLineInput['citations'],
  ): MemLineSummary => {
    if (!text.trim()) throw mockInvalidArgument('The memory line must not be empty.');
    const ord = page.lines.length;
    const line: MemLineSummary = {
      line_id: `ul_mock${memoryCounter}_${ord}`,
      ord,
      author: 'user',
      user_edited: false,
      text,
      citations: citations.map((citation, index) => mockCitation(citation, `c${index + 1}`)),
    };
    page.lines = [...page.lines, line];
    page.rev += 1;
    page.updated_at = memoryNow();
    // The mock body is derived from lines; an unmarked line is a user line.
    page.body_md = memoryBody(
      { bs_id: page.id, kind: page.kind, title: page.title },
      page.lines.map((row) => `- ${row.text}`),
    );
    return { ...line, citations: line.citations.map((citation) => ({ ...citation })) };
  };

  const applyMockOps = (opsJson: string): string => {
    let value: unknown;
    try {
      value = JSON.parse(opsJson);
    } catch {
      throw mockInvalidArgument('The suggestion ops is not valid JSON.');
    }
    if (typeof value !== 'object' || value === null) {
      throw mockInvalidArgument('The suggestion ops is not valid.');
    }
    const op = value as Record<string, unknown>;
    const pageId = typeof op.page_id === 'string' ? op.page_id : null;
    switch (op.op) {
      case 'create_page': {
        if (
          typeof op.page_id !== 'string' ||
          typeof op.kind !== 'string' ||
          typeof op.title !== 'string'
        ) {
          throw mockInvalidArgument('The create page suggestion is not valid.');
        }
        if (memoryPages.has(op.page_id)) {
          throw { code: 'conflict', message: 'The create page target already exists.' };
        }
        const page = newMemoryPage(
          {
            kind: op.kind,
            title: op.title,
            subkind: typeof op.subkind === 'string' ? op.subkind : null,
            book_id: typeof op.book_id === 'string' ? op.book_id : null,
            aliases: Array.isArray(op.aliases)
              ? op.aliases.filter((alias): alias is string => typeof alias === 'string')
              : [],
          },
          memoryNow(),
        );
        if (Array.isArray(op.lines)) {
          for (const line of op.lines) {
            if (typeof line === 'object' && line !== null) {
              const row = line as Record<string, unknown>;
              if (typeof row.text === 'string') {
                appendMockLine(
                  page,
                  row.text,
                  Array.isArray(row.citations) ? (row.citations as MemLineInput['citations']) : [],
                );
              }
            }
          }
        }
        return page.id;
      }
      case 'append_line': {
        const page = memoryById(pageId ?? '');
        const line = op.line;
        if (typeof line !== 'object' || line === null) {
          throw mockInvalidArgument('The proposed line is not valid.');
        }
        const row = line as Record<string, unknown>;
        if (typeof row.text !== 'string') {
          throw mockInvalidArgument('The proposed line is not valid.');
        }
        appendMockLine(
          page,
          row.text,
          Array.isArray(row.citations) ? (row.citations as MemLineInput['citations']) : [],
        );
        return page.id;
      }
      case 'edit_line': {
        const page = memoryById(pageId ?? '');
        if (typeof op.line_id !== 'string' || typeof op.text !== 'string') {
          throw mockInvalidArgument('The proposed correction is not valid.');
        }
        const line = page.lines.find((row) => row.line_id === op.line_id);
        if (!line) throw mockNotFoundError('The memory line is not available.');
        line.text = op.text;
        line.author = 'user';
        line.user_edited = true;
        page.rev += 1;
        page.updated_at = memoryNow();
        return page.id;
      }
      default:
        throw mockInvalidArgument('This suggestion operation is not supported by the mock.');
    }
  };

  const nonEmptyId = (id: unknown, what: string): string => {
    if (typeof id !== 'string' || id.length === 0 || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
      throw mockInvalidArgument(`The ${what} id is not valid.`);
    }
    return id;
  };
  const shelfSummary = (shelf: MockShelf): ShelfSummary => ({
    id: shelf.id,
    name: shelf.name,
    kind: shelf.kind,
    sort_order: shelf.sort_order,
    created_at: shelf.created_at,
    book_count: [...knownBooks.values()].filter(
      (book) => !removedBooks.has(book.id) && shelfHasBook(shelf, book),
    ).length,
  });
  const sortedShelves = (list: MockShelf[]): ShelfSummary[] =>
    [...list]
      .sort(
        (a, b) =>
          a.sort_order - b.sort_order ||
          (fold(a.name) < fold(b.name) ? -1 : fold(a.name) > fold(b.name) ? 1 : 0) ||
          (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      )
      .map(shelfSummary);
  const requireShelf = (id: string): MockShelf => {
    const shelf = mockShelves.find((candidate) => candidate.id === id);
    if (shelf === undefined) throw mockNotFoundError('The shelf is not available.');
    return shelf;
  };
  const RESERVED_SYSTEM_SHELF_FOLDS = new Set(
    ['Books', 'Comics', 'Articles', 'Kitap', 'Çizgiroman', 'Makale'].map((label) => fold(label)),
  );
  const cleanShelfName = (raw: unknown, except?: string): string => {
    const name = cleanMetadataText(typeof raw === 'string' ? raw : '', SHELF_NAME_MAX);
    if (name === '') throw mockInvalidArgument('The shelf name must not be empty.');
    const wanted = fold(name);
    if (
      RESERVED_SYSTEM_SHELF_FOLDS.has(wanted) ||
      mockShelves.some((shelf) => shelf.id !== except && fold(shelf.name) === wanted)
    ) {
      throw { code: 'conflict', message: 'The shelf was refused.' };
    }
    return name;
  };
  const checkSessionCounts = (
    durationSeconds: number,
    pagesRead: number,
    endLocatorJson: string | null,
  ): void => {
    if (
      !Number.isInteger(durationSeconds) ||
      durationSeconds < 0 ||
      durationSeconds > SESSION_SECONDS_MAX
    ) {
      throw mockInvalidArgument('The session duration is not valid.');
    }
    if (!Number.isInteger(pagesRead) || pagesRead < 0 || pagesRead > SESSION_PAGES_MAX) {
      throw mockInvalidArgument('The pages read are not valid.');
    }
    if (endLocatorJson !== null && !isReaderLocatorJson(endLocatorJson)) throw mockInvalidLocator();
  };
  const nowIso = (): string => new Date().toISOString();
  let pendingEvents: OpenFileEvent[] = (seed.pendingEvents ?? []).map((event) => ({ ...event }));

  /** `book_get` mock response: `BookSummary` + author (absent in the mock). */
  const detailOf = (book: BookSummary): BookDetail => ({
    id: book.id,
    title: book.title,
    format: book.format,
    file_size: book.file_size,
    quick_hash: book.quick_hash,
    author: book.author,
  });

  /**
   * The mock's canonical export document. The real output is produced in
   * `src-tauri/src/reader.rs::export_doc_in`; the mock produces the same shape only for UI tests
   * (there is no tombstone in the mock).
   */
  const buildExportDoc = (): ExportDoc => {
    const books: ExportBook[] = [...knownBooks.values()].map((book) => ({
      id: book.id,
      content_hash: null,
      quick_hash: book.quick_hash,
      file_name: `${book.title}.${book.format}`,
      file_size: book.file_size,
      format: book.format,
      title: book.title,
      author: null,
      series: null,
      volume: null,
    }));
    const annotationRows: ExportAnnotation[] = annotations.map((row) => ({
      id: row.id,
      book_id: row.book_id,
      kind: row.kind,
      locator: parseLocatorObject(row.locator_json),
      anchored_hash: row.anchored_hash,
      quote: row.quote,
      note: row.note,
      color: row.color,
      style: 'marker',
      tags: [],
      anchor_state: 'ok',
      created_at: row.created_at,
      updated_at: row.created_at,
      deleted_at: null,
    }));
    const progressRows: ExportProgress[] = [...progress.values()].map((row) => ({
      book_id: row.book_id,
      locator: parseLocatorObject(row.locator_json),
      anchored_hash: row.anchored_hash,
      percent: row.percent,
      page_label: row.page_label,
      updated_at: row.updated_at,
      // "Note for later" is carried in v2; `resume_snippet` is not.
      next_note: nextNotes.get(row.book_id)?.text ?? null,
      next_note_at: nextNotes.get(row.book_id)?.at ?? null,
    }));
    return {
      schema: 'booksmith.export',
      version: 2,
      exported_at: new Date().toISOString(),
      app_version: appInfo.version,
      books,
      progress: progressRows,
      annotations: annotationRows,
    };
  };

  /** Mock Markdown derivative: the real security sanitization is on the Rust side. */
  const buildMarkdown = (book: BookSummary): string => {
    const identity = `q:${book.quick_hash}`;
    const groups = new Map<string, { page: number; rows: AnnotationSummary[] }>();
    for (const row of annotations.filter((candidate) => candidate.book_id === book.id)) {
      const locator = parseLocatorObject(row.locator_json);
      const page = typeof locator.page === 'number' ? locator.page : 0;
      const key = `page:${page}`;
      const group = groups.get(key) ?? { page, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
    const lines: string[] = [
      '---',
      `title: "${book.title.replace(/"/g, '\\"')}"`,
      'author: ""',
      `format: "${book.format}"`,
      `exported_at: "${new Date().toISOString()}"`,
      'tags: []',
      '---',
      '',
    ];
    for (const group of groups.values()) {
      lines.push(`### ${memoryExportPageHeading(group.page)}`, '');
      for (const row of group.rows) {
        if (row.quote) lines.push(`> ${row.quote.replace(/\n/g, '\n> ')}`, '');
        else if (row.kind === 'region') lines.push(`> [Bölge, s. ${group.page}]`, '');
        if (row.note) lines.push(row.note, '');
        lines.push(
          `[BookSmith](booksmith://open?book=${encodeURIComponent(identity)}&loc=${encodeURIComponent(row.locator_json)})`,
          '',
        );
      }
    }
    return lines.join('\n');
  };

  const portable = createPortableMock(seed);
  const handlers: Handlers = {
    ...portable.handlers,
    app_info: () => ({ ...appInfo }),
    pick_book: () => issueMockGrant(seed.pickedPath ?? null),
    pick_folder: () => issueMockGrant(seed.pickedFolder ?? null),
    pick_import_file: () => issueMockGrant(seed.pickedPath ?? null),
    pick_export_file: () => issueMockGrant(seed.pickedSavePath ?? null),
    test_register_book: (args) => issueMockGrant(args?.path ?? null) ?? '',
    test_register_folder: (args) => issueMockGrant(args?.path ?? null) ?? '',
    // Rust twin: the test hook works only with `BOOKSMITH_TEST_ROOT`; the mock has no root.
    test_simulate_drop: () => {
      throw {
        code: 'invalid-argument',
        message: 'test-root-required',
      };
    },
    open_path: (args) => {
      // `args` is required at the type level; if it is missing at runtime (TS error
      // ignored) it falls into the same typed error and does not crash.
      const path = resolveMockGrant(args?.grant);
      const summary = seed.booksByPath?.[path];
      if (summary === undefined) throw mockNoBookError();
      // Rust twin: when a removed book's file is opened the book comes back as `ok`.
      removedBooks.delete(summary.id);
      return { ...summary };
    },
    book_get: (args) => {
      const book = args ? knownBooks.get(args.id) : undefined;
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      return detailOf(book);
    },
    // Rust twin (`comic::comic_info`): a non-CBZ book gives `unsupported-format`. The mock has no
    // archive; the page count comes from the card's `page_count` (1 if absent).
    comic_info: (args) => {
      const book = args ? knownBooks.get(args.bookId) : undefined;
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      if (book.format !== 'cbz' && book.format !== 'cbr') {
        throw { code: 'unsupported-format', message: 'The file format is not supported.' };
      }
      return {
        page_count: book.page_count ?? 1,
        title: null,
        author: null,
        right_to_left: false,
      };
    },
    // Rust twin (`epub::epub_info`/`epub_chapter`): chapters come from the mock seed;
    // there is no embedded book text. Images/table of contents are empty in the mock.
    epub_info: (args) => {
      const book = args ? knownBooks.get(args.bookId) : undefined;
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      const chapters = args ? seed.epubChapters?.[args.bookId] : undefined;
      if (book.format !== 'epub' || chapters === undefined || chapters.length === 0) {
        throw { code: 'unsupported-format', message: 'The file format is not supported.' };
      }
      return {
        chapter_count: chapters.length,
        title: book.title,
        author: book.author,
        language: null,
        chapters: chapters.map((chapter, index) => ({
          spine: index + 1,
          href: chapter.href,
          byte_size: chapter.html.length,
        })),
        outline: [],
        images: [],
        fonts: [],
        styles: [],
      };
    },
    epub_chapter: (args) => {
      const book = args ? knownBooks.get(args.bookId) : undefined;
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      const chapters = args ? seed.epubChapters?.[args.bookId] : undefined;
      if (book.format !== 'epub' || chapters === undefined) {
        throw { code: 'unsupported-format', message: 'The file format is not supported.' };
      }
      const spine = args?.spine ?? 0;
      if (!Number.isInteger(spine) || spine < 1 || spine > chapters.length) {
        throw mockNotFoundError('The chapter is out of range.');
      }
      const chapter = chapters[spine - 1];
      if (chapter === undefined) throw mockNotFoundError('The chapter is out of range.');
      return { spine, href: chapter.href, html: chapter.html };
    },
    // Rust twin (`text::text_info`/`text_page`): TXT and MD are the same `text` format;
    // mock content comes only from the seed (no embedded text).
    text_info: (args) => {
      const book = args ? knownBooks.get(args.bookId) : undefined;
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      const pages = args ? seed.textPages?.[args.bookId] : undefined;
      if (book.format !== 'text' || pages === undefined || pages.length === 0) {
        throw { code: 'unsupported-format', message: 'The file format is not supported.' };
      }
      return {
        page_count: pages.length,
        title: book.title,
        markdown: false,
        docx: false,
        font: null,
        outline: [],
      };
    },
    text_page: (args) => {
      const book = args ? knownBooks.get(args.bookId) : undefined;
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      const pages = args ? seed.textPages?.[args.bookId] : undefined;
      if (book.format !== 'text' || pages === undefined) {
        throw { code: 'unsupported-format', message: 'The file format is not supported.' };
      }
      const page = args?.page ?? 0;
      if (!Number.isInteger(page) || page < 1 || page > pages.length) {
        throw mockNotFoundError('The page is out of range.');
      }
      return { page, text: pages[page - 1] ?? '' };
    },
    open_picked_path: (args) => {
      const picked = resolveMockGrant(args?.grant);
      if (picked === '') throw mockInvalidArgument('The file must be chosen with the file picker.');
      const summary = seed.booksByPath?.[picked];
      if (summary === undefined) throw mockNoBookError();
      removedBooks.delete(summary.id);
      return { ...summary };
    },
    take_pending_events: () => {
      const drained = pendingEvents;
      pendingEvents = [];
      return drained.map((event) => ({ ...event }));
    },
    recent_books: () => visibleBooks().map(cardOf),
    library_books: (args) => {
      // Rust twin: u32 arguments (negative/fractional rejected), limit is clamped,
      // only origin='library' books, order `last_opened_at DESC NULLS LAST,
      // added_at DESC, id`; `total` is independent of the page.
      const offset = args?.offset;
      const limit = args?.limit;
      if (
        !Number.isInteger(offset) ||
        !Number.isInteger(limit) ||
        (offset ?? -1) < 0 ||
        (limit ?? -1) < 0
      ) {
        throw mockInvalidArgument('The offset and limit must be non-negative integers.');
      }
      const all = visibleBooks().sort(compareLibraryOrder);
      const start = offset as number;
      const size = Math.min(LIBRARY_PAGE_MAX, limit as number);
      return {
        items: all.slice(start, start + size).map(cardOf),
        total: all.length,
      };
    },
    book_remove: (args) => {
      const bookId = args?.bookId;
      if (typeof bookId !== 'string' || bookId.length === 0) {
        throw mockInvalidArgument('The book id is not valid.');
      }
      if (!knownBooks.has(bookId)) throw mockNotFoundError('The book is not in the library.');
      const previous = removedBooks.get(bookId);
      if (previous !== undefined) {
        return { book_id: bookId, removed_from_status: previous, already_removed: true };
      }
      resumeSnippets.delete(bookId);
      removedBooks.set(bookId, 'ok');
      return { book_id: bookId, removed_from_status: 'ok', already_removed: false };
    },
    book_restore: (args) => {
      const bookId = args?.bookId;
      if (typeof bookId !== 'string' || bookId.length === 0) {
        throw mockInvalidArgument('The book id is not valid.');
      }
      if (!knownBooks.has(bookId)) throw mockNotFoundError('The book is not in the library.');
      removedBooks.delete(bookId);
      return null;
    },
    annotation_create: (args) => {
      const input = args?.input;
      if (!input || !isReaderLocatorJson(input.locator_json)) throw mockInvalidLocator();
      // Rust twin: a page note's locator is page-only (allowed key list).
      if (input.kind === 'page_note' && !isPageOnlyLocator(input.locator_json)) {
        throw mockInvalidLocator();
      }
      if (!isRegionKindConsistent(input.kind, input.locator_json)) throw mockInvalidLocator();
      const note = normalizeNote(input.note);
      if (!knownBooks.has(input.book_id)) throw mockNoBookError();
      // One page note per page (the mock does not keep deleted ones; all are live).
      if (input.kind === 'page_note') {
        const page = locatorPage(input.locator_json);
        const taken = annotations.some(
          (row) =>
            row.kind === 'page_note' &&
            row.book_id === input.book_id &&
            locatorPage(row.locator_json) === page,
        );
        if (taken) {
          throw { code: 'conflict', message: 'A page note already exists for this page.' };
        }
      }
      annotationCounter += 1;
      const created: AnnotationSummary = {
        id: `mock-annotation-${annotationCounter}`,
        book_id: input.book_id,
        kind: input.kind,
        color: input.color,
        quote: input.quote,
        note,
        locator_json: input.locator_json,
        anchored_hash: input.anchored_hash,
        created_at: new Date().toISOString(),
      };
      annotations = [...annotations, created];
      return { ...created };
    },
    annotation_list: (args) =>
      annotations
        .filter((row) => (args ? row.book_id === args.bookId : false))
        .map((row) => ({ ...row })),
    annotation_list_all: () =>
      annotations
        .filter((row) => isCountedBook(row.book_id))
        .map((row) => ({ ...row }))
        .sort(
          (a, b) =>
            (a.book_id < b.book_id ? -1 : a.book_id > b.book_id ? 1 : 0) ||
            (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0),
        ),
    annotation_delete: (args) => {
      const id = args?.id;
      const found = id === undefined ? undefined : annotations.find((row) => row.id === id);
      if (found === undefined) throw mockNotFoundError('The annotation is not available.');
      annotations = annotations.filter((row) => row.id !== id);
      deletedAnnotations.set(found.id, found);
      return null;
    },
    annotation_restore: (args) => {
      const id = args?.id;
      const tomb = id === undefined ? undefined : deletedAnnotations.get(id);
      if (tomb === undefined) throw mockNotFoundError('The annotation is not available.');
      if (tomb.kind === 'page_note') {
        const page = locatorPage(tomb.locator_json);
        const taken = annotations.some(
          (row) =>
            row.kind === 'page_note' &&
            row.book_id === tomb.book_id &&
            locatorPage(row.locator_json) === page,
        );
        if (taken) {
          throw { code: 'conflict', message: 'A page note already exists for this page.' };
        }
      }
      deletedAnnotations.delete(tomb.id);
      annotations = [...annotations, tomb];
      return { ...tomb };
    },
    annotation_update: (args) => {
      const id = args?.id;
      const index = annotations.findIndex((row) => row.id === id);
      // Rust twin: the note rule first (empty -> null, too long -> error); then the id is looked up.
      const note = normalizeNote(args?.note);
      const existing = annotations[index];
      if (existing === undefined) throw mockNotFoundError('The annotation is not available.');
      // Only `note` changes (anchor/color/locator stay the same).
      const updated: AnnotationSummary = { ...existing, note };
      annotations = annotations.map((row, position) => (position === index ? updated : row));
      return { ...updated };
    },
    progress_save: (args) => {
      if (!args || typeof args.bookId !== 'string' || args.bookId.length === 0) {
        throw mockInvalidArgument('The book id is required.');
      }
      if (!isReaderLocatorJson(args.locatorJson)) throw mockInvalidLocator();
      if (!Number.isFinite(args.percent) || args.percent < 0 || args.percent > 1) {
        throw mockInvalidArgument('The progress percent must be within 0..1.');
      }
      if (!knownBooks.has(args.bookId)) throw mockNoBookError();
      const previous = progress.get(args.bookId);
      if (previous?.locator_json !== args.locatorJson) {
        resumeSnippets.delete(args.bookId);
      }
      // Twin of Rust `progress_save`: `furthest_ord` only moves forward.
      const shownOrd = furthestOrdOfLocator(args.locatorJson);
      const furthestOrd =
        shownOrd === null
          ? previous?.furthest_ord
          : Math.max(previous?.furthest_ord ?? -1, shownOrd);
      progress.set(args.bookId, {
        book_id: args.bookId,
        locator_json: args.locatorJson,
        anchored_hash: args.anchoredHash,
        percent: args.percent,
        page_label: args.pageLabel,
        updated_at: new Date().toISOString(),
        furthest_ord: furthestOrd,
      });
      return null;
    },
    progress_get: (args) => {
      const row = args ? progress.get(args.bookId) : undefined;
      return row ? { ...row } : null;
    },
    resume_context: (args) => {
      const bookId = args?.bookId;
      if (typeof bookId !== 'string' || bookId.length === 0) {
        throw mockInvalidArgument('The book id is not valid.');
      }
      return mockResumeContext(bookId);
    },
    resume_snippet_save: (args) => {
      const bookId = args?.bookId;
      if (typeof bookId !== 'string' || bookId.length === 0) {
        throw mockInvalidArgument('The book id is not valid.');
      }
      if (!progress.has(bookId)) return false;
      const cleaned = cleanResumeLine(args.snippet, RESUME_SNIPPET_MAX_CHARS);
      if (cleaned === null) resumeSnippets.delete(bookId);
      else resumeSnippets.set(bookId, cleaned);
      return true;
    },
    resume_next_note_set: (args) => {
      const bookId = args?.bookId;
      if (typeof bookId !== 'string' || bookId.length === 0) {
        throw mockInvalidArgument('The book id is not valid.');
      }
      if (!progress.has(bookId)) throw mockNotFoundError('The book is not available.');
      const cleaned = cleanResumeLine(args.text, NEXT_NOTE_MAX_CHARS);
      if (cleaned === null) nextNotes.delete(bookId);
      else nextNotes.set(bookId, { text: cleaned, at: new Date().toISOString() });
      return mockResumeContext(bookId);
    },
    notebook_book_pages: () => mockBookPages(notebookInput()),
    notebook_book_page: (args) => {
      const bookId = args?.bookId;
      if (typeof bookId !== 'string' || bookId.length === 0) {
        throw mockInvalidArgument('The book id is not valid.');
      }
      const page = mockBookPage(notebookInput(), bookId);
      if (page === null) throw mockNotFoundError('The item is not available.');
      return page;
    },
    notebook_journal: (args) => {
      const offset = args?.utcOffsetMinutes ?? Number.NaN;
      if (!Number.isInteger(offset) || offset < -840 || offset > 840) {
        throw mockInvalidArgument('The UTC offset is not valid.');
      }
      return mockJournal(notebookInput(), offset, args?.days ?? 30);
    },
    notebook_echoes: (args) => {
      const annotationId = args?.annotationId ?? null;
      const bookId = args?.bookId ?? null;
      const text = args?.text ?? null;
      if (annotationId === null && (bookId === null || text === null)) {
        throw mockInvalidArgument('An annotation id or a book id with text is required.');
      }
      if (text !== null && [...text].length > 4000) {
        throw mockInvalidArgument('The text is too long.');
      }
      const found = mockEchoes(notebookInput(), { annotationId, bookId, text }, echoDismissed);
      if (found === null) throw mockNotFoundError('The item is not available.');
      return found;
    },
    notebook_echo_dismiss: (args) => {
      const targetId = args?.targetId ?? '';
      if (targetId === '' || targetId.length > 128) {
        throw mockInvalidArgument('The annotation id is not valid.');
      }
      echoDismissed.add(`${args?.sourceId ?? '*'}|${targetId}`);
      return null;
    },
    notebook_mirror_status: () => mirrorStatus(),
    notebook_mirror_set: (args) => {
      mirror.enabled = args?.enabled === true;
      if (mirror.enabled) {
        mirror.files = mockBookPages(notebookInput()).length;
        mirror.lastOkAt = new Date().toISOString();
      }
      return mirrorStatus();
    },
    export_annotations: (args) => {
      const format = args?.format;
      if (format !== 'json' && format !== 'markdown') {
        throw mockInvalidArgument('The export format is not supported.');
      }
      if (format === 'json') {
        return `${JSON.stringify(buildExportDoc(), null, 2)}\n`;
      }
      const bookId = args?.bookId;
      if (!bookId) throw mockInvalidArgument('Markdown export requires a book id.');
      const book = knownBooks.get(bookId);
      if (!book) throw mockNotFoundError('The book is not in the library.');
      return buildMarkdown(book);
    },
    mem_page_list: (args) => {
      const kind = args?.kind ?? null;
      if (kind !== null && !['book', 'concept', 'thread', 'journal', 'profile'].includes(kind)) {
        throw mockInvalidArgument('The memory page kind is not supported.');
      }
      return [...memoryPages.values()]
        .filter((page) => kind === null || page.kind === kind)
        .sort(
          (left, right) =>
            right.updated_at.localeCompare(left.updated_at) || left.id.localeCompare(right.id),
        )
        .map(memoryPageSummary);
    },
    mem_page_get: (args) => {
      if (!args) throw mockInvalidArgument('The memory page id is required.');
      return cloneMemoryPage(memoryById(args.id));
    },
    mem_page_create: (args) => {
      if (!args) throw mockInvalidArgument('The memory page input is required.');
      const page = newMemoryPage(args.input, memoryNow());
      return cloneMemoryPage(page);
    },
    mem_line_add: (args) => {
      if (!args) throw mockInvalidArgument('The memory line input is required.');
      const page = memoryById(args.input.page_id);
      const line = appendMockLine(page, args.input.text, args.input.citations);
      return line;
    },
    mem_line_edit: (args) => {
      if (!args) throw mockInvalidArgument('The memory line input is required.');
      const page = memoryById(args.input.page_id);
      const line = page.lines.find((row) => row.line_id === args.input.line_id);
      if (!line) throw mockNotFoundError('The memory line is not available.');
      if (!args.input.text.trim()) throw mockInvalidArgument('The memory line must not be empty.');
      line.text = args.input.text;
      line.author = 'user';
      if (args.input.citations !== null) {
        line.citations = args.input.citations.map((citation, index) =>
          mockCitation(citation, `c${index + 1}`),
        );
      }
      page.rev += 1;
      page.updated_at = memoryNow();
      return { ...line, citations: line.citations.map((citation) => ({ ...citation })) };
    },
    mem_line_delete: (args) => {
      if (!args) throw mockInvalidArgument('The memory line id is required.');
      const page = memoryById(args.pageId);
      const before = page.lines.length;
      page.lines = page.lines.filter((line) => line.line_id !== args.lineId);
      if (page.lines.length === before) {
        throw mockNotFoundError('The memory line is not available.');
      }
      page.rev += 1;
      page.updated_at = memoryNow();
      return null;
    },
    mem_search: (args) => {
      const query = args?.query ?? '';
      if (query.length > 512) throw mockInvalidArgument('The memory search query is too long.');
      const terms = fold(query).split(' ').filter(Boolean);
      if (terms.length === 0) return [];
      const hits: MemSearchHit[] = [];
      for (const page of memoryPages.values()) {
        const match = page.lines.find((line) => {
          const text = fold(line.text);
          return terms.every((term) => text.includes(term));
        });
        const title = fold(page.title);
        if (!terms.every((term) => title.includes(term)) && !match) continue;
        hits.push({
          page_id: page.id,
          title: page.title,
          kind: page.kind,
          line_id: match?.line_id ?? null,
          line_text: match?.text ?? null,
          rank: 0,
        });
      }
      return hits;
    },
    mem_backlinks: (args) => {
      if (!args) throw mockInvalidArgument('The memory page id is required.');
      const target = memoryById(args.pageId);
      const links: MemLinkSummary[] = [];
      for (const page of memoryPages.values()) {
        if (page.id === target.id) continue;
        const mentions = page.lines.some(
          (line) =>
            line.text.includes(`[[${target.slug}]]`) ||
            line.text.includes(`[[${target.slug}|`) ||
            line.text.includes(`[[${target.title}]]`) ||
            line.text.includes(`[[${target.title}|`),
        );
        if (mentions) links.push({ id: page.id, title: page.title });
      }
      return links;
    },
    mem_suggestion_list: () =>
      [...memorySuggestions.values()]
        .filter((suggestion) => suggestion.status === 'pending')
        .sort(
          (left, right) =>
            left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
        )
        .map((suggestion) => ({ ...suggestion })),
    mem_suggestion_accept: (args) => {
      if (!args) throw mockInvalidArgument('The suggestion id is required.');
      const suggestion = memorySuggestions.get(args.suggestionId);
      if (!suggestion || suggestion.status !== 'pending') {
        throw mockNotFoundError('The suggestion is not available.');
      }
      const pageId = applyMockOps(suggestion.ops_json);
      suggestion.status = 'accepted';
      suggestion.decided_at = memoryNow();
      return cloneMemoryPage(memoryById(pageId));
    },
    mem_suggestion_accept_edited: (args) => {
      if (!args) throw mockInvalidArgument('The suggestion id is required.');
      const suggestion = memorySuggestions.get(args.suggestionId);
      if (!suggestion || suggestion.status !== 'pending') {
        throw mockNotFoundError('The suggestion is not available.');
      }
      const pageId = applyMockOps(args.editedOpsJson ?? suggestion.ops_json);
      suggestion.status = 'accepted';
      suggestion.decided_at = memoryNow();
      return cloneMemoryPage(memoryById(pageId));
    },
    mem_suggestion_reject: (args) => {
      if (!args) throw mockInvalidArgument('The suggestion id is required.');
      const suggestion = memorySuggestions.get(args.suggestionId);
      if (!suggestion || suggestion.status !== 'pending') {
        throw mockNotFoundError('The suggestion is not available.');
      }
      suggestion.status = 'rejected';
      suggestion.decided_at = memoryNow();
      return null;
    },
    mem_suggestion_create: (args) => {
      if (!args) throw mockInvalidArgument('The suggestion input is required.');
      const input: MemSuggestionInput = args.input;
      if (!input.kind.trim()) throw mockInvalidArgument('The suggestion is not valid.');
      try {
        const parsed: unknown = JSON.parse(input.ops_json);
        if (typeof parsed !== 'object' || parsed === null) throw new Error('bad');
      } catch {
        throw mockInvalidArgument('The suggestion ops is not valid JSON.');
      }
      const id = `pr_mock${memoryCounter}`;
      memoryCounter += 1;
      const suggestion: MemSuggestionSummary = {
        id,
        kind: input.kind,
        page_id: input.page_id,
        base_rev: input.base_rev,
        ops_json: input.ops_json,
        diff_md: input.diff_md,
        status: 'pending',
        produced_by_json: input.produced_by_json,
        created_at: memoryNow(),
        decided_at: null,
      };
      memorySuggestions.set(id, suggestion);
      return { ...suggestion };
    },
    mem_forget: (args) => {
      if (!args) throw mockInvalidArgument('The memory page id is required.');
      const page = memoryById(args.pageId);
      let lines = page.lines.length;
      let title = page.title;
      if (args.lineId !== null) {
        const before = page.lines.length;
        page.lines = page.lines.filter((line) => line.line_id !== args.lineId);
        if (page.lines.length === before)
          throw mockNotFoundError('The memory line is not available.');
        lines = 1;
        page.rev += 1;
        page.updated_at = memoryNow();
      } else {
        lines = page.lines.length;
        title = page.title;
        memoryPages.delete(page.id);
        for (const other of memoryPages.values()) {
          other.backlinks = other.backlinks.filter((link) => link.id !== page.id);
        }
        for (const [suggestionId, suggestion] of memorySuggestions) {
          if (suggestion.page_id === page.id) memorySuggestions.delete(suggestionId);
        }
      }
      return {
        page_id: page.id,
        title,
        lines,
        citations: page.lines.reduce((total, line) => total + line.citations.length, 0),
        revisions: 1,
        proposals: 0,
        file_removed: args.lineId === null,
        backups_remaining: memoryBackupTraces.length,
      };
    },
    mem_forget_backup_scan: () => memoryBackupTraces.map((trace) => ({ ...trace })),
    mem_forget_backup_purge: () => {
      const purged = memoryBackupTraces.length;
      memoryBackupTraces = [];
      return { purged, failed: [] };
    },
    mem_reconcile: () => ({
      scanned: 0,
      imported: 0,
      rewritten: 0,
      conflicts: 0,
      invalid: 0,
      missing: 0,
      unknown_imported: 0,
      entries: [],
    }),
    mem_export_folder_path: () => 'BookSmith/cirak',
    ai_provider_list: () => [...aiProfiles.values()].map((profile) => aiEntry(profile)),
    ai_enabled_set: (args) => {
      const row: SettingSummary = {
        key: 'apprentice.enabled',
        value_json: args?.enabled === true ? 'true' : 'false',
        updated_at: nowIso(),
      };
      mockSettings.set(row.key, row);
      return args?.enabled === true;
    },
    ai_provider_save: (args) => {
      const profile = args?.profile;
      if (profile === undefined || !/^[a-z0-9_-]{1,40}$/.test(profile.id)) {
        throw mockInvalidArgument('The request is not valid.');
      }
      if (profile.label.trim() === '' || profile.model.trim() === '') {
        throw mockInvalidArgument('The request is not valid.');
      }
      if (profile.timeout_secs < 5 || profile.timeout_secs > 300) {
        throw mockInvalidArgument('The request is not valid.');
      }
      if (mockProfileNetworkClass(profile) === null) {
        throw mockAiError('ai-policy-blocked', 'The network gate blocked this request.');
      }
      if (!aiProfiles.has(profile.id) && aiProfiles.size >= 8) {
        throw mockInvalidArgument('The request is not valid.');
      }
      const saved = {
        ...profile,
        label: profile.label.trim(),
        model: profile.model.trim(),
        base_url: profile.base_url.trim(),
      };
      const previous = aiProfiles.get(saved.id);
      let keyReset = false;
      if (previous !== undefined) {
        const oldOrigin = mockOriginOf(previous);
        const newOrigin = mockOriginOf(saved);
        if (oldOrigin !== null && newOrigin !== null && oldOrigin !== newOrigin) {
          aiKeys.delete(saved.id);
          aiKeyOrigins.delete(saved.id);
          keyReset = true;
        }
      }
      aiProfiles.set(saved.id, saved);
      return aiEntry(saved, keyReset);
    },
    ai_provider_delete: (args) => {
      aiRequireProfile(args?.providerId);
      aiProfiles.delete(args?.providerId ?? '');
      aiKeys.delete(args?.providerId ?? '');
      aiKeyOrigins.delete(args?.providerId ?? '');
      aiModelCache.delete(args?.providerId ?? '');
      return null;
    },
    ai_key_set: (args) => {
      const profile = aiRequireProfile(args?.providerId);
      const key = args?.key ?? '';
      if (!/^[\x21-\x7e]{8,512}$/.test(key)) throw mockInvalidArgument('The request is not valid.');
      aiKeys.set(args?.providerId ?? '', key);
      const origin = mockOriginOf(profile);
      if (origin !== null) aiKeyOrigins.set(args?.providerId ?? '', origin);
      return aiKeyStatus(args?.providerId ?? '');
    },
    ai_key_clear: (args) => {
      aiRequireProfile(args?.providerId);
      aiKeys.delete(args?.providerId ?? '');
      aiKeyOrigins.delete(args?.providerId ?? '');
      return { present: false, masked: null };
    },
    ai_key_status: (args) => {
      aiRequireProfile(args?.providerId);
      return aiKeyStatus(args?.providerId ?? '');
    },
    ai_test_connection: (args): ConnectionTestResult => {
      aiRequireEnabled();
      const profile = aiRequireProfile(args?.providerId);
      const networkClass = mockProfileNetworkClass(profile);
      if (networkClass === null) {
        throw mockAiError('ai-policy-blocked', 'The network gate blocked this request.');
      }
      if (networkClass === 'cloud' && !aiKeys.has(profile.id)) {
        throw mockAiError('ai-no-key', 'No API key is saved for this provider.');
      }
      return { model: profile.model, latency_ms: 1, network_class: networkClass };
    },
    ai_models_list: (args): ProviderModelList => {
      const profile = aiRequireProfile(args?.providerId);
      if (args?.refresh !== true) {
        return aiModelCache.get(profile.id) ?? { models: [], fetched_at: null };
      }
      // No network (mock): when Apprentice is off it is rejected at the first step like Rust; the request is not counted.
      aiRequireEnabled();
      const cached: ProviderModelList = {
        models: [...(seed.aiModels?.[profile.id] ?? ['sample-model-a', 'sample-model-b'])],
        fetched_at: '2026-11-19T00:00:00Z',
      };
      aiModelCache.set(profile.id, cached);
      return cached;
    },
    ai_complete: (args) => {
      aiRequireEnabled();
      const request = args?.request;
      if (request === undefined || request.context.length === 0 || request.messages.length === 0) {
        throw mockInvalidArgument('The request is not valid.');
      }
      for (const chunk of [...request.context, ...request.memory]) {
        const furthest = seed.furthestRead?.[chunk.book_id];
        if (furthest === undefined || chunk.ord < 0 || chunk.ord > furthest) {
          throw mockAiError('ai-spoiler-bound', 'The context goes beyond what has been read.');
        }
      }
      const profile = aiRequireProfile(request.provider_id);
      const first = request.context[0];
      if (first === undefined) throw mockInvalidArgument('The request is not valid.');
      // Fake answer (no real model): a sentence of text attributed to the first snippet's position + a comment + a question.
      return {
        text: `${first.locator} [1].
${tr['cirak.kind.comment']}
${tr['cirak.kind.question']}`,
        segments: [
          { kind: 'text', text: `${first.locator} [1].`, verified: true },
          { kind: 'comment', text: tr['cirak.kind.comment'], verified: true },
          { kind: 'question', text: tr['cirak.kind.question'], verified: true },
        ],
        citations: [
          {
            marker: 1,
            book_id: first.book_id,
            ord: first.ord,
            locator: first.locator,
            quote: null,
            source: 'book_text',
            label: null,
            ref_id: null,
          },
        ],
        unverified_sentences: 0,
        not_found: false,
        not_found_reason: null,
        model: profile.model,
        usage: null,
      };
    },
    ai_cancel: () => null,
    ai_memory_context: (args): MemoryContext => {
      aiRequireEnabled();
      if (args === undefined || args.bookId === '')
        throw mockInvalidArgument('The request is not valid.');
      const chunks = (seed.aiMemory ?? []).filter((chunk) => {
        const furthest = seed.furthestRead?.[chunk.book_id];
        return furthest !== undefined && chunk.ord >= 0 && chunk.ord <= furthest;
      });
      return {
        chunks,
        notebook_lines: chunks.filter((c) => c.kind === 'notebook').length,
        highlights: chunks.filter((c) => c.kind === 'highlight').length,
        other_book_parts: chunks.filter((c) => c.kind === 'other_book').length,
      };
    },
    // The close bridge is in Rust; the mock has no window, so this is a no-op.
    close_ready: () => null,
    diag_reader_session: () => null,
    diag_safe_mode_hint: () => false,
    diag_log: () => null,
    diag_report: (args) => `BookSmith (mock)
${args?.client ?? ''}`,
    search_annotations: (args) => {
      const query = args?.query ?? '';
      if (utf8Length(query) > SEARCH_QUERY_MAX_BYTES) {
        throw mockInvalidArgument('The search query is too long.');
      }
      // Rust twin: the query is `fold()`ed, terms are searched as prefixes with AND.
      const terms = fold(query)
        .split(' ')
        .flatMap((term) => term.split(/[^\p{L}\p{N}]+/u))
        .filter((term) => term !== '');
      if (terms.length === 0) return [];
      const hits: AnnotationHit[] = [];
      for (const row of annotations) {
        const tokens = `${fold(row.quote ?? '')} ${fold(row.note ?? '')}`
          .split(/[^\p{L}\p{N}]+/u)
          .filter((token) => token !== '');
        if (terms.every((term) => tokens.some((token) => token.startsWith(term)))) {
          hits.push({
            id: row.id,
            book_id: row.book_id,
            kind: row.kind,
            quote: row.quote,
            note: row.note,
            rank: 0,
          });
        }
      }
      return hits
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, SEARCH_HITS_MAX);
    },
    book_update_metadata: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      for (const raw of [args?.title, args?.author]) {
        if (typeof raw === 'string' && utf8Length(raw) > METADATA_RAW_MAX_BYTES) {
          throw mockInvalidArgument('The metadata text is too long.');
        }
      }
      const pageCount = args?.pageCount ?? null;
      if (
        pageCount !== null &&
        (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > PAGE_COUNT_MAX)
      ) {
        throw mockInvalidArgument('The page count is not valid.');
      }
      const book = knownBooks.get(bookId);
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      let title = book.title;
      let author = book.author;
      // Rust twin: in a manually edited book (`source = manual`) title and author are not overwritten.
      const manual = mockOriginals.has(bookId);
      if (!manual && typeof args?.title === 'string') {
        // Rust twin: an empty title falls back to the file name; the mock knows no file name, so the title stays.
        title = cleanMetadataText(args.title, METADATA_TITLE_MAX) || book.title;
      }
      if (!manual && typeof args?.author === 'string') {
        author = cleanMetadataText(args.author, METADATA_AUTHOR_MAX) || null;
      }
      const updated: BookSummary = {
        ...book,
        title,
        author,
        page_count: pageCount ?? book.page_count,
      };
      knownBooks.set(bookId, updated);
      return cardOf(updated);
    },
    book_details_get: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      const book = knownBooks.get(bookId);
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      return detailsOf(book);
    },
    book_details_set: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      for (const raw of [args?.title, args?.author, args?.series]) {
        if (typeof raw === 'string' && utf8Length(raw) > METADATA_RAW_MAX_BYTES) {
          throw mockInvalidArgument('The metadata text is too long.');
        }
      }
      const book = knownBooks.get(bookId);
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      // Rust twin: an empty title falls back to the file name (no extension); in the mock file name = id.
      const title = cleanMetadataText(args.title ?? '', METADATA_TITLE_MAX) || bookId;
      const author = cleanMetadataText(args.author ?? '', METADATA_AUTHOR_MAX) || null;
      const series = cleanMetadataText(args.series ?? '', METADATA_AUTHOR_MAX) || null;
      const currentSeries = mockSeries.get(bookId) ?? null;
      if (title === book.title && author === book.author && series === currentSeries) {
        return detailsOf(book);
      }
      if (!mockOriginals.has(bookId)) {
        mockOriginals.set(bookId, {
          title: book.title,
          author: book.author,
          series: currentSeries,
        });
      }
      knownBooks.set(bookId, { ...book, title, author });
      mockSeries.set(bookId, series);
      return detailsOf(knownBooks.get(bookId) as BookSummary);
    },
    book_details_reset: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      const book = knownBooks.get(bookId);
      if (book === undefined) throw mockNotFoundError('The book is not in the library.');
      const original = mockOriginals.get(bookId);
      if (original === undefined) return detailsOf(book);
      knownBooks.set(bookId, { ...book, title: original.title, author: original.author });
      mockSeries.set(bookId, original.series);
      mockOriginals.delete(bookId);
      return detailsOf(knownBooks.get(bookId) as BookSummary);
    },
    shelf_list: () => sortedShelves(mockShelves),
    shelf_create: (args) => {
      const name = cleanShelfName(args?.name);
      shelfCounter += 1;
      const shelf: MockShelf = {
        id: `mock-shelf-${shelfCounter}`,
        name,
        kind: 'manual',
        sort_order: mockShelves.reduce(
          (max, row) => Math.max(max, Math.max(-1, row.sort_order) + 1),
          0,
        ),
        created_at: nowIso(),
      };
      mockShelves.push(shelf);
      return shelfSummary(shelf);
    },
    shelf_rename: (args) => {
      const id = nonEmptyId(args?.shelfId, 'shelf');
      const shelf = requireShelf(id);
      if (shelf.kind === 'system') {
        throw { code: 'conflict', message: 'Built-in shelves cannot be renamed.' };
      }
      const name = cleanShelfName(args?.name, id);
      shelf.name = name;
      return shelfSummary(shelf);
    },
    shelf_delete: (args) => {
      const id = nonEmptyId(args?.shelfId, 'shelf');
      const shelf = requireShelf(id);
      if (shelf.kind === 'system') {
        throw { code: 'conflict', message: 'Built-in shelves cannot be deleted.' };
      }
      mockShelves.splice(mockShelves.indexOf(shelf), 1);
      shelfMembers.delete(id);
      return null;
    },
    shelf_add_book: (args) => {
      const shelfId = nonEmptyId(args?.shelfId, 'shelf');
      const bookId = nonEmptyId(args?.bookId, 'book');
      requireShelf(shelfId);
      if (!knownBooks.has(bookId)) throw mockNotFoundError('The book is not in the library.');
      const members = shelfMembers.get(shelfId) ?? new Map<string, string>();
      if (!members.has(bookId)) members.set(bookId, nowIso());
      shelfMembers.set(shelfId, members);
      return null;
    },
    shelf_remove_book: (args) => {
      const shelfId = nonEmptyId(args?.shelfId, 'shelf');
      const bookId = nonEmptyId(args?.bookId, 'book');
      const shelf = mockShelves.find((candidate) => candidate.id === shelfId);
      const book = knownBooks.get(bookId);
      if (
        shelf?.kind === 'system' &&
        book !== undefined &&
        isCountedBook(book.id) &&
        systemShelfMatchesFormat(shelf.id, book.format)
      ) {
        throw {
          code: 'conflict',
          message: 'Format-based membership on a built-in shelf cannot be removed.',
        };
      }
      if (!shelfMembers.get(shelfId)?.delete(bookId)) {
        throw mockNotFoundError('The shelf is not available.');
      }
      return null;
    },
    shelves_for_book: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      const book = knownBooks.get(bookId);
      if (book === undefined) throw mockNotFoundError('The shelf is not available.');
      return sortedShelves(mockShelves.filter((shelf) => shelfHasBook(shelf, book)));
    },
    shelf_books: (args) => {
      const shelfId = nonEmptyId(args?.shelfId, 'shelf');
      const shelf = requireShelf(shelfId);
      const manual = shelfMembers.get(shelfId);
      return [...knownBooks.values()]
        .filter((book) => !removedBooks.has(book.id) && shelfHasBook(shelf, book))
        .map((book) => ({ book, addedAt: manual?.get(book.id) ?? book.added_at }))
        .sort((a, b) =>
          a.addedAt === b.addedAt
            ? a.book.id < b.book.id
              ? -1
              : a.book.id > b.book.id
                ? 1
                : 0
            : a.addedAt < b.addedAt
              ? -1
              : 1,
        )
        .map(({ book }) => cardOf(book));
    },
    series_list: () => mockSeriesGroups(),
    book_series_set: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      if (!knownBooks.has(bookId) || removedBooks.has(bookId)) {
        throw mockNotFoundError('The series is not available.');
      }
      const mode = args?.mode;
      if (mode === 'auto' || mode === 'off') {
        mockSeries.delete(bookId);
        mockSeriesVolume.delete(bookId);
        if (mode === 'off') mockSeriesOff.add(bookId);
        else mockSeriesOff.delete(bookId);
        return mockSeriesGroups();
      }
      if (mode !== 'name') throw mockInvalidArgument('The series mode is not valid.');
      const name = cleanMetadataText(args.name ?? '', METADATA_AUTHOR_MAX);
      if (name === '') throw mockInvalidArgument('The series name must not be empty.');
      const rawVolume = (args.volume ?? '').trim();
      const volume = rawVolume === '' ? null : Number(rawVolume);
      if (
        volume !== null &&
        !(Number.isFinite(volume) && volume >= 0 && /^\d+(\.\d+)?$/.test(rawVolume))
      ) {
        throw mockInvalidArgument('The volume number is not valid.');
      }
      mockSeriesOff.delete(bookId);
      mockSeries.set(bookId, name);
      if (volume === null) mockSeriesVolume.delete(bookId);
      else mockSeriesVolume.set(bookId, volume);
      return mockSeriesGroups();
    },
    series_rename: (args) => {
      const key = args?.key;
      const name = cleanMetadataText(args?.name ?? '', METADATA_AUTHOR_MAX);
      if (typeof key !== 'string' || key === '')
        throw mockInvalidArgument('The series key is not valid.');
      if (name === '') throw mockInvalidArgument('The series name must not be empty.');
      const group = mockSeriesGroups().find((row) => row.key === key);
      if (group === undefined) throw mockNotFoundError('The series is not available.');
      for (const member of group.members) {
        mockSeriesOff.delete(member.book_id);
        mockSeries.set(member.book_id, name);
      }
      return mockSeriesGroups();
    },
    session_start: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      if (!knownBooks.has(bookId)) throw mockNotFoundError('The book is not in the library.');
      const startedAt = nowIso();
      for (const open of mockSessions) {
        if (open.ended_at === null) open.ended_at = startedAt;
      }
      sessionCounter += 1;
      const session: ReadingSessionSummary = {
        id: `mock-session-${sessionCounter}`,
        book_id: bookId,
        started_at: startedAt,
        ended_at: null,
        duration_seconds: 0,
        pages_read: 0,
      };
      mockSessions.push(session);
      return { ...session };
    },
    session_heartbeat: (args) => {
      const id = nonEmptyId(args?.sessionId, 'session');
      checkSessionCounts(
        args?.durationSeconds ?? -1,
        args?.pagesRead ?? -1,
        args?.endLocatorJson ?? null,
      );
      const session = mockSessions.find((row) => row.id === id && row.ended_at === null);
      if (session === undefined) throw mockNotFoundError('The session is not available.');
      session.duration_seconds = Math.max(session.duration_seconds, args.durationSeconds);
      session.pages_read = Math.max(session.pages_read, args.pagesRead);
      return null;
    },
    session_finish: (args) => {
      const id = nonEmptyId(args?.sessionId, 'session');
      checkSessionCounts(
        args?.durationSeconds ?? -1,
        args?.pagesRead ?? -1,
        args?.endLocatorJson ?? null,
      );
      const session = mockSessions.find((row) => row.id === id);
      if (session === undefined) throw mockNotFoundError('The session is not available.');
      session.ended_at = nowIso();
      session.duration_seconds = Math.max(session.duration_seconds, args.durationSeconds);
      session.pages_read = Math.max(session.pages_read, args.pagesRead);
      return null;
    },
    sessions_summary: (args) => {
      const from = args?.fromDay ?? '';
      const to = args?.toDay ?? '';
      const utcOffsetMinutes = args?.utcOffsetMinutes ?? Number.NaN;
      if (
        !DAY_RE.test(from) ||
        !DAY_RE.test(to) ||
        !Number.isInteger(utcOffsetMinutes) ||
        utcOffsetMinutes < -840 ||
        utcOffsetMinutes > 840
      ) {
        throw mockInvalidArgument('The session values are not valid.');
      }
      if (from > to) return [];
      const days = new Map<string, { seconds: number; pages: number; sessions: number }>();
      for (const row of mockSessions) {
        // Twin of Rust `date(started_at, '+N minutes')`: the day is the reader's LOCAL day.
        const day = new Date(Date.parse(row.started_at) + utcOffsetMinutes * 60_000)
          .toISOString()
          .slice(0, 10);
        if (!isCountedBook(row.book_id) || day < from || day > to) continue;
        const entry = days.get(day) ?? { seconds: 0, pages: 0, sessions: 0 };
        entry.seconds += row.duration_seconds;
        entry.pages += row.pages_read;
        entry.sessions += 1;
        days.set(day, entry);
      }
      return [...days.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([day, entry]) => ({
          day,
          total_seconds: entry.seconds,
          total_pages: entry.pages,
          sessions: entry.sessions,
        }));
    },
    book_totals: () => {
      const totals = new Map<
        string,
        { seconds: number; pages: number; sessions: number; last: string }
      >();
      for (const row of mockSessions) {
        if (!isCountedBook(row.book_id)) continue;
        const entry = totals.get(row.book_id) ?? { seconds: 0, pages: 0, sessions: 0, last: '' };
        entry.seconds += row.duration_seconds;
        entry.pages += row.pages_read;
        entry.sessions += 1;
        entry.last = entry.last > row.started_at ? entry.last : row.started_at;
        totals.set(row.book_id, entry);
      }
      return [...totals.entries()]
        .sort(([idA, a], [idB, b]) => b.seconds - a.seconds || (idA < idB ? -1 : idA > idB ? 1 : 0))
        .map(([bookId, entry]) => ({
          book_id: bookId,
          total_seconds: entry.seconds,
          total_pages: entry.pages,
          sessions: entry.sessions,
          last_started_at: entry.last,
        }));
    },
    workshop_state: (args) => {
      if (args === undefined) throw workshopInvalid();
      return mockWorkshopState(
        {
          settings: mockSettings,
          books: visibleBooks(),
          progress,
          annotations: annotations.filter((row) => isCountedBook(row.book_id)),
          now: nowIso,
          invalid: workshopInvalid,
        },
        args.request,
      );
    },
    setting_get: (args) => {
      const key = args?.key ?? '';
      if (!SETTING_KEY_RE.test(key)) throw mockInvalidArgument('The setting key is not valid.');
      const row = mockSettings.get(key);
      return row === undefined ? null : { ...row };
    },
    setting_set: (args) => {
      const key = args?.key ?? '';
      const valueJson = args?.valueJson ?? '';
      if (!SETTING_KEY_RE.test(key)) throw mockInvalidArgument('The setting key is not valid.');
      if (key.startsWith('apprentice.')) {
        throw {
          code: 'forbidden',
          message: 'This setting can only be changed from its own screen.',
        };
      }
      if (utf8Length(valueJson) > SETTING_VALUE_MAX_BYTES) {
        throw mockInvalidArgument('The setting value is too long.');
      }
      if (!isJsonText(valueJson)) throw mockInvalidArgument('The setting value is not valid.');
      const row: SettingSummary = { key, value_json: valueJson, updated_at: nowIso() };
      mockSettings.set(key, row);
      return { ...row };
    },
    setting_delete: (args) => {
      const key = args?.key ?? '';
      if (!SETTING_KEY_RE.test(key)) throw mockInvalidArgument('The setting key is not valid.');
      if (key.startsWith('apprentice.')) {
        throw {
          code: 'forbidden',
          message: 'This setting can only be changed from its own screen.',
        };
      }
      if (!mockSettings.delete(key)) throw mockNotFoundError('The setting is not available.');
      return null;
    },
    setting_list: () =>
      [...mockSettings.values()]
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map((row) => ({ ...row })),
    book_prefs_get: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      const row = mockPrefs.get(bookId);
      return row === undefined ? null : { ...row };
    },
    book_prefs_set: (args) => {
      const bookId = nonEmptyId(args?.bookId, 'book');
      const input = args?.input;
      if (input === undefined) throw mockInvalidArgument('The book preferences are not valid.');
      const clear = input.clear ?? [];
      if (clear.some((name) => !(PREF_FIELDS as readonly string[]).includes(name))) {
        throw mockInvalidArgument('An unknown preference field cannot be cleared.');
      }
      for (const name of PREF_FIELDS) {
        if (input[name] !== null && input[name] !== undefined && clear.includes(name)) {
          throw mockInvalidArgument('A field cannot be both set and cleared.');
        }
      }
      for (const token of [input.reading_theme_id, input.reading_mode]) {
        if (typeof token === 'string' && !TOKEN_RE.test(token)) {
          throw mockInvalidArgument('The preference value is not valid.');
        }
      }
      if (
        typeof input.margins_json === 'string' &&
        utf8Length(input.margins_json) > MARGINS_MAX_BYTES
      ) {
        throw mockInvalidArgument('The margins value is too long.');
      }
      for (const token of [input.view_mode, input.fit]) {
        if (typeof token === 'string' && !TOKEN_RE.test(token)) {
          throw mockInvalidArgument('The book preferences are not valid.');
        }
      }
      for (const value of [input.font_scale, input.line_height, input.zoom]) {
        if (typeof value === 'number' && (!Number.isFinite(value) || value <= 0)) {
          throw mockInvalidArgument('The book preferences are not valid.');
        }
      }
      if (typeof input.zoom === 'number' && input.zoom > ZOOM_MAX) {
        throw mockInvalidArgument('The book preferences are not valid.');
      }
      if (typeof input.margins_json === 'string' && !isJsonText(input.margins_json)) {
        throw mockInvalidArgument('The book preferences are not valid.');
      }
      if (!knownBooks.has(bookId)) throw mockNotFoundError('The book is not in the library.');
      const current: BookPreferencesSummary = mockPrefs.get(bookId) ?? {
        book_id: bookId,
        reading_theme_id: null,
        font_scale: null,
        line_height: null,
        margins_json: null,
        reading_mode: null,
        view_mode: null,
        zoom: null,
        fit: null,
        updated_at: nowIso(),
      };
      const next: BookPreferencesSummary = { ...current, updated_at: nowIso() };
      for (const name of PREF_FIELDS) {
        if (clear.includes(name)) {
          (next as Record<string, unknown>)[name] = null;
        } else if (input[name] !== null && input[name] !== undefined) {
          (next as Record<string, unknown>)[name] = input[name];
        }
      }
      mockPrefs.set(bookId, next);
      return { ...next };
    },
    export_annotations_to_file: (args) => {
      const format = args?.format;
      if (format !== 'json' && format !== 'markdown') {
        throw mockInvalidArgument('The export format is not supported.');
      }
      const target = resolveMockGrant(args?.grant);
      const wanted = format === 'json' ? '.json' : '.md';
      if (!ABSOLUTE_PATH_RE.test(target) || !target.toLowerCase().endsWith(wanted)) {
        throw mockInvalidArgument('The export target is not valid.');
      }
      if (format === 'markdown') {
        const bookId = args?.bookId;
        if (!bookId) throw mockInvalidArgument('Markdown export requires a book id.');
        if (!knownBooks.has(bookId)) throw mockNotFoundError('The book is not in the library.');
      }
      // The mock has no file system; the real write is in the Rust command.
      return null;
    },
    import_annotations_from_file: (args) => {
      const source = resolveMockGrant(args?.grant);
      if (!ABSOLUTE_PATH_RE.test(source)) {
        throw mockInvalidArgument('The import source is not valid.');
      }
      // The mock reads no files; real parsing and merging are in Rust.
      return {
        books_added: 0,
        books_skipped: 0,
        annotations_added: 0,
        annotations_skipped: 0,
        tombstones: 0,
        progress_updated: 0,
        progress_skipped: 0,
      };
    },
    backups_list: () => (seed.backups ?? []).map((backup) => ({ ...backup })),
    import_annotations: (args) => {
      const doc = readMockExportDoc(args?.json ?? '');
      const report: ImportReport = {
        books_added: 0,
        books_skipped: 0,
        annotations_added: 0,
        annotations_skipped: 0,
        tombstones: 0,
        progress_updated: 0,
        progress_skipped: 0,
      };
      const resolved = new Map<string, string>();
      for (const book of doc.books) {
        if (knownBooks.has(book.id)) {
          resolved.set(book.id, book.id);
          continue;
        }
        const byQuickHash = [...knownBooks.values()].find(
          (known) => known.quick_hash === book.quick_hash && known.file_size === book.file_size,
        );
        if (byQuickHash) {
          resolved.set(book.id, byQuickHash.id);
          continue;
        }
        report.books_skipped += 1;
      }
      for (const row of doc.annotations) {
        const bookId = resolved.get(row.book_id);
        if (!bookId) {
          report.annotations_skipped += 1;
          continue;
        }
        if (annotations.some((existing) => existing.id === row.id)) {
          report.annotations_skipped += 1;
          continue;
        }
        if (row.deleted_at !== null) {
          // The mock keeps no tombstone (no AnnotationSummary field).
          report.tombstones += 1;
          continue;
        }
        annotations = [
          ...annotations,
          {
            id: row.id,
            book_id: bookId,
            kind: row.kind,
            color: row.color,
            quote: row.quote,
            note: row.note,
            locator_json: JSON.stringify(row.locator),
            anchored_hash: row.anchored_hash,
            created_at: row.created_at,
          },
        ];
        report.annotations_added += 1;
      }
      for (const row of doc.progress) {
        const bookId = resolved.get(row.book_id);
        if (!bookId) {
          report.progress_skipped += 1;
          continue;
        }
        // "Note for later" (v2): the user's note is not lost even if the progress row is skipped; the newly left one wins.
        const importedNote = typeof row.next_note === 'string' ? row.next_note.trim() : '';
        if (importedNote !== '' && typeof row.next_note_at === 'string') {
          const localNote = nextNotes.get(bookId);
          if (localNote === undefined || localNote.at < row.next_note_at) {
            nextNotes.set(bookId, { text: importedNote, at: row.next_note_at });
          }
        }
        const existing = progress.get(bookId);
        if (existing && existing.updated_at >= row.updated_at) {
          report.progress_skipped += 1;
          continue;
        }
        progress.set(bookId, {
          book_id: bookId,
          locator_json: JSON.stringify(row.locator),
          anchored_hash: row.anchored_hash,
          percent: row.percent,
          page_label: row.page_label,
          updated_at: row.updated_at,
        });
        report.progress_updated += 1;
      }
      return report;
    },
  };
  const listeners = new Map<EventName, Set<(payload: unknown) => void>>();
  /** Mock only: call counter (tests measure "0 `ai_*` while disabled"). */
  const callCounts = new Map<keyof CallMap, number>();

  return {
    async call<K extends keyof CallMap>(
      name: K,
      ...args: CallArgs<K>
    ): Promise<CallMap[K]['result']> {
      callCounts.set(name, (callCounts.get(name) ?? 0) + 1);
      const argsValue: CallMap[K]['args'] = (args as unknown[])[0] as CallMap[K]['args'];
      return handlers[name](argsValue);
    },
    async on(event, cb) {
      const set = listeners.get(event) ?? new Set<(payload: unknown) => void>();
      listeners.set(event, set);
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
    async pickBookFile() {
      return issueMockGrant(seed.pickedPath ?? null);
    },
    async pickOpenFile() {
      return issueMockGrant(seed.pickedPath ?? null);
    },
    async pickSaveFile() {
      return issueMockGrant(seed.pickedSavePath ?? null);
    },
    async pickFolder() {
      return issueMockGrant(seed.pickedFolder ?? null);
    },
    portableProbe: portable.probe,
    emitForTest(event, payload) {
      for (const cb of listeners.get(event) ?? []) cb(payload);
    },
    callCount(name) {
      return callCounts.get(name) ?? 0;
    },
  };
}
