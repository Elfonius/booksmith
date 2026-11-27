/**
 * Apprentice chat panel.
 *
 * Contract:
 * - Visible only when summoned; it never opens by itself and produces no notifications.
 * - History lives ONLY in memory: it goes away when the book closes/reloads, no persistence
 *   (`keep_history` is off by default; this component writes nothing anywhere).
 * - Sending is explicit consent: the context preview is visible, the text is editable,
 *   and a snippet can be removed; Enter sends, Shift+Enter opens a new line.
 * - Two context scopes: the default "This page" (current ± neighboring pages,
 *   only `ord <= furthest_read`) and "Up to where I've read" (the most relevant ≤ 6 snippets from read pages
 *   via `fold()`). Long EPUB chapters (> 8,000 characters) are
 *   split automatically; the spoiler limit is never exceeded.
 * - Chat mode: the answer arrives as `segments` split by Rust and is shown with labels:
 *   "From the text" (with a source chip), "From memory" (with a Notebook/highlight/other-book chip), "Comment",
 *   "General knowledge", "Question". A text claim that cannot be verified is not deleted but marked "Unverified".
 *   The panel carries no business rules: parsing, validation and memory selection are in Rust.
 * - Memory (Notebook rows, highlights/notes, short snippets from other books) is selected locally via `ai_memory_context`;
 *   the context row shows the counts ("From memory: n rows", "From other books: n
 *   snippets") and the full texts under Details; what is sent = what is approved, and a snippet can be removed.
 * - The answer is plain text: raw HTML is never written to the DOM. `[n]` markers in the text
 *   are turned into a small superscript (`<sup>`) as React nodes and bound to the chip of the resolved
 *   source; duplicate chips for the same source are deduplicated.
 *   The "couldn't find it" wall appears only when no section comes back; `not_found_reason` offers
 *   a guiding message and action depending on the cause.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';

import { t, type MessageKey } from '../../i18n';
import {
  isIpcError,
  type AnswerKind,
  type AnswerSegment,
  type ChatMessage,
  type Citation,
  type CompletionResult,
  type Ipc,
  type MemoryChunk,
  type MemoryContext,
  type NotFoundReason,
  type ProviderEntry,
} from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import type { ReaderKind } from '../../readers/engine';
import { Icon } from '../../shell/icons';
import { Mascot, type MascotPose } from '../Mascot';
import '../../styles/cirak.css';
import {
  aroundPages,
  buildAroundChunks,
  charCount,
  MAX_CHUNK_CHARS,
  MAX_CONTEXT_CHARS,
  readPages,
  selectReadChunks,
  type CirakScope,
  type ContextPiece,
  type PageTextEntry,
} from './cirakContext';

/** The most recent messages of the conversation history carried in the prompt (Rust upper limit 40). */
const MAX_HISTORY_MESSAGES = 12;
/** How long (ms) the mascot stays in the "speaking" pose after a reply arrives; then calm idle. */
const SPEAKING_MS = 5_000;

const NETWORK_LABEL: Record<'local' | 'lan' | 'cloud', MessageKey> = {
  local: 'settings.cirak.net.local',
  lan: 'settings.cirak.net.lan',
  cloud: 'settings.cirak.net.cloud',
};

/** Error classes that offer "Go to Settings" (key/model/endpoint problems). */
const SETTINGS_CODES: ReadonlySet<string> = new Set([
  'ai-disabled',
  'ai-no-provider',
  'ai-no-key',
  'ai-auth',
  'ai-bad-request',
  'ai-policy-blocked',
]);

interface PanelMessage {
  readonly id: string;
  readonly role: 'user' | 'apprentice';
  readonly text: string;
  readonly citations?: readonly Citation[];
  readonly segments?: readonly AnswerSegment[];
  /** Number of text claims marked unverified. */
  readonly unverified?: number;
  /** When the model says it could not find it in the text even though sections exist (the chat continues). */
  readonly notFoundNote?: boolean;
  readonly notFound?: boolean;
  readonly notFoundReason?: NotFoundReason | null;
  readonly searchedRange?: string;
  readonly searchedScope?: CirakScope;
  readonly question?: string;
  readonly errorCode?: string;
  readonly pending?: boolean;
  readonly cancelled?: boolean;
}

let messageSequence = 0;
let requestSequence = 0;

function nextMessageId(prefix: string): string {
  messageSequence += 1;
  return `${prefix}-${messageSequence}`;
}

/** ASCII id for `ai_cancel` (Rust `request_id` rule: alnum, `-`, `_`). */
function nextRequestId(): string {
  requestSequence += 1;
  return `req-${Date.now().toString(36)}-${requestSequence}`;
}

/**
 * A stable random UUIDv4 per conversation (OpenCode Go `x-opencode-session`).
 * It carries no book title, user, path or machine information; it lives only as long as this chat.
 */
function newConversationId(): string {
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webCrypto === undefined) throw new Error('Secure random source is unavailable.');
  if (typeof webCrypto.randomUUID === 'function') return webCrypto.randomUUID();
  const bytes = new Uint8Array(16);
  webCrypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function errorCodeOf(error: unknown): string {
  return isIpcError(error) ? error.code : 'unknown';
}

function networkLabel(provider: ProviderEntry): string {
  const networkClass = provider.network_class;
  return networkClass === null ? t('settings.cirak.net.invalid') : t(NETWORK_LABEL[networkClass]);
}

function locatorOf(kind: ReaderKind, page: number): string {
  return t(kind === 'epub' ? 'cirak.locator.chapter' : 'cirak.locator', { page });
}

