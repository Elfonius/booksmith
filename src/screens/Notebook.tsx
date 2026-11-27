/**
 * Notebook: the Apprentice's memory browser (North Star `?view=notebook`).
 *
 * Left column: type filter + Turkish-folded search (`mem_search`) + page list.
 * Right column: page view; lines are separated by author mark, source chips
 * open the book/note, `[[links]]` go to the page, backlinks at the bottom.
 * Suggestions on top with a counter badge; each suggestion is applied only with user acceptance.
 * Forget flow: confirm → `mem_forget` → backup scan → "Also clear backups".
 *
 * Business rules live in Rust; this file has drawing, filtering, navigation and confirmation.
 * No network, no model calls, no chat panel.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { formatDate, formatNumber, t, type MessageKey } from '../i18n';
import {
  LIBRARY_PAGE_MAX,
  isIpcError,
  type Ipc,
  type MemBackupPurgeResult,
  type MemBackupTrace,
  type MemCitationSummary,
  type MemForgetReceipt,
  type MemLineSummary,
  type MemLinkSummary,
  type MemPageDetail,
  type MemPageSummary,
  type MemReconcileReport,
  type MemSearchHit,
  type MemSuggestionSummary,
} from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import { fold } from '../readers/pdf/fold';
import { Icon, ThemedIcon, type IconName } from '../shell/icons';
import { EmptySprite } from '../shell/sprites';
import { Mascot } from './Mascot';
import { PageHead } from '../shell/PageHead';
import { TopBarSlot } from '../shell/slots';
import type { Navigate } from '../shell/types';
import { Dialog, Menu, useToast, type MenuGroup } from '../shell/ui';
import { BookPages } from './notebook-hub/BookPages';
import { Journal } from './notebook-hub/Journal';
import { SectionBar, type NotebookSection } from './notebook-hub/Sections';
import { useLanguage, useStyleKind } from './workshop/hooks';
import '../styles/notebook.css';

const SEARCH_DEBOUNCE_MS = 150;
const UNDO_MS = 10_000;

/** Design preview: `?mock=1&state=empty` (same contract as Library). */
function mockEmptyState(mock: boolean): boolean {
  return mock && new URLSearchParams(window.location.search).get('state') === 'empty';
}
const PAGE_DATE_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
};

type LoadState = 'loading' | 'ready' | 'error';

const FILTERS = ['all', 'book', 'concept', 'person', 'thread', 'journal'] as const;
type FilterKind = (typeof FILTERS)[number];

const FILTER_LABEL: Record<FilterKind, MessageKey> = {
  all: 'notebook.kind.all',
  book: 'notebook.kind.book',
  concept: 'notebook.kind.concept',
  person: 'notebook.kind.person',
  thread: 'notebook.kind.thread',
  journal: 'notebook.kind.journal',
};

const KIND_LABEL: Record<string, MessageKey> = {
  book: 'notebook.kind.book',
  concept: 'notebook.kind.concept',
  thread: 'notebook.kind.thread',
  journal: 'notebook.kind.journal',
  profile: 'notebook.kind.profile',
  person: 'notebook.kind.person',
  generic: 'notebook.kind.generic',
};

const SUGGESTION_KIND: Record<string, MessageKey> = {
  create_page: 'notebook.suggestions.kind.create_page',
  append_line: 'notebook.suggestions.kind.append_line',
  edit_line: 'notebook.suggestions.kind.edit_line',
  retire_line: 'notebook.suggestions.kind.retire_line',
  merge_pages: 'notebook.suggestions.kind.merge_pages',
  add_link: 'notebook.suggestions.kind.add_link',
};

const AUTHOR_LABEL: Record<string, MessageKey> = {
  user: 'notebook.author.user',
  apprentice: 'notebook.author.apprentice',
  stat: 'notebook.author.stat',
};

const AUTHOR_ICON: Record<string, IconName> = {
  user: 'pagenote',
  apprentice: 'spark',
  stat: 'stats',
};

interface LinkTarget {
  id: string;
  title: string;
}

interface SourceView {
  kind: string;
  bookId: string | null;
  annotationId: string | null;
  page: number | null;
  quote: string | null;
}

interface ListRow {
  id: string;
  title: string;
  kind: string;
  date: string | null;
  snippet: string | null;
}

interface ForgetTarget {
  pageId: string;
  pageTitle: string;
  lineId: string | null;
  lineText: string | null;
}

interface MenuState {
  kind: 'page' | 'line';
  pageId: string;
  pageTitle: string;
  lineId: string | null;
  lineText: string | null;
  anchor: HTMLElement;
}

interface ReceiptState {
  receipt: MemForgetReceipt;
  target: ForgetTarget;
  traces: MemBackupTrace[] | null;
  scan: LoadState;
  purge: 'idle' | 'running' | 'done' | 'error';
  purged: number;
}

/**
 * In-page section label: in Smithy pixel-1 + ember bead and UPPERCASE (same label language as Settings, Stats, Notes).
 * Uppercasing is done with `toLocaleUpperCase(lang)`, not CSS `text-transform` (Turkish İ/I); in Minimal the text stays as written.
 */
function SectionLabel({ id, text }: { id?: string; text: string }): ReactNode {
  const smithy = useStyleKind() === 'smithy';
  const language = useLanguage();
  return (
    <h3 className="bs-nb-section-h" id={id}>
      {smithy ? text.toLocaleUpperCase(language) : text}
    </h3>
  );
}