function rangeLabelOf(kind: ReaderKind, pages: readonly number[], fallbackPage: number): string {
  if (pages.length === 0) return locatorOf(kind, fallbackPage);
  const first = pages[0] ?? fallbackPage;
  const last = pages[pages.length - 1] ?? first;
  if (first === last) return locatorOf(kind, first);
  return t(kind === 'epub' ? 'cirak.locator.chapter.range' : 'cirak.locator.range', {
    from: first,
    to: last,
  });
}

function errorText(code: string): string {
  if (code === 'ai-spoiler-bound') return t('cirak.error.spoiler');
  if (code === 'invalid-argument') return t('cirak.error.context');
  return t(errorKeyOf(code));
}

/** The `[n]` marker in the answer text (the model's source number). */
const CITATION_MARKER = /\[(\d+)\]/g;

/** Same source: kind + book + id + location. Duplicate chips are deduplicated with this. */
function citationSourceKey(citation: Citation): string {
  return [citation.source, citation.book_id, citation.ref_id ?? '', citation.locator].join(
    '\u0000',
  );
}

/** In Rust the location of memory sources is only a page number; the display is localized here. */
function memoryLocator(locator: string): string {
  return t('cirak.locator', { page: locator });
}

/** Visible label of a source chip: the book text location; for a memory source, the book/page name. */
function chipLabelOf(citation: Citation): string {
  const title = citation.label ?? '';
  if (citation.source === 'notebook') return t('cirak.cite.notebook', { title });
  if (citation.source === 'highlight') {
    return t('cirak.cite.highlight', { locator: memoryLocator(citation.locator) });
  }
  if (citation.source === 'other_book') {
    return t('cirak.cite.book', { title, locator: memoryLocator(citation.locator) });
  }
  return citation.locator;
}

/** "Go" label for screen readers (shared name of the chip and the superscript). */
function chipAriaOf(citation: Citation, bookTitle: string): string {
  const title = citation.label ?? '';
  if (citation.source === 'notebook') return t('cirak.cite.go.notebook', { title });
  if (citation.source === 'other_book') {
    return t('cirak.cite.go.book', { title, locator: memoryLocator(citation.locator) });
  }
  return t('cirak.citation.go', {
    book: bookTitle,
    locator: citation.source === 'highlight' ? memoryLocator(citation.locator) : citation.locator,
  });
}

/**
 * Deduplicates duplicate chips for the same book + location. The first order is kept;
 * if the first record has no quote, the next record's quote moves to the chip.
 */
function dedupeCitations(citations: readonly Citation[]): Citation[] {
  const byKey = new Map<string, Citation>();
  const order: string[] = [];
  for (const citation of citations) {
    const key = citationSourceKey(citation);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, citation);
      order.push(key);
      continue;
    }
    const existingQuote = existing.quote?.trim() ?? '';
    const nextQuote = citation.quote?.trim() ?? '';
    if (existingQuote === '' && nextQuote !== '') byKey.set(key, citation);
  }
  return order.flatMap((key) => {
    const citation = byKey.get(key);
    return citation === undefined ? [] : [citation];
  });
}

/**
 * Splits the plain answer text into React nodes: `[n]` is bound
 * to the resolved source, and an unresolved marker stays plain text. No HTML is produced.
 */
function answerNodes({
  text,
  citations,
  chipIdBySource,
  bookTitle,
  onOpenCitation,
}: {
  text: string;
  citations: readonly Citation[];
  chipIdBySource: ReadonlyMap<string, string>;
  bookTitle: string;
  onOpenCitation: (citation: Citation, source: HTMLElement) => void;
}): ReactNode[] {
  const byMarker = new Map<number, Citation>();
  for (const citation of citations) {
    if (!byMarker.has(citation.marker)) byMarker.set(citation.marker, citation);
  }
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(CITATION_MARKER)) {
    const index = match.index ?? 0;
    const segment = text.slice(cursor, index);
    const marker = Number(match[1]);
    const citation = byMarker.get(marker);
    if (citation === undefined) {
      if (segment !== '') nodes.push(segment);
      nodes.push(match[0]);
    } else {
      const chipId = chipIdBySource.get(citationSourceKey(citation));
      const supNode = (
        <sup key={`cite-${index}`} className="bs-rd-cirak-sup">
          <button
            type="button"
            className="bs-rd-cirak-mark"
            data-bs-cite-marker={marker}
            aria-label={chipAriaOf(citation, bookTitle)}
            aria-describedby={chipId}
            title={citation.quote ?? chipLabelOf(citation)}
            onClick={(event) => onOpenCitation(citation, event.currentTarget)}
            onFocus={(event) => onOpenCitation(citation, event.currentTarget)}
          >
            {marker}
          </button>
        </sup>
      );
      // Keep the superscript from being orphaned on its own line: it is wrapped together with the last word.
      const wordMatch = /^(.*?)(\S+\s*)$/s.exec(segment);
      if (wordMatch !== null && wordMatch[2] !== '') {
        if (wordMatch[1] !== '') nodes.push(wordMatch[1]);
        nodes.push(
          <span key={`cite-wrap-${index}`} className="bs-rd-cirak-cite-wrap">
            {wordMatch[2]}
            {supNode}
          </span>,
        );
      } else {
        if (segment !== '') nodes.push(segment);
        nodes.push(supNode);
      }
    }
    cursor = index + match[0].length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/** Builds the message to show from the result. If there are sections the chat is shown; if there are none, the "couldn't find it" wall. */
function answerMessage(
  id: string,
  result: CompletionResult,
  meta: { question: string; searchedRange: string; searchedScope: CirakScope },
): PanelMessage {
  const segments = result.segments.filter((segment) => segment.text.trim() !== '');
  if (segments.length === 0) {
    return {
      id,
      role: 'apprentice',
      text: '',
      notFound: true,
      notFoundReason: result.not_found_reason ?? (result.not_found ? 'model' : 'empty'),
      searchedRange: meta.searchedRange,
      searchedScope: meta.searchedScope,
      question: meta.question,
    };
  }
  return {
    id,
    role: 'apprentice',
    text: result.text,
    segments,
    citations: result.citations,
    unverified: result.unverified_sentences,
    notFoundNote: result.not_found,
    notFoundReason: result.not_found_reason,
    searchedRange: meta.searchedRange,
    searchedScope: meta.searchedScope,
    question: meta.question,
  };
}

/** Section kind -> label code (same as the model's label vocabulary; in history the model sees its own format). */
const HISTORY_TAG: Record<AnswerKind, string> = {
  text: 'text',
  memory: 'memory',
  comment: 'view',
  background: 'background',
  question: 'ask',
};

/** Converts a previous Apprentice answer into labeled plain text (Rust already drops the `[n]` numbers). */
function historyText(message: PanelMessage): string {
  if (message.segments === undefined || message.segments.length === 0) return message.text;
  return message.segments
    .map((segment) => {
      const tag = HISTORY_TAG[segment.kind];
      return `<${tag}>${segment.text}</${tag}>`;
    })
    .join('\n');
}

function chatHistory(messages: readonly PanelMessage[], question: string): ChatMessage[] {
  const history: ChatMessage[] = messages
    .filter(
      (message) =>
        !message.pending &&
        message.errorCode === undefined &&
        message.cancelled !== true &&
        message.text.trim() !== '',
    )
    .slice(-MAX_HISTORY_MESSAGES)
    .map((message) => ({
      role: message.role === 'user' ? 'user' : 'assistant',
      content: message.role === 'user' ? message.text : historyText(message),
    }));
  history.push({ role: 'user', content: question });
  return history;
}

/** Consecutive sections of the same kind are grouped under a single label. */
function groupSegments(
  segments: readonly AnswerSegment[],
): { kind: AnswerKind; items: AnswerSegment[] }[] {
  const groups: { kind: AnswerKind; items: AnswerSegment[] }[] = [];
  for (const segment of segments) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.kind === segment.kind) last.items.push(segment);
    else groups.push({ kind: segment.kind, items: [segment] });
  }
  return groups;
}

const KIND_LABEL: Record<AnswerKind, MessageKey> = {
  text: 'cirak.kind.text',
  memory: 'cirak.kind.memory',
  comment: 'cirak.kind.comment',
  background: 'cirak.kind.background',
  question: 'cirak.kind.question',
};

/** Unique key of a memory snippet (the user's removal is preserved across refreshes). */
function memoryKey(chunk: MemoryChunk): string {
  return [chunk.kind, chunk.book_id, chunk.ref_id ?? '', chunk.ord, chunk.text.length].join(
    '\u0000',
  );
}

/** Display name of a memory snippet (preview and remove button). */
function memoryLabel(chunk: MemoryChunk): string {
  if (chunk.kind === 'notebook') return t('cirak.memory.part.notebook', { title: chunk.label });
  if (chunk.kind === 'highlight') {
    return t('cirak.memory.part.highlight', { locator: memoryLocator(chunk.locator) });
  }
  return t('cirak.memory.part.book', {
    title: chunk.label,
    locator: memoryLocator(chunk.locator),
  });
}

export interface ApprenticePanelProps {
  readonly ipc: Ipc;
  readonly bookId: string;
  readonly bookTitle: string;
  readonly provider: ProviderEntry;
  readonly kind: ReaderKind;
  readonly page: number;
  /**
   * The furthest read 0-based position (the reader's persisted/session limit). The panel
   * takes the maximum of this and the furthest page it tracked itself; the prop alone does not
   * narrow the limit, and does not extend it beyond what the panel has seen either.
   */
  readonly furthestOrd?: number;
  /** Currently selected text in the book; `null` if none. */
  readonly selectionText: string | null;
  /** Text of the visible page (engine `pageText`); on error the caller falls back to empty text. */
  readonly readPageText: (page: number) => Promise<string>;
  /** Flushes the pending progress write before `ai_complete` (spoiler limit). */
  readonly onBeforeSend: () => Promise<void>;
  /** Go to the source chip/location (the existing reader goto flow). */
  readonly onGoToPage: (page: number) => void;
  /**
   * A memory chip goes elsewhere: to another book (with its page) or to the Notebook. If not provided
   * the chips only display information.
   */
  readonly onOpenSource?: (target: {
    view: 'reader' | 'notebook';
    bookId: string;
    page: number | null;
  }) => void;
  readonly onOpenSettings: () => void;
}

function AuthorTag({ role }: { role: 'user' | 'apprentice' }): ReactNode {
  return (
    <span className="bs-rd-cirak-author" data-role={role}>
      <span
        className="bs-rd-cirak-author-tile"
        data-px={role === 'user' ? 'you' : 'apprentice'}
        aria-hidden="true"
      >
        <Icon name={role === 'user' ? 'pagenote' : 'spark'} />
      </span>
      <span className="bs-rd-cirak-author-label">
        {t(role === 'user' ? 'notebook.author.user' : 'notebook.author.apprentice')}
      </span>
    </span>
  );
}