function reasonOf(error: unknown): string {
  return t(errorKeyOf(isIpcError(error) ? error.code : 'unknown'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

function numberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function parseJsonObject(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function parseOps(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    if (Array.isArray(value)) {
      const first = value[0];
      return isRecord(first) ? first : {};
    }
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function parseLocatorPage(json: string | null): number | null {
  if (json === null) return null;
  const value = parseJsonObject(json);
  return value === null ? null : numberField(value, 'page');
}

function dateOf(iso: string | null): string {
  if (iso === null) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : formatDate(date, PAGE_DATE_FORMAT);
}

function displayKind(kind: string, subkind: string | null): string {
  if (kind === 'concept' && subkind === 'person') return 'person';
  return kind;
}

function kindLabel(kind: string): string {
  return t(KIND_LABEL[kind] ?? 'notebook.kind.generic');
}

function sortPages(list: readonly MemPageSummary[]): MemPageSummary[] {
  return [...list].sort(
    (left, right) =>
      right.updated_at.localeCompare(left.updated_at) || left.id.localeCompare(right.id),
  );
}

function sourceLabel(source: SourceView, books: Readonly<Record<string, string>>): string {
  if (source.kind === 'book') {
    const book = source.bookId === null ? null : (books[source.bookId] ?? null);
    if (book !== null && source.page !== null) {
      return t('notebook.source.book', { book, page: source.page });
    }
    if (book !== null) return t('notebook.source.book.nopage', { book });
    if (source.page !== null) return t('notebook.source.book.unknown', { page: source.page });
    return t('notebook.source.missing');
  }
  if (source.kind === 'annotation') return t('notebook.source.note');
  if (source.kind === 'user') return t('notebook.source.user');
  if (source.kind === 'stat') return t('notebook.source.stat');
  return t('notebook.source.missing');
}

function citationToSource(citation: MemCitationSummary): SourceView {
  return {
    kind: citation.source_kind,
    bookId: citation.source_kind === 'book' ? citation.source_id : null,
    annotationId: citation.source_kind === 'annotation' ? citation.source_id : null,
    page: parseLocatorPage(citation.locator_json),
    quote: citation.quote,
  };
}

function citationsFromUnknown(value: unknown): SourceView[] {
  if (!Array.isArray(value)) return [];
  const sources: SourceView[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const kind = stringField(entry, 'source_kind');
    if (kind === null) continue;
    sources.push({
      kind,
      bookId: stringField(entry, 'book_id'),
      annotationId: stringField(entry, 'annotation_id'),
      page: parseLocatorPage(stringField(entry, 'locator_json')),
      quote: stringField(entry, 'quote'),
    });
  }
  return sources;
}

function sourcesFromOps(ops: Record<string, unknown>): SourceView[] {
  const op = stringField(ops, 'op');
  if (op === 'append_line' && isRecord(ops.line)) {
    return citationsFromUnknown(ops.line.citations);
  }
  if (op === 'edit_line') return citationsFromUnknown(ops.citations);
  if (op === 'create_page' && Array.isArray(ops.lines)) {
    const sources: SourceView[] = [];
    for (const line of ops.lines) {
      if (isRecord(line)) sources.push(...citationsFromUnknown(line.citations));
    }
    return sources;
  }
  return [];
}

function operationName(ops: Record<string, unknown>): string | null {
  return stringField(ops, 'op');
}

function operationTitle(ops: Record<string, unknown>): string | null {
  return stringField(ops, 'title');
}

function operationBefore(ops: Record<string, unknown>): string | null {
  return stringField(ops, 'before');
}

function operationAfter(ops: Record<string, unknown>): string | null {
  return stringField(ops, 'text');
}

function proposedText(suggestion: MemSuggestionSummary, ops: Record<string, unknown>): string {
  const op = stringField(ops, 'op');
  if (op === 'append_line' && isRecord(ops.line)) return stringField(ops.line, 'text') ?? '';
  if (op === 'edit_line') return stringField(ops, 'text') ?? '';
  if (op === 'create_page' && Array.isArray(ops.lines)) {
    return ops.lines
      .map((line) => (isRecord(line) ? (stringField(line, 'text') ?? '') : ''))
      .filter((text) => text !== '')
      .join('\n');
  }
  return suggestion.diff_md ?? '';
}

function sourceForOperation(ops: Record<string, unknown>): SourceView[] {
  return sourcesFromOps(ops);
}

function targetPageId(suggestion: MemSuggestionSummary): string | null {
  return suggestion.page_id;
}

function suggestionLocked(ops: Record<string, unknown>, page: MemPageDetail | null): boolean {
  if (page === null || stringField(ops, 'op') !== 'edit_line') return false;
  const lineId = stringField(ops, 'line_id');
  return (
    lineId !== null && page.lines.some((line) => line.line_id === lineId && line.author === 'user')
  );
}

// ---------------------------------------------------------------- small pieces

function KindBadge({ kind }: { kind: string }): ReactNode {
  return (
    <span className="bs-nb-kind" data-kind={kind}>
      {kindLabel(kind)}
    </span>
  );
}

function AuthorTag({ author }: { author: string }): ReactNode {
  const known = author === 'user' || author === 'apprentice' || author === 'stat';
  const key = known ? author : 'user';
  return (
    <span className="bs-nb-author" data-author={key}>
      <span className="bs-nb-author-tile" aria-hidden="true">
        <Icon name={AUTHOR_ICON[key] ?? 'pagenote'} />
      </span>
      <span className="bs-nb-author-label">{t(AUTHOR_LABEL[key] ?? 'notebook.author.user')}</span>
    </span>
  );
}

function SourceChip({
  source,
  books,
  mock,
  navigate,
}: {
  source: SourceView;
  books: Readonly<Record<string, string>>;
  mock: boolean;
  navigate: Navigate;
}): ReactNode {
  const label = sourceLabel(source, books);
  if (source.kind === 'book' && source.bookId !== null) {
    return (
      <button
        type="button"
        className="bs-nb-cite"
        title={t('notebook.source.open.book')}
        onClick={() => {
          navigate('reader', {
            book: source.bookId,
            page: source.page === null ? null : String(source.page),
            mock: mock ? '1' : null,
          });
        }}
      >
        <Icon name="reading" />
        <span>{label}</span>
      </button>
    );
  }
  if (source.kind === 'annotation' && source.annotationId !== null) {
    return (
      <button
        type="button"
        className="bs-nb-cite"
        title={t('notebook.source.open.note')}
        onClick={() => {
          navigate('notes', { note: source.annotationId, mock: mock ? '1' : null });
        }}
      >
        <Icon name="pagenote" />
        <span>{label}</span>
      </button>
    );
  }
  return (
    <span className="bs-nb-cite" data-static="true">
      <Icon name={source.kind === 'stat' ? 'stats' : 'pagenote'} />
      <span>{label}</span>
    </span>
  );
}

function LinkedText({
  text,
  index,
  onOpen,
}: {
  text: string;
  index: ReadonlyMap<string, LinkTarget>;
  onOpen: (id: string) => void;
}): ReactNode {
  const parts: ReactNode[] = [];
  const pattern = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let last = 0;
  let match = pattern.exec(text);
  let key = 0;
  while (match !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const target = match[1] ?? '';
    const label = match[2] ?? target;
    const page = index.get(fold(target));
    if (page === undefined) {
      parts.push(
        <span
          className="bs-nb-link-missing"
          key={`link-${key}`}
          title={t('notebook.link.missing', { title: target })}
        >
          {label}
        </span>,
      );
    } else {
      parts.push(
        <button
          type="button"
          className="bs-nb-link"
          key={`link-${key}`}
          onClick={() => onOpen(page.id)}
        >
          {label}
        </button>,
      );
    }
    key += 1;
    last = pattern.lastIndex;
    match = pattern.exec(text);
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

// ---------------------------------------------------------------- suggestion card

function SuggestionCard({
  suggestion,
  kind,
  target,
  proposed,
  before,
  after,
  sources,
  reason,
  locked,
  editable,
  books,
  mock,
  navigate,
  onAccept,
  onAcceptEdited,
  onReject,
}: {
  suggestion: MemSuggestionSummary;
  kind: string;
  target: string;
  proposed: string;
  before: string | null;
  after: string | null;
  sources: readonly SourceView[];
  reason: string | null;
  locked: boolean;
  editable: boolean;
  books: Readonly<Record<string, string>>;
  mock: boolean;
  navigate: Navigate;
  onAccept: () => void;
  onAcceptEdited: (text: string) => void;
  onReject: () => void;
}): ReactNode {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(proposed);
  const blocked = locked || sources.length === 0;

  useEffect(() => {
    if (!editing) setDraft(proposed);
  }, [editing, proposed]);

  const body = editing ? (
    <label className="bs-nb-sug-edit">
      <span className="bs-nb-label">{t('notebook.suggestions.edit.label')}</span>
      <textarea
        className="bs-nb-input bs-nb-ta"
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setEditing(false);
          }
        }}
      />
    </label>
  ) : before !== null && after !== null ? (
    <div className="bs-nb-diff">
      <div className="bs-nb-diff-side" data-kind="before">
        <span className="bs-nb-label">{t('notebook.suggestions.before')}</span>
        <p>{before}</p>
      </div>
      <div className="bs-nb-diff-side" data-kind="after">
        <span className="bs-nb-label">{t('notebook.suggestions.after')}</span>
        <p>{after}</p>
      </div>
    </div>
  ) : (
    <div className="bs-nb-sug-text">
      <span className="bs-nb-label">{t('notebook.suggestions.proposed')}</span>
      <p>{proposed}</p>
    </div>
  );

  return (
    <article className="bs-nb-sug bs-plate" data-kind={kind}>
      <header className="bs-nb-sug-head">
        <span className="bs-nb-sug-kind" data-kind={kind}>
          {t(SUGGESTION_KIND[kind] ?? 'notebook.suggestions.kind.unknown')}
        </span>
        <span className="bs-nb-sug-target">{target}</span>
      </header>
      {body}
      <div className="bs-nb-sug-meta">
        <span className="bs-nb-label">{t('notebook.suggestions.source')}</span>
        <div className="bs-nb-cites">
          {sources.length === 0 ? (
            <span className="bs-nb-muted">{t('notebook.suggestions.source.none')}</span>
          ) : (
            sources.map((source, index) => (
              <SourceChip
                key={`${suggestion.id}-src-${index}`}
                source={source}
                books={books}
                mock={mock}
                navigate={navigate}
              />
            ))
          )}
        </div>
      </div>
      {reason === null ? null : (
        <p className="bs-nb-sug-reason">
          <span className="bs-nb-label">{t('notebook.suggestions.reason')}</span>
          <span>{reason}</span>
        </p>
      )}
      {locked ? (
        <p className="bs-nb-warn" role="status">
          {t('notebook.suggestions.locked')}
        </p>
      ) : null}
      <div className="bs-nb-sug-actions">
        {editing ? (
          <>
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              onClick={() => onAcceptEdited(draft)}
            >
              {t('notebook.suggestions.accept.save')}
            </button>
            <button type="button" className="bs-btn" onClick={() => setEditing(false)}>
              {t('notebook.suggestions.cancel')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              disabled={blocked}
              onClick={onAccept}
            >
              {t('notebook.suggestions.accept')}
            </button>
            <button
              type="button"
              className="bs-btn"
              disabled={blocked || !editable}
              onClick={() => setEditing(true)}
            >
              {t('notebook.suggestions.accept.edited')}
            </button>
            <button type="button" className="bs-btn bs-btn-quiet" onClick={onReject}>
              {t('notebook.suggestions.reject')}
            </button>
          </>
        )}
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- screen

export interface NotebookProps {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
  /** Which section is open at start; the default is derived book pages. */
  defaultSection?: NotebookSection;
}

/**
 * Notebook pages: section picker on top; Book pages and the Reading log are
 * DERIVED from notes (filled even when the Apprentice is off, not stored); Linked pages are the Apprentice's/user's pages.
 */
export function Notebook({
  ipc,
  mock,
  navigate,
  defaultSection = 'books',
}: NotebookProps): ReactNode {
  const [section, setSection] = useState<NotebookSection>(defaultSection);
  const sections = <SectionBar section={section} onSection={setSection} />;
  if (section === 'books') {
    return <BookPages ipc={ipc} mock={mock} navigate={navigate} sections={sections} />;
  }
  if (section === 'journal') {
    return <Journal ipc={ipc} mock={mock} navigate={navigate} sections={sections} />;
  }
  return <LinkedPages ipc={ipc} mock={mock} navigate={navigate} sections={sections} />;
}

function LinkedPages({
  ipc,
  mock,
  navigate,
  sections,
}: NotebookProps & { sections: ReactNode }): ReactNode {
  const toast = useToast();
  const emptyMock = mockEmptyState(mock);
  const [state, setState] = useState<LoadState>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [pages, setPages] = useState<MemPageSummary[]>([]);
  const [subkinds, setSubkinds] = useState<Record<string, string | null>>({});
  const [kind, setKind] = useState<FilterKind>('all');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<MemSearchHit[] | null>(null);
  const [searchState, setSearchState] = useState<LoadState>('ready');
  const [searchReload, setSearchReload] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemPageDetail | null>(null);
  const [detailState, setDetailState] = useState<LoadState>('loading');
  const [detailReload, setDetailReload] = useState(0);
  const [backlinks, setBacklinks] = useState<MemLinkSummary[] | null>(null);
  const [reconcile, setReconcile] = useState<MemReconcileReport | null>(null);
  const [bookTitles, setBookTitles] = useState<Record<string, string>>({});
  const [folder, setFolder] = useState<string | null>(null);
  const [folderState, setFolderState] = useState<LoadState>('loading');
  const [folderReload, setFolderReload] = useState(0);
  const [suggestions, setSuggestions] = useState<MemSuggestionSummary[]>([]);
  const [suggestionsState, setSuggestionsState] = useState<LoadState>('loading');
  const [suggestionsReload, setSuggestionsReload] = useState(0);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [suggestionPages, setSuggestionPages] = useState<Record<string, MemPageDetail>>({});
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [forget, setForget] = useState<ForgetTarget | null>(null);
  const [receipt, setReceipt] = useState<ReceiptState | null>(null);
  const [editingLine, setEditingLine] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [newLine, setNewLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const suggestionsButtonRef = useRef<HTMLButtonElement>(null);
  const forgetTrigger = useRef<HTMLElement | null>(null);
  const reconciled = useRef(false);
  const decisionBusy = useRef(false);
  const forgetBusy = useRef(false);

  // ---------------------------------------------------------------- initial load

  useEffect(() => {
    if (emptyMock) {
      setPages([]);
      setSelectedId(null);
      setState('ready');
      return undefined;
    }
    let active = true;
    setState('loading');
    ipc.call('mem_page_list', { kind: null }).then(
      (list) => {
        if (!active) return;
        setPages(sortPages(list));
        setSelectedId((current) =>
          current !== null && list.some((page) => page.id === current)
            ? current
            : (list[0]?.id ?? null),
        );
        setState('ready');
        const concepts = list.filter((page) => page.kind === 'concept');
        if (concepts.length === 0) return;
        Promise.all(
          concepts.map((page) =>
            ipc.call('mem_page_get', { id: page.id }).then(
              (found) => [page.id, found.subkind] as const,
              () => [page.id, null] as const,
            ),
          ),
        ).then((entries) => {
          if (active) setSubkinds(Object.fromEntries(entries));
        });
      },
      () => {
        if (active) setState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [emptyMock, ipc, reloadToken]);

  useEffect(() => {
    if (emptyMock) return undefined;
    if (reconciled.current) return;
    reconciled.current = true;
    let active = true;
    ipc.call('mem_reconcile').then(
      (report) => {
        if (!active) return;
        setReconcile(report);
        if (report.imported + report.rewritten + report.unknown_imported > 0) {
          setReloadToken((value) => value + 1);
        }
      },
      () => {
        // Reconciliation fails silently; the list still opens.
      },
    );
    return () => {
      active = false;
    };
  }, [emptyMock, ipc]);

  useEffect(() => {
    let active = true;
    ipc.call('library_books', { offset: 0, limit: LIBRARY_PAGE_MAX }).then(
      (page) => {
        if (!active) return;
        const next: Record<string, string> = {};
        for (const book of page.items) next[book.id] = book.title;
        setBookTitles(next);
      },
      () => {
        // The source chip is shown with the page number when there is no book name.
      },
    );
    return () => {
      active = false;
    };
  }, [ipc]);

  useEffect(() => {
    let active = true;
    setFolderState('loading');
    ipc.call('mem_export_folder_path').then(
      (value) => {
        if (!active) return;
        setFolder(value);
        setFolderState('ready');
      },
      () => {
        if (active) setFolderState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, folderReload]);

  useEffect(() => {
    if (emptyMock) {
      setSuggestions([]);
      setSuggestionsState('ready');
      return undefined;
    }
    let active = true;
    setSuggestionsState('loading');
    ipc.call('mem_suggestion_list').then(
      (rows) => {
        if (!active) return;
        setSuggestions(rows);
        setSuggestionsState('ready');
      },
      () => {
        if (active) setSuggestionsState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [emptyMock, ipc, suggestionsReload]);

  // ---------------------------------------------------------------- search

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === '') {
      setHits(null);
      setSearchState('ready');
      return undefined;
    }
    let active = true;
    setSearchState('loading');
    const timer = window.setTimeout(() => {
      ipc.call('mem_search', { query: trimmed }).then(
        (rows) => {
          if (!active) return;
          setHits(rows);
          setSearchState('ready');
        },
        () => {
          if (!active) return;
          setHits([]);
          setSearchState('error');
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [ipc, query, searchReload]);

  // `/` goes to search; it does not run while a dialog/menu is open or while typing in a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing = target !== null && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || typing) return;
      if (document.querySelector('[role="dialog"], [role="menu"]') !== null) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // ---------------------------------------------------------------- page detail

  useEffect(() => {
    if (selectedId === null) {
      setDetail(null);
      setBacklinks(null);
      setDetailState('ready');
      return undefined;
    }
    let active = true;
    setDetailState('loading');
    setBacklinks(null);
    Promise.all([
      ipc.call('mem_page_get', { id: selectedId }),
      ipc.call('mem_backlinks', { pageId: selectedId }).catch(() => [] as MemLinkSummary[]),
    ]).then(
      ([page, links]) => {
        if (!active) return;
        setDetail(page);
        setBacklinks(links.length === 0 ? page.backlinks : links);
        setDetailState('ready');
      },
      () => {
        if (active) setDetailState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [detailReload, ipc, selectedId]);

  // Suggestion target pages: read once to show the "your line" lock.
  useEffect(() => {
    if (!suggestionsOpen) return undefined;
    const ids = [
      ...new Set(
        suggestions
          .map((row) => row.page_id)
          .filter((id): id is string => id !== null && suggestionPages[id] === undefined),
      ),
    ];
    if (ids.length === 0) return undefined;
    let active = true;
    Promise.all(
      ids.map((id) =>
        ipc.call('mem_page_get', { id }).then(
          (page) => [id, page] as const,
          () => null,
        ),
      ),
    ).then((rows) => {
      if (!active) return;
      setSuggestionPages((current) => {
        const next = { ...current };
        for (const row of rows) if (row !== null) next[row[0]] = row[1];
        return next;
      });
    });
    return () => {
      active = false;
    };
  }, [ipc, suggestionPages, suggestions, suggestionsOpen]);

  // ---------------------------------------------------------------- derived

  const kindOf = useCallback(
    (summary: Pick<MemPageSummary, 'id' | 'kind'>): string =>
      displayKind(summary.kind, subkinds[summary.id] ?? null),
    [subkinds],
  );

  const filteredPages = useMemo(
    () => pages.filter((page) => kind === 'all' || kindOf(page) === kind),
    [kind, kindOf, pages],
  );

  const searchRows = useMemo(() => {
    if (hits === null) return [];
    return hits.filter((hit) => {
      if (kind === 'all') return true;
      return displayKind(hit.kind, subkinds[hit.page_id] ?? null) === kind;
    });
  }, [hits, kind, subkinds]);

  const searching = query.trim() !== '';
  const listRows = useMemo((): ListRow[] => {
    if (!searching) {
      return filteredPages.map((page) => ({
        id: page.id,
        title: page.title,
        kind: kindOf(page),
        date: page.updated_at,
        snippet: null,
      }));
    }
    return searchRows.map((hit) => ({
      id: hit.page_id,
      title: hit.title,
      kind: displayKind(hit.kind, subkinds[hit.page_id] ?? null),
      date: null,
      snippet: hit.line_text,
    }));
  }, [filteredPages, kindOf, searchRows, searching, subkinds]);

  const total = pages.length;
  const filtered = kind !== 'all' || searching;
  const countText = filtered
    ? t('notebook.sub.filtered', { shown: listRows.length, total, count: total })
    : t('notebook.sub', { count: total });

  const selectedSummary =
    selectedId === null ? null : (pages.find((page) => page.id === selectedId) ?? null);
  const selectedKind = displayKind(
    detail?.kind ?? selectedSummary?.kind ?? '',
    detail?.subkind ?? (selectedId === null ? null : (subkinds[selectedId] ?? null)),
  );

  const linkIndex = useMemo(() => {
    const next = new Map<string, LinkTarget>();
    for (const page of pages) {
      next.set(fold(page.title), page);
      next.set(fold(page.slug), page);
    }
    if (detail !== null) {
      for (const alias of detail.aliases) {
        const key = fold(alias);
        if (!next.has(key)) next.set(key, { id: detail.id, title: detail.title });
      }
    }
    return next;
  }, [detail, pages]);

  const pendingForPage = useMemo(() => {
    if (forget === null) return 0;
    return suggestions.filter((suggestion) => suggestion.page_id === forget.pageId).length;
  }, [forget, suggestions]);

  // ---------------------------------------------------------------- helpers

  const touchPage = useCallback((pageId: string, updatedAt: string): void => {
    setPages((current) =>
      sortPages(
        current.map((page) =>
          page.id === pageId ? { ...page, updated_at: updatedAt, rev: page.rev + 1 } : page,
        ),
      ),
    );
  }, []);

  const selectPage = useCallback((pageId: string): void => {
    setSelectedId(pageId);
    setEditingLine(null);
    setNewLine('');
  }, []);

  const openPage = useCallback(
    (pageId: string): void => {
      selectPage(pageId);
      const heading = document.getElementById('bs-nb-page-title');
      if (heading !== null) heading.focus();
    },
    [selectPage],
  );

  const openSuggestions = (): void => {
    setSuggestionsOpen(true);
  };

  /** When the dialog closes, returns focus to the opener (if still attached). */
  const restoreFocus = (element: HTMLElement | null): void => {
    requestAnimationFrame(() => {
      if (element !== null && element.isConnected) element.focus();
    });
  };

  const closeReceipt = (): void => {
    setReceipt(null);
    const first =
      listRef.current?.querySelector<HTMLElement>('[data-page]') ?? suggestionsButtonRef.current;
    restoreFocus(first);
  };

  const copyFolder = async (): Promise<void> => {
    if (folder === null) return;
    try {
      if (navigator.clipboard === undefined) throw new Error('clipboard-unavailable');
      await navigator.clipboard.writeText(folder);
      toast(t('notebook.files.copied'));
      setLive(t('notebook.files.copied'));
    } catch {
      toast(t('notebook.files.copy.failed'));
    }
  };

  // ---------------------------------------------------------------- row actions

  const startEdit = (line: MemLineSummary): void => {
    setEditingLine(line.line_id);
    setEditText(line.text);
    setLive('');
  };

  const cancelEdit = (): void => {
    setEditingLine(null);
    setEditText('');
  };

  const saveEdit = async (line: MemLineSummary): Promise<void> => {
    if (detail === null || busy) return;
    setBusy(true);
    try {
      const updated = await ipc.call('mem_line_edit', {
        input: {
          page_id: detail.id,
          line_id: line.line_id,
          text: editText,
          citations: null,
        },
      });
      setDetail((current) =>
        current === null
          ? current
          : {
              ...current,
              lines: current.lines.map((row) => (row.line_id === updated.line_id ? updated : row)),
              rev: current.rev + 1,
              updated_at: new Date().toISOString(),
            },
      );
      touchPage(detail.id, new Date().toISOString());
      cancelEdit();
      setLive(t('notebook.page.saved'));
    } catch (error: unknown) {
      toast(t('notebook.page.save.failed', { reason: reasonOf(error) }));
    } finally {
      setBusy(false);
    }
  };

  const deleteLine = async (line: MemLineSummary): Promise<void> => {
    if (detail === null || busy) return;
    setBusy(true);
    try {
      await ipc.call('mem_line_delete', { pageId: detail.id, lineId: line.line_id });
      setDetail((current) =>
        current === null
          ? current
          : {
              ...current,
              lines: current.lines.filter((row) => row.line_id !== line.line_id),
              rev: current.rev + 1,
              updated_at: new Date().toISOString(),
            },
      );
      touchPage(detail.id, new Date().toISOString());
      setEditingLine(null);
      setLive(t('notebook.page.deleted'));
    } catch (error: unknown) {
      toast(t('notebook.page.delete.failed', { reason: reasonOf(error) }));
    } finally {
      setBusy(false);
    }
  };

  const addLine = async (): Promise<void> => {
    if (detail === null || busy || newLine.trim() === '') return;
    setBusy(true);
    try {
      const line = await ipc.call('mem_line_add', {
        input: { page_id: detail.id, text: newLine.trim(), citations: [] },
      });
      setDetail((current) =>
        current === null
          ? current
          : {
              ...current,
              lines: [...current.lines, line],
              rev: current.rev + 1,
              updated_at: new Date().toISOString(),
            },
      );
      touchPage(detail.id, new Date().toISOString());
      setNewLine('');
      setLive(t('notebook.page.added'));
    } catch (error: unknown) {
      toast(t('notebook.page.add.failed', { reason: reasonOf(error) }));
    } finally {
      setBusy(false);
    }
  };

  // ---------------------------------------------------------------- suggestions

  const acceptSuggestion = async (
    suggestion: MemSuggestionSummary,
    mode: 'plain' | 'edited',
    editedText: string,
  ): Promise<void> => {
    if (decisionBusy.current) return;
    decisionBusy.current = true;
    const ops = parseOps(suggestion.ops_json);
    const pageId = targetPageId(suggestion);
    const op = stringField(ops, 'op') ?? suggestion.kind;
    let beforePage: MemPageDetail | null = null;
    if (pageId !== null) {
      beforePage = await ipc.call('mem_page_get', { id: pageId }).catch(() => null);
    }
    try {
      let page: MemPageDetail;
      if (mode === 'edited') {
        let edited = { ...ops };
        if (op === 'append_line' && isRecord(ops.line)) {
          edited = { ...ops, line: { ...ops.line, text: editedText } };
        } else if (op === 'edit_line') {
          edited = { ...ops, text: editedText };
        } else if (op === 'create_page') {
          const existing = Array.isArray(ops.lines) ? ops.lines : [];
          const lines = editedText
            .split('\n')
            .map((text) => text.trim())
            .filter((text) => text !== '');
          edited = {
            ...ops,
            lines: lines.map((text, index) =>
              isRecord(existing[index])
                ? { ...(existing[index] as Record<string, unknown>), text }
                : { text },
            ),
          };
        }
        page = await ipc.call('mem_suggestion_accept_edited', {
          suggestionId: suggestion.id,
          editedOpsJson: JSON.stringify(edited),
        });
      } else {
        page = await ipc.call('mem_suggestion_accept', { suggestionId: suggestion.id });
      }

      setSuggestions((current) => current.filter((row) => row.id !== suggestion.id));
      setSuggestionPages((current) => ({ ...current, [page.id]: page }));

      if (pageId !== null) {
        setDetail((current) => (current?.id === page.id ? page : current));
        touchPage(page.id, page.updated_at);
      } else {
        setSelectedId(page.id);
        setReloadToken((value) => value + 1);
      }

      let undo: (() => void) | null = null;
      if (beforePage !== null) {
        const previousLines = beforePage.lines;
        if (op === 'append_line') {
          const added = page.lines.find(
            (line) => !previousLines.some((old) => old.line_id === line.line_id),
          );
          if (added !== undefined) {
            undo = (): void => {
              void ipc.call('mem_line_delete', { pageId: page.id, lineId: added.line_id }).then(
                () => {
                  setDetail((current) =>
                    current === null
                      ? current
                      : {
                          ...current,
                          lines: current.lines.filter((row) => row.line_id !== added.line_id),
                        },
                  );
                  setLive(t('notebook.page.deleted'));
                },
                (error: unknown) => {
                  toast(t('notebook.page.delete.failed', { reason: reasonOf(error) }));
                },
              );
            };
          }
        } else if (op === 'edit_line') {
          const lineId = stringField(ops, 'line_id');
          const previous = previousLines.find((line) => line.line_id === lineId);
          if (lineId !== null && previous !== undefined) {
            undo = (): void => {
              void ipc
                .call('mem_line_edit', {
                  input: {
                    page_id: page.id,
                    line_id: lineId,
                    text: previous.text,
                    citations: null,
                  },
                })
                .then(
                  () => {
                    setDetailReload((value) => value + 1);
                    setLive(t('notebook.page.saved'));
                  },
                  (error: unknown) => {
                    toast(t('notebook.page.save.failed', { reason: reasonOf(error) }));
                  },
                );
            };
          }
        }
      }

      const message =
        mode === 'edited'
          ? t('notebook.suggestions.edited.accepted')
          : undo === null
            ? t('notebook.suggestions.accepted')
            : t('notebook.suggestions.accepted.undo');
      setLive(message);
      toast(
        message,
        undo === null ? undefined : { label: t('toast.undo'), onAction: undo, ttlMs: UNDO_MS },
      );
    } catch (error: unknown) {
      toast(t('notebook.suggestions.failed', { reason: reasonOf(error) }));
    } finally {
      decisionBusy.current = false;
    }
  };

  const rejectSuggestion = async (suggestion: MemSuggestionSummary): Promise<void> => {
    if (decisionBusy.current) return;
    decisionBusy.current = true;
    try {
      await ipc.call('mem_suggestion_reject', { suggestionId: suggestion.id });
      setSuggestions((current) => current.filter((row) => row.id !== suggestion.id));
      setLive(t('notebook.suggestions.rejected'));
    } catch (error: unknown) {
      toast(t('notebook.suggestions.failed', { reason: reasonOf(error) }));
    } finally {
      decisionBusy.current = false;
    }
  };

  // ---------------------------------------------------------------- forget

  const scanBackups = async (target: ForgetTarget): Promise<void> => {
    setReceipt((current) => (current === null ? current : { ...current, scan: 'loading' }));
    try {
      const traces = await ipc.call('mem_forget_backup_scan', {
        pageId: target.pageId,
        token: null,
      });
      setReceipt((current) => (current === null ? current : { ...current, traces, scan: 'ready' }));
    } catch {
      setReceipt((current) =>
        current === null ? current : { ...current, traces: [], scan: 'error' },
      );
    }
  };

  const runForget = async (target: ForgetTarget): Promise<void> => {
    if (forgetBusy.current) return;
    forgetBusy.current = true;
    const trigger = forgetTrigger.current;
    forgetTrigger.current = null;
    try {
      const found = await ipc.call('mem_forget', {
        pageId: target.pageId,
        lineId: target.lineId,
      });
      setForget(null);
      if (target.lineId === null) {
        const remaining = pages.filter((page) => page.id !== target.pageId);
        setPages(remaining);
        setSelectedId((current) =>
          current === target.pageId ? (remaining[0]?.id ?? null) : current,
        );
        setSuggestions((current) =>
          current.filter((suggestion) => suggestion.page_id !== target.pageId),
        );
        setDetail((current) => (current?.id === target.pageId ? null : current));
      } else {
        setDetailReload((value) => value + 1);
      }
      setReceipt({
        receipt: found,
        target,
        traces: null,
        scan: 'loading',
        purge: 'idle',
        purged: 0,
      });
      setLive(t('notebook.forget.done', { count: found.backups_remaining }));
      await scanBackups(target);
    } catch (error: unknown) {
      restoreFocus(trigger);
      toast(t('notebook.forget.failed', { reason: reasonOf(error) }));
    } finally {
      forgetBusy.current = false;
    }
  };

  const purgeBackups = async (): Promise<void> => {
    if (receipt === null || receipt.purge === 'running') return;
    setReceipt((current) => (current === null ? current : { ...current, purge: 'running' }));
    try {
      const result: MemBackupPurgeResult = await ipc.call('mem_forget_backup_purge', {
        pageId: receipt.target.pageId,
        token: null,
      });
      setReceipt((current) =>
        current === null
          ? current
          : { ...current, traces: [], purge: 'done', purged: result.purged },
      );
      setLive(t('notebook.forget.backups.purged', { count: result.purged }));
    } catch (error: unknown) {
      setReceipt((current) => (current === null ? current : { ...current, purge: 'error' }));
      toast(t('notebook.forget.backups.purge.failed', { reason: reasonOf(error) }));
    }
  };

  const keepBackups = (): void => {
    setLive(t('notebook.forget.backups.kept'));
    closeReceipt();
  };

  // ---------------------------------------------------------------- drawing

  const listBody: ReactNode = (() => {
    const activeRowId =
      selectedId !== null && listRows.some((row) => row.id === selectedId)
        ? selectedId
        : (listRows[0]?.id ?? null);
    if (state === 'loading') {
      return (
        <>
          <p className="bs-sr" role="status">
            {t('notebook.loading')}
          </p>
          {Array.from({ length: 6 }, (_, index) => (
            <span className="bs-nb-skel bs-skel" aria-hidden="true" key={`skel-${index}`} />
          ))}
        </>
      );
    }
    if (state === 'error') {
      return (
        <div className="bs-nb-inline-error" role="alert">
          <p>{t('notebook.error.p')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-plate"
            onClick={() => setReloadToken((value) => value + 1)}
          >
            {t('notebook.error.retry')}
          </button>
        </div>
      );
    }
    if (searching && searchState === 'loading') {
      return (
        <>
          <p className="bs-sr" role="status">
            {t('notebook.loading')}
          </p>
          {Array.from({ length: 4 }, (_, index) => (
            <span className="bs-nb-skel bs-skel" aria-hidden="true" key={`search-${index}`} />
          ))}
        </>
      );
    }
    if (searching && searchState === 'error') {
      return (
        <div className="bs-nb-inline-error" role="alert">
          <p>{t('notebook.error.p')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-plate"
            onClick={() => setSearchReload((value) => value + 1)}
          >
            {t('notebook.error.retry')}
          </button>
        </div>
      );
    }
    // When the notebook is completely empty (0 pages, no search/filter) "no match" is misleading;
    // the right panel's empty state already explains, the left list stays empty.
    if (listRows.length === 0 && !(total === 0 && !filtered)) {
      return (
        <div className="bs-nb-rail-empty" role="status">
          <p>{searching ? t('notebook.none.hq', { q: query.trim() }) : t('notebook.none.h')}</p>
          <p className="bs-nb-muted">{t('notebook.none.p')}</p>
          <div className="bs-nb-inline-actions">
            {searching ? (
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                {t('notebook.none.clearq')}
              </button>
            ) : null}
            {filtered ? (
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => {
                  setQuery('');
                  setKind('all');
                }}
              >
                {t('notebook.none.reset')}
              </button>
            ) : null}
          </div>
        </div>
      );
    }
    return (
      <div
        ref={listRef}
        id="bs-nb-list"
        className="bs-nb-list"
        onKeyDown={(event) => {
          const target = event.target as HTMLElement;
          const current = target.closest<HTMLElement>('[data-page]');
          if (current === null) return;
          const buttons = Array.from(
            listRef.current?.querySelectorAll<HTMLButtonElement>('[data-page]') ?? [],
          );
          const index = buttons.findIndex((button) => button.dataset.page === current.dataset.page);
          let next = -1;
          if (event.key === 'ArrowDown') next = index + 1;
          else if (event.key === 'ArrowUp') next = index - 1;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = buttons.length - 1;
          if (next < 0) return;
          event.preventDefault();
          buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
        }}
      >
        {listRows.map((row) => (
          <button
            type="button"
            className="bs-nb-item"
            key={row.id}
            data-page={row.id}
            aria-current={selectedId === row.id ? 'true' : undefined}
            tabIndex={activeRowId === row.id ? 0 : -1}
            onClick={() => selectPage(row.id)}
          >
            <span className="bs-nb-item-top">
              <span className="bs-nb-item-title">{row.title}</span>
              <KindBadge kind={row.kind} />
            </span>
            {row.snippet === null ? (
              <span className="bs-nb-item-date">{dateOf(row.date)}</span>
            ) : (
              <span className="bs-nb-item-snippet">
                <Icon name="search" />
                <span>{row.snippet}</span>
              </span>
            )}
          </button>
        ))}
      </div>
    );
  })();

  const pageBody: ReactNode = (() => {
    if (state === 'error') {
      return (
        <div className="bs-nb-invite bs-frame" role="alert">
          <h2>{t('notebook.error.h')}</h2>
          <p>{t('notebook.error.p')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-primary"
            onClick={() => setReloadToken((value) => value + 1)}
          >
            {t('notebook.error.retry')}
          </button>
        </div>
      );
    }
    if (state === 'ready' && total === 0) {
      return (
        <div className="bs-nb-invite bs-frame" role="status">
          <span className="bs-nb-invite-art bs-empty-host" aria-hidden="true">
            <EmptySprite name="notes" />
            <span className="bs-empty-icon">
              <ThemedIcon name="notebook" />
            </span>
          </span>
          <h2>{t('notebook.empty.h')}</h2>
          <p>{t('notebook.empty.p')}</p>
          <p className="bs-nb-invite-diff">{t('notebook.empty.diff')}</p>
          <button type="button" className="bs-btn bs-btn-primary" onClick={() => navigate('notes')}>
            {t('notebook.empty.go')}
          </button>
        </div>
      );
    }
    if (state === 'ready' && listRows.length === 0 && filtered) {
      return (
        <div className="bs-nb-invite bs-frame" role="status">
          <span className="bs-nb-invite-art" aria-hidden="true">
            <Icon name="search" />
          </span>
          <h2>{searching ? t('notebook.none.hq', { q: query.trim() }) : t('notebook.none.h')}</h2>
          <p>{t('notebook.none.p')}</p>
          <div className="bs-nb-inline-actions">
            {searching ? (
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                {t('notebook.none.clearq')}
              </button>
            ) : null}
            <button
              type="button"
              className="bs-btn bs-btn-plate"
              onClick={() => {
                setQuery('');
                setKind('all');
              }}
            >
              {t('notebook.none.reset')}
            </button>
          </div>
        </div>
      );
    }
    if (detailState === 'loading' || state === 'loading') {
      return (
        <div className="bs-nb-page-skel" aria-busy="true">
          <p className="bs-sr" role="status">
            {t('notebook.page.loading')}
          </p>
          <span className="bs-nb-skel-title bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line short bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line bs-skel" aria-hidden="true" />
        </div>
      );
    }
    if (detailState === 'error') {
      return (
        <div className="bs-nb-invite bs-frame" role="alert">
          <h2>{t('notebook.page.error.h')}</h2>
          <p>{t('notebook.page.error.p')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-primary"
            onClick={() => setDetailReload((value) => value + 1)}
          >
            {t('notebook.page.error.retry')}
          </button>
        </div>
      );
    }
    if (detail === null) {
      return (
        <div className="bs-nb-invite bs-frame" role="status">
          <span className="bs-nb-invite-art" aria-hidden="true">
            <ThemedIcon name="notebook" />
          </span>
          <h2>{t('notebook.empty.h')}</h2>
          <p>{t('notebook.empty.p')}</p>
        </div>
      );
    }

    return (
      <article className="bs-nb-page" aria-labelledby="bs-nb-page-title">
        <header className="bs-nb-page-head">
          <div className="bs-nb-page-titleblock">
            <KindBadge kind={selectedKind} />
            <h2 className="bs-nb-page-title" id="bs-nb-page-title" tabIndex={-1}>
              {detail.title}
            </h2>
            <p className="bs-nb-page-meta">
              <span>{t('notebook.page.updated', { date: dateOf(detail.updated_at) })}</span>
              <span>{t('notebook.page.lines', { count: detail.lines.length })}</span>
            </p>
          </div>
          <button
            type="button"
            className="bs-nb-icon-btn"
            aria-label={t('notebook.page.more')}
            title={t('notebook.page.more')}
            aria-haspopup="menu"
            onClick={(event) =>
              setMenu({
                kind: 'page',
                pageId: detail.id,
                pageTitle: detail.title,
                lineId: null,
                lineText: null,
                anchor: event.currentTarget,
              })
            }
          >
            <Icon name="more" />
          </button>
        </header>

        {detail.lines.length === 0 ? (
          <p className="bs-nb-page-empty">{t('notebook.page.no.lines')}</p>
        ) : (
          <ol className="bs-nb-lines">
            {detail.lines.map((line) => (
              <li className="bs-nb-line" data-author={line.author} key={line.line_id}>
                <div className="bs-nb-line-head">
                  <AuthorTag author={line.author} />
                  <div className="bs-nb-line-actions">
                    <button
                      type="button"
                      className="bs-nb-icon-btn"
                      aria-label={t('notebook.page.edit')}
                      title={t('notebook.page.edit')}
                      onClick={() => startEdit(line)}
                    >
                      <Icon name="pagenote" />
                    </button>
                    <button
                      type="button"
                      className="bs-nb-icon-btn"
                      aria-label={t('notebook.line.more')}
                      title={t('notebook.line.more')}
                      aria-haspopup="menu"
                      onClick={(event) =>
                        setMenu({
                          kind: 'line',
                          pageId: detail.id,
                          pageTitle: detail.title,
                          lineId: line.line_id,
                          lineText: line.text,
                          anchor: event.currentTarget,
                        })
                      }
                    >
                      <Icon name="more" />
                    </button>
                  </div>
                </div>
                {editingLine === line.line_id ? (
                  <div className="bs-nb-edit">
                    <label className="bs-nb-label" htmlFor={`bs-nb-edit-${line.line_id}`}>
                      {t('notebook.page.edit.label')}
                    </label>
                    <textarea
                      id={`bs-nb-edit-${line.line_id}`}
                      className="bs-nb-input bs-nb-ta"
                      value={editText}
                      autoFocus
                      onChange={(event) => setEditText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault();
                          void saveEdit(line);
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          cancelEdit();
                        }
                      }}
                    />
                    <div className="bs-nb-inline-actions">
                      <button
                        type="button"
                        className="bs-btn bs-btn-primary"
                        disabled={busy || editText.trim() === ''}
                        onClick={() => void saveEdit(line)}
                      >
                        {t('notebook.page.save')}
                      </button>
                      <button type="button" className="bs-btn" onClick={cancelEdit}>
                        {t('notebook.page.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="bs-nb-text">
                    <LinkedText text={line.text} index={linkIndex} onOpen={openPage} />
                  </p>
                )}
                {line.citations.length === 0 ? null : (
                  <div className="bs-nb-cites">
                    {line.citations.map((citation) => (
                      <SourceChip
                        key={`${line.line_id}-${citation.key}`}
                        source={citationToSource(citation)}
                        books={bookTitles}
                        mock={mock}
                        navigate={navigate}
                      />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}

        <div className="bs-nb-composer">
          <label className="bs-nb-label" htmlFor="bs-nb-add">
            {t('notebook.page.add.label')}
          </label>
          <textarea
            id="bs-nb-add"
            className="bs-nb-input bs-nb-ta"
            placeholder={t('notebook.page.add.ph')}
            value={newLine}
            onChange={(event) => setNewLine(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void addLine();
              } else if (event.key === 'Escape' && newLine !== '') {
                event.preventDefault();
                setNewLine('');
              }
            }}
          />
          <div className="bs-nb-inline-actions">
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              disabled={busy || newLine.trim() === ''}
              onClick={() => void addLine()}
            >
              {t('notebook.page.add')}
            </button>
          </div>
        </div>

        <section className="bs-nb-backlinks" aria-labelledby="bs-nb-backlinks-h">
          <SectionLabel id="bs-nb-backlinks-h" text={t('notebook.backlinks')} />
          {backlinks === null ? (
            <p className="bs-nb-muted" role="status">
              {t('notebook.page.loading')}
            </p>
          ) : backlinks.length === 0 ? (
            <p className="bs-nb-muted">{t('notebook.backlinks.empty')}</p>
          ) : (
            <ul className="bs-nb-backlink-list">
              {backlinks.map((link) => (
                <li key={link.id}>
                  <button
                    type="button"
                    className="bs-nb-backlink"
                    onClick={() => openPage(link.id)}
                  >
                    <Icon name="link" />
                    <span>{link.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </article>
    );
  })();

  const suggestionsBody: ReactNode = (() => {
    if (suggestionsState === 'loading') {
      return (
        <div className="bs-nb-sug-list" aria-busy="true">
          <p className="bs-sr" role="status">
            {t('notebook.suggestions.loading')}
          </p>
          {Array.from({ length: 3 }, (_, index) => (
            <span className="bs-nb-skel-sug bs-skel" aria-hidden="true" key={`sug-${index}`} />
          ))}
        </div>
      );
    }
    if (suggestionsState === 'error') {
      return (
        <div className="bs-nb-inline-error" role="alert">
          <p>{t('notebook.suggestions.error')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-plate"
            onClick={() => setSuggestionsReload((value) => value + 1)}
          >
            {t('notebook.suggestions.retry')}
          </button>
        </div>
      );
    }
    if (suggestions.length === 0) {
      return (
        <div className="bs-nb-sug-empty" role="status">
          <Mascot pose="reading" />
          <h3>{t('notebook.suggestions.empty.h')}</h3>
          <p>{t('notebook.suggestions.empty.p')}</p>
        </div>
      );
    }
    return (
      <div className="bs-nb-sug-list">
        <p className="bs-nb-calm">{t('notebook.suggestions.calm')}</p>
        {suggestions.map((suggestion) => {
          const ops = parseOps(suggestion.ops_json);
          const op = operationName(ops) ?? suggestion.kind;
          const pageId = targetPageId(suggestion);
          const targetPage =
            pageId === null ? null : (pages.find((page) => page.id === pageId) ?? null);
          const createTitle = operationTitle(ops);
          const target =
            op === 'create_page'
              ? t('notebook.suggestions.target.new', {
                  title: createTitle ?? t('notebook.suggestions.target.none'),
                })
              : (targetPage?.title ?? t('notebook.suggestions.target.none'));
          const sources = sourceForOperation(ops);
          const before = op === 'edit_line' ? operationBefore(ops) : null;
          const after = op === 'edit_line' ? operationAfter(ops) : null;
          const pageForLock =
            pageId === null
              ? null
              : (suggestionPages[pageId] ?? (detail?.id === pageId ? detail : null));
          const locked = suggestionLocked(ops, pageForLock);
          return (
            <SuggestionCard
              key={suggestion.id}
              suggestion={suggestion}
              kind={op}
              target={target}
              proposed={proposedText(suggestion, ops)}
              before={before}
              after={after}
              sources={sources}
              reason={null}
              locked={locked}
              editable={op === 'append_line' || op === 'edit_line' || op === 'create_page'}
              books={bookTitles}
              mock={mock}
              navigate={navigate}
              onAccept={() => void acceptSuggestion(suggestion, 'plain', '')}
              onAcceptEdited={(text) => void acceptSuggestion(suggestion, 'edited', text)}
              onReject={() => void rejectSuggestion(suggestion)}
            />
          );
        })}
      </div>
    );
  })();

  const menuGroups: MenuGroup[] =
    menu === null
      ? []
      : menu.kind === 'page'
        ? [
            {
              id: 'page',
              radio: false,
              items: [{ id: 'forget', label: t('notebook.page.menu.forget') }],
            },
          ]
        : [
            {
              id: 'line',
              radio: false,
              items: [
                { id: 'edit', label: t('notebook.line.menu.edit') },
                { id: 'delete', label: t('notebook.line.menu.delete') },
                { id: 'forget', label: t('notebook.line.menu.forget') },
              ],
            },
          ];

  const reconcileCount =
    reconcile === null ? 0 : reconcile.imported + reconcile.rewritten + reconcile.unknown_imported;

  const pageDetailForForget = detail?.id === forget?.pageId ? detail : null;
  const linkCountForForget =
    pageDetailForForget === null
      ? 0
      : (backlinks?.length ?? pageDetailForForget.backlinks.length) +
        pageDetailForForget.outgoing.length;

  return (
    <>
      <TopBarSlot>
        <div className="bs-nb-top">
          <PageHead title={t('notebook.title')} sub={state === 'ready' ? countText : ''} />
          <button
            ref={suggestionsButtonRef}
            type="button"
            className="bs-btn bs-btn-primary bs-nb-sugbutton"
            aria-haspopup="dialog"
            aria-expanded={suggestionsOpen ? 'true' : 'false'}
            aria-label={t('notebook.suggestions.button.count', { count: suggestions.length })}
            onClick={openSuggestions}
          >
            <Icon name="spark" />
            <span>{t('notebook.suggestions.button')}</span>
            <span className="bs-nb-badge" aria-hidden="true">
              {formatNumber(suggestions.length)}
            </span>
          </button>
        </div>
      </TopBarSlot>

      <div className="bs-nb" data-state={state} data-kind={kind}>
        {sections}
        {reconcileCount > 0 ? (
          <p className="bs-nb-strip" role="status">
            <Icon name="check" />
            <span>{t('notebook.reconcile', { count: reconcileCount })}</span>
          </p>
        ) : null}

        <div className="bs-nb-body">
          <aside className="bs-nb-railbox bs-panel" aria-label={t('notebook.list.label')}>
            <div className="bs-nb-rail">
              <label className="bs-search bs-nb-search" role="search">
                <ThemedIcon name="search" />
                <input
                  ref={searchRef}
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t('notebook.search.placeholder')}
                  aria-label={t('notebook.search.label')}
                  aria-controls="bs-nb-list"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && query !== '') {
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery('');
                    } else if (event.key === 'ArrowDown') {
                      const first = listRef.current?.querySelector<HTMLElement>('[data-page]');
                      if (first !== null && first !== undefined) {
                        event.preventDefault();
                        first.focus();
                      }
                    }
                  }}
                />
                {query === '' ? (
                  <span className="bs-kbd" aria-hidden="true">
                    /
                  </span>
                ) : (
                  <button
                    type="button"
                    className="bs-clear"
                    aria-label={t('notebook.search.clear')}
                    onClick={() => {
                      setQuery('');
                      searchRef.current?.focus();
                    }}
                  >
                    <Icon name="x" />
                  </button>
                )}
              </label>
              <div
                className="bs-seg bs-nb-kinds"
                role="group"
                aria-label={t('notebook.kinds.label')}
              >
                {FILTERS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className="bs-chip"
                    aria-pressed={kind === value ? 'true' : 'false'}
                    data-kind={value}
                    onClick={() => setKind(value)}
                  >
                    {t(FILTER_LABEL[value])}
                  </button>
                ))}
              </div>
              <div className="bs-nb-listwrap">{listBody}</div>
            </div>
          </aside>

          <section className="bs-nb-case bs-frame" aria-label={t('notebook.title')}>
            <div className="bs-nb-scroll bs-scroll">{pageBody}</div>
          </section>
        </div>

        <div className="bs-nb-files bs-plate">
          <div className="bs-nb-files-text">
            <b>{t('notebook.files.h')}</b>
            <span>{t('notebook.files.p')}</span>
          </div>
          {folderState === 'loading' ? (
            <span className="bs-nb-muted">{t('notebook.files.loading')}</span>
          ) : folderState === 'error' || folder === null ? (
            <span className="bs-nb-muted">{t('notebook.files.failed')}</span>
          ) : (
            <code className="bs-nb-path" lang="en">
              {folder}
            </code>
          )}
          {folder === null ? null : (
            <button type="button" className="bs-btn bs-btn-plate" onClick={() => void copyFolder()}>
              {t('notebook.files.copy')}
            </button>
          )}
          {folderState === 'error' ? (
            <button
              type="button"
              className="bs-btn bs-btn-plate"
              onClick={() => setFolderReload((value) => value + 1)}
            >
              {t('notebook.error.retry')}
            </button>
          ) : null}
        </div>

        <p className="bs-sr" aria-live="polite">
          {live}
        </p>
      </div>

      {menu === null ? null : (
        <Menu
          anchor={menu.anchor}
          groups={menuGroups}
          label={menu.kind === 'page' ? t('notebook.page.more') : t('notebook.line.more')}
          onPick={(id) => {
            if (id === 'forget') {
              forgetTrigger.current = menu.anchor;
              setForget({
                pageId: menu.pageId,
                pageTitle: menu.pageTitle,
                lineId: menu.lineId,
                lineText: menu.lineText,
              });
            } else if (id === 'edit' && menu.lineId !== null && detail !== null) {
              const line = detail.lines.find((row) => row.line_id === menu.lineId);
              if (line !== undefined) startEdit(line);
            } else if (id === 'delete' && menu.lineId !== null && detail !== null) {
              const line = detail.lines.find((row) => row.line_id === menu.lineId);
              if (line !== undefined) void deleteLine(line);
            }
          }}
          onClose={() => setMenu(null)}
        />
      )}

      {forget === null ? null : (
        <Dialog
          title={
            forget.lineId === null
              ? t('notebook.forget.title.page')
              : t('notebook.forget.title.line')
          }
          onClose={() => {
            setForget(null);
            restoreFocus(forgetTrigger.current);
          }}
          actions={[
            { label: t('notebook.forget.keep') },
            {
              label: t('notebook.forget.ok'),
              primary: true,
              onClick: () => {
                void runForget(forget);
              },
            },
          ]}
          body={
            <div className="bs-nb-forget">
              {forget.lineId === null ? (
                <p>
                  {t('notebook.forget.body.page', {
                    title: forget.pageTitle,
                    lines: t('notebook.forget.body.lines', {
                      count: pageDetailForForget?.lines.length ?? 0,
                    }),
                    links: t('notebook.forget.body.links', { count: linkCountForForget }),
                    suggestions: t('notebook.forget.body.suggestions', { count: pendingForPage }),
                  })}
                </p>
              ) : (
                <>
                  <p>{t('notebook.forget.body.line')}</p>
                  <blockquote className="bs-nb-forget-line">{forget.lineText}</blockquote>
                </>
              )}
            </div>
          }
        />
      )}

      {receipt === null ? null : (
        <Dialog
          title={t('notebook.forget.receipt.title')}
          onClose={closeReceipt}
          actions={[{ label: t('notebook.forget.close') }]}
          body={
            <div className="bs-nb-receipt">
              <p>
                {t('notebook.forget.receipt', {
                  lines: t('notebook.forget.receipt.lines', {
                    count: receipt.receipt.lines,
                  }),
                  citations: t('notebook.forget.receipt.citations', {
                    count: receipt.receipt.citations,
                  }),
                  revisions: t('notebook.forget.receipt.revisions', {
                    count: receipt.receipt.revisions,
                  }),
                  suggestions: t('notebook.forget.receipt.suggestions', {
                    count: receipt.receipt.proposals,
                  }),
                })}
              </p>
              <SectionLabel text={t('notebook.forget.backups.h')} />
              {receipt.scan === 'loading' ? (
                <p className="bs-nb-muted" role="status">
                  {t('notebook.forget.backups.loading')}
                </p>
              ) : receipt.scan === 'error' ? (
                <div className="bs-nb-inline-error" role="alert">
                  <p>{t('notebook.forget.backups.failed')}</p>
                  <button
                    type="button"
                    className="bs-btn bs-btn-plate"
                    onClick={() => void scanBackups(receipt.target)}
                  >
                    {t('notebook.error.retry')}
                  </button>
                </div>
              ) : receipt.traces === null || receipt.traces.length === 0 ? (
                <p className="bs-nb-muted">{t('notebook.forget.backups.none')}</p>
              ) : (
                <ul className="bs-nb-trace-list">
                  {receipt.traces.map((trace) => (
                    <li className="bs-nb-trace" key={trace.name}>
                      <span className="bs-nb-trace-name">{trace.name}</span>
                      <span className="bs-nb-muted">{dateOf(trace.created_at)}</span>
                      <span className="bs-nb-muted">
                        {t('notebook.forget.backups.row', { count: trace.rows })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {receipt.purge === 'done' ? (
                <p className="bs-nb-muted" role="status">
                  {t('notebook.forget.backups.purged', { count: receipt.purged })}
                </p>
              ) : null}
              {receipt.purge === 'error' ? (
                <p className="bs-nb-warn" role="alert">
                  {t('notebook.forget.backups.failed')}
                </p>
              ) : null}
              <div className="bs-nb-receipt-actions">
                {receipt.traces !== null && receipt.traces.length > 0 ? (
                  <button
                    type="button"
                    className="bs-btn bs-btn-primary"
                    disabled={receipt.purge === 'running'}
                    onClick={() => void purgeBackups()}
                  >
                    {t('notebook.forget.backups.purge')}
                  </button>
                ) : null}
                <button type="button" className="bs-btn" onClick={keepBackups}>
                  {t('notebook.forget.backups.keep')}
                </button>
              </div>
            </div>
          }
        />
      )}

      {suggestionsOpen ? (
        <Dialog
          title={t('notebook.suggestions.title')}
          className="bs-nb-dialog"
          onClose={() => {
            setSuggestionsOpen(false);
            restoreFocus(suggestionsButtonRef.current);
          }}
          actions={[{ label: t('notebook.suggestions.close') }]}
          body={<div className="bs-nb-sug-scroll bs-scroll">{suggestionsBody}</div>}
        />
      ) : null}
    </>
  );
}