export function ApprenticePanel({
  ipc,
  bookId,
  bookTitle,
  provider,
  kind,
  page,
  furthestOrd: furthestOrdProp,
  selectionText,
  readPageText,
  onBeforeSend,
  onGoToPage,
  onOpenSource,
  onOpenSettings,
}: ApprenticePanelProps): ReactNode {
  const [messages, setMessages] = useState<readonly PanelMessage[]>([]);
  const [conversationId, setConversationId] = useState(() => newConversationId());
  const [draft, setDraft] = useState('');
  const [scope, setScope] = useState<CirakScope>('around');
  const [trackedFurthestOrd, setTrackedFurthestOrd] = useState(() => Math.max(0, page - 1));
  const [aroundEntries, setAroundEntries] = useState<readonly PageTextEntry[]>([]);
  const [pageTextLoading, setPageTextLoading] = useState(true);
  const [chunks, setChunks] = useState<readonly ContextPiece[]>([]);
  const [pending, setPending] = useState(false);
  /* Memory: Rust selects locally; the user sees it, can remove snippets, and can turn it all off. */
  const [memoryOn, setMemoryOn] = useState(true);
  const [memoryContext, setMemoryContext] = useState<MemoryContext | null>(null);
  const [removedMemory, setRemovedMemory] = useState<ReadonlySet<string>>(() => new Set());
  const logRef = useRef<HTMLDivElement | null>(null);
  const generationRef = useRef(0);
  const activeRequestRef = useRef<string | null>(null);
  const pageCacheRef = useRef<Map<number, string>>(new Map());
  /** New chat when the book changes: id, in-memory history and cache are refreshed. */
  const conversationBookRef = useRef(bookId);
  /**
   * The superscript goes to the same source on both click and focus. The SAME node is swallowed briefly
   * so the browser does not process the focus -> click sequence twice
   * (different markers going to the same source still each work).
   */
  const lastCitationRef = useRef<{ element: HTMLElement | null; at: number } | null>(null);

  const effectiveFurthestOrd =
    furthestOrdProp !== undefined
      ? Math.max(furthestOrdProp, trackedFurthestOrd, Math.max(0, page - 1))
      : Math.max(trackedFurthestOrd, Math.max(0, page - 1));
  const locator = locatorOf(kind, page);

  /*
   * Mascot pose (decorative; the meaning is in the `role="status"` text): thinking while waiting for a request, speaking briefly
   * when the answer arrives, gentle idle on error/cancel/idle. No spinner; skeleton + mascot.
   */
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : undefined;
  const answeredId =
    lastMessage !== undefined &&
    lastMessage.role === 'apprentice' &&
    lastMessage.pending !== true &&
    lastMessage.errorCode === undefined &&
    lastMessage.cancelled !== true &&
    lastMessage.notFound !== true &&
    lastMessage.text !== ''
      ? lastMessage.id
      : null;
  /* Speaking as soon as the answer is visible; after SPEAKING_MS that answer counts as "settled" and it returns to idle. */
  const [settledId, setSettledId] = useState<string | null>(null);
  useEffect(() => {
    if (answeredId === null) return undefined;
    const timer = window.setTimeout(() => setSettledId(answeredId), SPEAKING_MS);
    return () => window.clearTimeout(timer);
  }, [answeredId]);
  const mascotPose: MascotPose = pending
    ? 'thinking'
    : answeredId !== null && settledId !== answeredId
      ? 'speaking'
      : 'idle';

  useEffect(() => {
    setTrackedFurthestOrd((prev) => Math.max(prev, Math.max(0, page - 1)));
  }, [page]);

  useEffect(() => {
    if (conversationBookRef.current === bookId) return;
    conversationBookRef.current = bookId;
    pageCacheRef.current.clear();
    setTrackedFurthestOrd(Math.max(0, page - 1));
    setConversationId(newConversationId());
    setMessages([]);
    setDraft('');
    setMemoryContext(null);
    setRemovedMemory(new Set());
  }, [bookId, page]);

  /*
   * Memory preview: reselected locally when the draft and last question change.
   * No network; Rust filters each snippet by its own book's furthest_read limit.
   */
  const lastUserText = [...messages].reverse().find((message) => message.role === 'user')?.text;
  useEffect(() => {
    if (!memoryOn || bookId === '') {
      setMemoryContext(null);
      return undefined;
    }
    let active = true;
    // A local, cheap query: no delay; a stale response is dropped via `active`.
    const question = `${draft} ${lastUserText ?? ''}`.trim();
    ipc.call('ai_memory_context', { bookId, question }).then(
      (result) => {
        if (active) setMemoryContext(result);
      },
      () => {
        if (active) setMemoryContext(null);
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, bookId, memoryOn, draft, lastUserText]);

  useEffect(() => {
    pageCacheRef.current.clear();
  }, [readPageText]);

  const loadPage = useCallback(
    async (pageNumber: number): Promise<string> => {
      const cached = pageCacheRef.current.get(pageNumber);
      if (cached !== undefined) return cached;
      try {
        const text = await readPageText(pageNumber);
        pageCacheRef.current.set(pageNumber, text);
        return text;
      } catch {
        pageCacheRef.current.set(pageNumber, '');
        return '';
      }
    },
    [readPageText],
  );

  /* Current page ± neighboring page texts (only ord <= effectiveFurthestOrd). */
  useEffect(() => {
    let active = true;
    const targets = aroundPages(page, effectiveFurthestOrd);
    setPageTextLoading(true);
    setAroundEntries([]);
    void Promise.all(
      targets.map(async (targetPage): Promise<PageTextEntry> => ({
        page: targetPage,
        ord: targetPage - 1,
        locator: locatorOf(kind, targetPage),
        text: await loadPage(targetPage),
      })),
    ).then((entries) => {
      if (!active) return;
      setAroundEntries(entries);
      setPageTextLoading(false);
    });
    return () => {
      active = false;
    };
  }, [page, effectiveFurthestOrd, kind, loadPage]);

  /* The context draft is refreshed when the page/selection/neighbors change; long sections are split automatically. */
  useEffect(() => {
    setChunks(
      buildAroundChunks({
        pages: aroundEntries,
        selectionText,
        currentPage: page,
        currentLocator: locator,
        furthestOrd: effectiveFurthestOrd,
      }),
    );
  }, [aroundEntries, selectionText, page, locator, effectiveFurthestOrd]);

  useEffect(() => {
    const log = logRef.current;
    if (log !== null) log.scrollTop = log.scrollHeight;
  }, [messages]);

  useEffect(
    () => () => {
      const requestId = activeRequestRef.current;
      if (requestId !== null) {
        void ipc.call('ai_cancel', { requestId }).catch(() => undefined);
      }
    },
    [ipc],
  );

  const totalChars = chunks.reduce((sum, chunk) => sum + charCount(chunk.text), 0);
  const chunkTooLong = chunks.some((chunk) => charCount(chunk.text) > MAX_CHUNK_CHARS);
  const contextTooLong = scope === 'around' && (chunkTooLong || totalChars > MAX_CONTEXT_CHARS);
  const visibleMemory: readonly MemoryChunk[] = memoryOn
    ? (memoryContext?.chunks ?? []).filter((chunk) => !removedMemory.has(memoryKey(chunk)))
    : [];
  const memoryMine = visibleMemory.filter(
    (chunk) => chunk.kind === 'notebook' || chunk.kind === 'highlight',
  ).length;
  const memoryOther = visibleMemory.filter((chunk) => chunk.kind === 'other_book').length;
  const canSend =
    !pending &&
    draft.trim() !== '' &&
    (scope === 'read'
      ? effectiveFurthestOrd >= 0
      : (chunks.length > 0 || visibleMemory.length > 0) && !contextTooLong);

  const hasSelection = chunks.some((chunk) => chunk.kind === 'selection');
  const hasPage = chunks.some((chunk) => chunk.kind === 'page');
  const hasBaseContext =
    (selectionText?.trim() ?? '') !== '' || aroundEntries.some((entry) => entry.text.trim() !== '');
  const parts = hasSelection
    ? hasPage
      ? t('cirak.context.parts.both')
      : t('cirak.context.parts.selection')
    : t('cirak.context.parts.page');
  const chunkPages = Array.from(new Set(chunks.map((chunk) => chunk.page))).sort((a, b) => a - b);
  const aroundRange = rangeLabelOf(kind, chunkPages, page);
  const readRange = rangeLabelOf(kind, readPages(effectiveFurthestOrd), page);
  const contextLine =
    scope === 'read'
      ? t('cirak.context.readLine', {
          range: readRange,
          provider: provider.profile.label,
          network: networkLabel(provider),
        })
      : chunks.length > 0
        ? t('cirak.context.line', {
            range: aroundRange,
            parts,
            chars: t('cirak.chars', { count: totalChars }),
            provider: provider.profile.label,
            network: networkLabel(provider),
          })
        : null;

  const updateChunk = (id: string, text: string): void => {
    setChunks((current) => current.map((chunk) => (chunk.id === id ? { ...chunk, text } : chunk)));
  };

  const removeChunk = (id: string): void => {
    setChunks((current) => current.filter((chunk) => chunk.id !== id));
  };

  const resetChunks = (): void => {
    setChunks(
      buildAroundChunks({
        pages: aroundEntries,
        selectionText,
        currentPage: page,
        currentLocator: locator,
        furthestOrd: effectiveFurthestOrd,
      }),
    );
  };

  const stop = (): void => {
    const requestId = activeRequestRef.current;
    generationRef.current += 1;
    activeRequestRef.current = null;
    setPending(false);
    setMessages((current) =>
      current.map((message) =>
        message.pending === true ? { ...message, pending: false, cancelled: true } : message,
      ),
    );
    if (requestId !== null) {
      void ipc.call('ai_cancel', { requestId }).catch(() => undefined);
    }
  };

  const newChat = (): void => {
    if (pending) stop();
    setConversationId(newConversationId());
    setMessages([]);
    setDraft('');
    setRemovedMemory(new Set());
  };

  const removeMemory = (chunk: MemoryChunk): void => {
    setRemovedMemory((current) => new Set(current).add(memoryKey(chunk)));
  };

  const sendWith = (rawQuestion: string, targetScope: CirakScope): void => {
    const question = rawQuestion.trim();
    if (pending || question === '') return;
    if (
      targetScope === 'around' &&
      ((chunks.length === 0 && visibleMemory.length === 0) || contextTooLong)
    ) {
      return;
    }
    if (targetScope === 'read' && effectiveFurthestOrd < 0) return;

    const requestId = nextRequestId();
    const userId = nextMessageId('u');
    const answerId = nextMessageId('a');
    const history = chatHistory(messages, question);
    const snapshotChunks = chunks;
    const snapshotMemory = visibleMemory;

    setMessages((current) => [
      ...current,
      { id: userId, role: 'user', text: question },
      { id: answerId, role: 'apprentice', text: '', pending: true },
    ]);
    setDraft('');
    setPending(true);
    activeRequestRef.current = requestId;
    generationRef.current += 1;
    const generation = generationRef.current;

    void (async () => {
      try {
        let activePieces: readonly ContextPiece[] = snapshotChunks;
        let searchedRange = aroundRange;
        if (targetScope === 'read') {
          const allowed = readPages(effectiveFurthestOrd);
          const entries = await Promise.all(
            allowed.map(async (targetPage): Promise<PageTextEntry> => ({
              page: targetPage,
              ord: targetPage - 1,
              locator: locatorOf(kind, targetPage),
              text: await loadPage(targetPage),
            })),
          );
          if (generationRef.current !== generation) return;
          activePieces = selectReadChunks({
            question,
            pages: entries,
            selectionText,
            currentPage: page,
            currentLocator: locator,
            furthestOrd: effectiveFurthestOrd,
          });
          searchedRange = rangeLabelOf(kind, allowed, page);
          if (activePieces.length === 0) {
            setMessages((current) =>
              current.map((message) =>
                message.id === answerId
                  ? {
                      id: answerId,
                      role: 'apprentice',
                      text: '',
                      notFound: true,
                      notFoundReason: 'model',
                      searchedRange,
                      searchedScope: targetScope,
                      question,
                    }
                  : message,
              ),
            );
            return;
          }
        }
        const context = activePieces.map((chunk) => ({
          book_id: bookId,
          ord: chunk.ord,
          locator: chunk.locator,
          text: chunk.text,
        }));
        await onBeforeSend();
        if (generationRef.current !== generation) return;
        const result = await ipc.call('ai_complete', {
          request: {
            request_id: requestId,
            conversation_id: conversationId,
            provider_id: provider.profile.id,
            system: null,
            messages: history,
            context,
            memory: [...snapshotMemory],
            max_tokens: null,
            temperature: null,
          },
        });
        if (generationRef.current !== generation) return;
        setMessages((current) =>
          current.map((message) =>
            message.id === answerId
              ? answerMessage(answerId, result, {
                  question,
                  searchedRange,
                  searchedScope: targetScope,
                })
              : message,
          ),
        );
      } catch (error: unknown) {
        if (generationRef.current !== generation) return;
        const code = errorCodeOf(error);
        setMessages((current) =>
          current.map((message) =>
            message.id === answerId
              ? code === 'ai-cancelled'
                ? { ...message, pending: false, cancelled: true }
                : { ...message, pending: false, errorCode: code }
              : message,
          ),
        );
      } finally {
        if (generationRef.current === generation) {
          activeRequestRef.current = null;
          setPending(false);
        }
      }
    })();
  };

  const send = (): void => {
    if (!canSend) return;
    sendWith(draft, scope);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    send();
  };

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  /** Go to the source: the open book's page, another book's page, or the Notebook. */
  const goToCitation = (citation: Citation): void => {
    if (citation.source === 'book_text' || citation.book_id === bookId) {
      if (citation.source !== 'notebook') {
        onGoToPage(citation.ord + 1);
        return;
      }
    }
    if (citation.source === 'notebook') {
      onOpenSource?.({ view: 'notebook', bookId: citation.book_id, page: null });
      return;
    }
    onOpenSource?.({ view: 'reader', bookId: citation.book_id, page: citation.ord + 1 });
  };

  /** Superscript -> action that goes to the page in the source's chip. */
  const openCitation = (citation: Citation, source: HTMLElement): void => {
    const now = Date.now();
    const last = lastCitationRef.current;
    if (last !== null && last.element === source && now - last.at < 500) return;
    lastCitationRef.current = { element: source, at: now };
    goToCitation(citation);
  };

  const chunkLabel = (chunk: ContextPiece): string => {
    if (chunk.kind === 'selection') return t('cirak.context.selectionNote');
    if (chunk.partIndex !== undefined && chunk.partCount !== undefined) {
      return t('cirak.context.partOf', {
        locator: chunk.locator,
        part: chunk.partIndex,
        total: chunk.partCount,
      });
    }
    return chunk.page === page ? t('cirak.context.pageNote') : chunk.locator;
  };

  return (
    <div className="bs-rd-cirak" data-bs-cirak-panel="">
      <div className="bs-rd-cirak-head">
        <div className="bs-rd-cirak-who">
          {messages.length > 0 ? <Mascot pose={mascotPose} size="bust" /> : null}
          <h3 className="bs-rd-cirak-title">{t('cirak.title')}</h3>
        </div>
        <button type="button" className="bs-btn bs-btn-plate bs-rd-cirak-new" onClick={newChat}>
          {t('cirak.newChat')}
        </button>
      </div>

      <div
        className="bs-rd-cirak-log"
        ref={logRef}
        aria-live="polite"
        aria-relevant="additions text"
        aria-busy={pending ? 'true' : undefined}
      >
        {messages.length === 0 ? (
          <div className="bs-mascot-greet">
            <Mascot pose="idle" />
            <p className="bs-rd-cirak-empty">{t('cirak.empty')}</p>
          </div>
        ) : (
          <ul className="bs-rd-cirak-list">
            {messages.map((message) => {
              const citations = message.citations ?? [];
              const chips = dedupeCitations(citations);
              const chipIdBySource = new Map(
                chips.map(
                  (citation, index) =>
                    [citationSourceKey(citation), `bs-rd-cite-${message.id}-${index}`] as const,
                ),
              );
              const notFoundMainText =
                message.notFoundReason === 'empty'
                  ? t('cirak.notFound.empty')
                  : t('cirak.notFound');
              const showSearchAll =
                message.notFound === true &&
                message.notFoundReason !== 'empty' &&
                message.searchedScope === 'around' &&
                message.question !== undefined &&
                !pending;
              const showRetry =
                message.notFound === true &&
                message.notFoundReason === 'empty' &&
                message.question !== undefined &&
                !pending;
              return (
                <li key={message.id} className="bs-rd-cirak-msg" data-role={message.role}>
                  <AuthorTag role={message.role} />
                  <div className="bs-rd-cirak-bubble">
                    {message.pending === true ? (
                      <div className="bs-rd-cirak-skelgroup" aria-hidden="true">
                        <span className="bs-skel bs-rd-cirak-skel bs-rd-cirak-skel-wide" />
                        <span className="bs-skel bs-rd-cirak-skel bs-rd-cirak-skel-short" />
                      </div>
                    ) : null}
                    {message.pending === true ? (
                      <span className="bs-rd-visually-hidden" role="status">
                        {t('cirak.thinking')}
                      </span>
                    ) : null}
                    {message.cancelled === true ? (
                      <p className="bs-rd-cirak-note">{t('cirak.cancelled')}</p>
                    ) : null}
                    {message.notFound === true ? (
                      <div className="bs-rd-cirak-note" role="status">
                        <p className="bs-rd-cirak-note-text">{notFoundMainText}</p>
                        {message.notFoundReason !== 'empty' &&
                        message.searchedRange !== undefined ? (
                          <p className="bs-rd-cirak-note-meta">
                            {t('cirak.notFound.searched', { range: message.searchedRange })}
                          </p>
                        ) : null}
                        {showSearchAll || showRetry ? (
                          <div className="bs-rd-cirak-note-actions">
                            {showSearchAll ? (
                              <button
                                type="button"
                                className="bs-rd-cirak-link"
                                onClick={() => {
                                  setScope('read');
                                  if (message.question !== undefined) {
                                    sendWith(message.question, 'read');
                                  }
                                }}
                              >
                                {t('cirak.notFound.searchAll')}
                              </button>
                            ) : null}
                            {showRetry ? (
                              <button
                                type="button"
                                className="bs-rd-cirak-link"
                                onClick={() => {
                                  if (message.question !== undefined) {
                                    sendWith(message.question, message.searchedScope ?? scope);
                                  }
                                }}
                              >
                                {t('cirak.notFound.retry')}
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {message.errorCode !== undefined ? (
                      <div className="bs-rd-cirak-note" role="status">
                        <p className="bs-rd-cirak-note-text">{errorText(message.errorCode)}</p>
                        {SETTINGS_CODES.has(message.errorCode) ? (
                          <button
                            type="button"
                            className="bs-rd-cirak-link"
                            onClick={onOpenSettings}
                          >
                            {t('cirak.settings')}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {message.notFoundNote === true &&
                    message.segments !== undefined &&
                    message.segments.length > 0 ? (
                      <p className="bs-rd-cirak-note bs-rd-cirak-note-inline" role="status">
                        {t('cirak.notFound.inline')}
                      </p>
                    ) : null}
                    {message.segments !== undefined && message.segments.length > 0 ? (
                      <div className="bs-rd-cirak-answer">
                        {groupSegments(message.segments).map((group, groupIndex) => {
                          const kindLabel = t(KIND_LABEL[group.kind]);
                          return (
                            <div
                              key={`${group.kind}-${groupIndex}`}
                              className="bs-rd-cirak-seg"
                              data-kind={group.kind}
                              role="group"
                              aria-label={kindLabel}
                            >
                              <span className="bs-rd-cirak-tag" data-kind={group.kind}>
                                {kindLabel}
                              </span>
                              {group.items.map((segment, segmentIndex) => (
                                <p
                                  key={segmentIndex}
                                  className="bs-rd-cirak-text"
                                  data-verified={segment.verified ? 'true' : 'false'}
                                >
                                  {answerNodes({
                                    text: segment.text,
                                    citations,
                                    chipIdBySource,
                                    bookTitle,
                                    onOpenCitation: openCitation,
                                  })}
                                  {segment.verified ? null : (
                                    <span
                                      className="bs-rd-cirak-unv"
                                      title={t('cirak.unverified.hint')}
                                    >
                                      {t('cirak.unverified')}
                                    </span>
                                  )}
                                </p>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    ) : message.text !== '' ? (
                      <p className="bs-rd-cirak-text">{message.text}</p>
                    ) : null}
                    {chips.length > 0 ? (
                      <div className="bs-rd-cirak-cites" aria-label={t('cirak.citations')}>
                        {chips.map((citation, index) => (
                          <button
                            key={chipIdBySource.get(citationSourceKey(citation)) ?? `${index}`}
                            id={chipIdBySource.get(citationSourceKey(citation))}
                            type="button"
                            className="bs-rd-cirak-cite"
                            data-source={citation.source}
                            title={citation.quote ?? chipLabelOf(citation)}
                            aria-label={chipAriaOf(citation, bookTitle)}
                            onClick={() => goToCitation(citation)}
                          >
                            {citation.source === 'book_text' ? (
                              <span className="bs-rd-visually-hidden">{bookTitle}</span>
                            ) : null}
                            <span className="bs-rd-cirak-cite-loc">{chipLabelOf(citation)}</span>
                            {citation.quote === null ? null : (
                              <span className="bs-rd-cirak-cite-quote">{`“${citation.quote}”`}</span>
                            )}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <form className="bs-rd-cirak-compose" onSubmit={onSubmit}>
        <div className="bs-rd-cirak-scope" role="group" aria-label={t('cirak.scope.label')}>
          <button
            type="button"
            className="bs-rd-cirak-scope-btn"
            aria-pressed={scope === 'around'}
            onClick={() => setScope('around')}
          >
            {t('cirak.scope.around')}
          </button>
          <button
            type="button"
            className="bs-rd-cirak-scope-btn"
            aria-pressed={scope === 'read'}
            onClick={() => setScope('read')}
          >
            {t('cirak.scope.read')}
          </button>
        </div>

        <label className="bs-rd-visually-hidden" htmlFor="bs-rd-cirak-input">
          {t('cirak.input.label')}
        </label>
        <textarea
          id="bs-rd-cirak-input"
          className="bs-rd-cirak-input"
          rows={3}
          value={draft}
          placeholder={t('cirak.input.placeholder')}
          aria-label={t('cirak.input.label')}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onInputKeyDown}
        />

        {scope === 'read' ? (
          <p
            className="bs-rd-cirak-ctx bs-rd-cirak-ctx-line"
            data-bs-cirak-context=""
            title={contextLine ?? undefined}
          >
            {contextLine}
          </p>
        ) : chunks.length > 0 || hasBaseContext ? null : contextLine === null ? (
          pageTextLoading && chunks.length === 0 ? (
            <p className="bs-rd-cirak-ctx">
              <span className="bs-skel bs-rd-cirak-ctx-skel" aria-hidden="true" />
              <span className="bs-rd-visually-hidden">{t('cirak.context.loading')}</span>
            </p>
          ) : (
            <p className="bs-rd-cirak-ctx">{t('cirak.context.empty')}</p>
          )
        ) : null}

        <div className="bs-rd-cirak-memory" data-bs-cirak-memory="">
          <button
            type="button"
            className="bs-rd-cirak-scope-btn"
            aria-pressed={memoryOn}
            aria-label={t('cirak.memory.toggle')}
            onClick={() => setMemoryOn((on) => !on)}
          >
            {t('cirak.memory.group')}
          </button>
          <p className="bs-rd-cirak-ctx bs-rd-cirak-ctx-line" role="status">
            {!memoryOn ? (
              t('cirak.memory.off')
            ) : visibleMemory.length === 0 ? (
              t('cirak.memory.none')
            ) : (
              <>
                {memoryMine > 0 ? (
                  <span className="bs-rd-cirak-memory-part">
                    {t('cirak.memory.notebook', { count: memoryMine })}
                  </span>
                ) : null}
                {memoryOther > 0 ? (
                  <span className="bs-rd-cirak-memory-part">
                    {t('cirak.memory.fromBooks', { count: memoryOther })}
                  </span>
                ) : null}
              </>
            )}
          </p>
        </div>

        {visibleMemory.length > 0 ? (
          <details className="bs-rd-cirak-details">
            <summary className="bs-rd-cirak-sum" aria-label={t('cirak.memory.details.aria')}>
              <span className="bs-rd-cirak-more">{t('cirak.memory.details')}</span>
            </summary>
            <div className="bs-rd-cirak-editors">
              {visibleMemory.map((chunk) => {
                const label = memoryLabel(chunk);
                return (
                  <div key={memoryKey(chunk)} className="bs-rd-cirak-editor" data-kind={chunk.kind}>
                    <div className="bs-rd-cirak-editor-head">
                      <span className="bs-rd-cirak-editor-label">{label}</span>
                      <button
                        type="button"
                        className="bs-rd-cirak-link"
                        aria-label={t('cirak.context.remove', { part: label })}
                        onClick={() => removeMemory(chunk)}
                      >
                        {t('cirak.context.remove.short')}
                      </button>
                    </div>
                    <p
                      className="bs-rd-cirak-memory-text"
                      aria-label={t('cirak.memory.preview', { part: label })}
                    >
                      {chunk.text}
                    </p>
                  </div>
                );
              })}
            </div>
          </details>
        ) : null}

        {contextTooLong ? (
          <p className="bs-rd-cirak-warn" role="status">
            {t('cirak.error.context')}
          </p>
        ) : null}

        {scope === 'around' && (chunks.length > 0 || hasBaseContext) ? (
          <details className="bs-rd-cirak-details">
            {/*
             * The send summary is a SINGLE LINE: a long sentence is shortened to one line (full text in the tooltip), the "Details"
             * button stays on the same line and opens the text to be sent.
             */}
            <summary className="bs-rd-cirak-sum" aria-label={t('cirak.context.details.aria')}>
              <span
                className="bs-rd-cirak-ctx bs-rd-cirak-ctx-line"
                data-bs-cirak-context={contextLine === null ? undefined : ''}
                title={contextLine ?? undefined}
              >
                {contextLine ?? t('cirak.context.empty')}
              </span>
              <span className="bs-rd-cirak-more">{t('cirak.context.details')}</span>
            </summary>
            <div className="bs-rd-cirak-editors">
              {chunks.map((chunk) => {
                const label = chunkLabel(chunk);
                return (
                  <div key={chunk.id} className="bs-rd-cirak-editor">
                    <div className="bs-rd-cirak-editor-head">
                      <span className="bs-rd-cirak-editor-label">{label}</span>
                      <button
                        type="button"
                        className="bs-rd-cirak-link"
                        aria-label={t('cirak.context.remove', { part: label })}
                        onClick={() => removeChunk(chunk.id)}
                      >
                        {t('cirak.context.remove.short')}
                      </button>
                    </div>
                    <textarea
                      className="bs-rd-cirak-input bs-rd-cirak-editor-input"
                      rows={5}
                      value={chunk.text}
                      aria-label={t('cirak.context.editorLabel', { part: label })}
                      onChange={(event) => updateChunk(chunk.id, event.target.value)}
                    />
                  </div>
                );
              })}
              <button type="button" className="bs-rd-cirak-link" onClick={resetChunks}>
                {t('cirak.context.reset')}
              </button>
            </div>
          </details>
        ) : null}

        <div className="bs-rd-cirak-actions">
          {pending ? (
            <button type="button" className="bs-btn bs-btn-plate" onClick={stop}>
              {t('cirak.stop')}
            </button>
          ) : (
            <button type="submit" className="bs-btn bs-btn-primary" disabled={!canSend}>
              {t('cirak.send')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
